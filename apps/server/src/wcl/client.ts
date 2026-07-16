import { GraphQLClient } from 'graphql-request';
import { createHash } from 'node:crypto';
import { env } from '../env.js';
import { getAccessToken } from './auth.js';
import { deleteCache, getCache, setCache } from '../cache/db.js';
import { coalesce, weightOf } from './upstream.js';
import { currentGate } from './boardContext.js';

// The separator is a NUL, written as the escape '\0' rather than a literal NUL byte: NUL cannot
// occur in a GraphQL query, so it is an unambiguous delimiter and two different (query, variables)
// pairs cannot collide into the same key. Kept as an escape because a literal NUL in the source
// makes git classify this file as binary, silently disabling diff/blame/review on it.
function cacheKey(query: string, variables: unknown): string {
  return createHash('sha256')
    .update(query)
    .update('\0')
    .update(JSON.stringify(variables ?? {}))
    .digest('hex');
}

export interface WclRequestOptions {
  /**
   * Cache the response keyed by (query, variables). Defaults to true — WCL report data is
   * immutable once a log finishes uploading, so caching keeps us well under the rate limit.
   * Pass false to bypass entirely (no read, no write — e.g. a still-uploading live log whose
   * mid-fight snapshot we don't want to poison the cache with).
   */
  cache?: boolean;
  /**
   * Force a refresh: bypass the cached read but still write the fresh result back, replacing any
   * stale entry. Use for report metadata of a live log that was first opened mid-upload and cached
   * as an empty snapshot — re-pulling now and overwriting fixes subsequent cached reads. Ignored
   * when `cache` is false.
   */
  refresh?: boolean;
  /**
   * Treat a cached response older than this as a miss and refetch. Omitted (the default) = the
   * entry never expires, which is correct for finished-report data and keeps every existing call
   * site byte-identical.
   *
   * Pass it only for responses that actually change upstream: M+ rankings are mutable and the
   * season rolls over, so caching those forever would serve a frozen leaderboard
   * (`docs/SPEC-MPLUS-COMPARE.md` §5). Age runs from the last write, not the last read.
   */
  ttlMs?: number;
}

/** Whether a response for (query, variables) is already cached (and, with `ttlMs`, still fresh). */
export function isCached(
  query: string,
  variables: Record<string, unknown> = {},
  ttlMs?: number,
): boolean {
  return getCache(cacheKey(query, variables), ttlMs) !== undefined;
}

/** The actual network call. Owned by nobody once started; see upstream.ts. */
async function execute<T>(query: string, variables: Record<string, unknown>): Promise<T> {
  const token = await getAccessToken();
  const client = new GraphQLClient(env.WCL_GRAPHQL_URL, {
    headers: { Authorization: `Bearer ${token}` },
    // A black-holed WCL socket would otherwise pin the request (and any Promise.all fan-out
    // it belongs to) for undici's ~300s default. This is the flight's OWN timeout: no caller's
    // signal reaches here, so one caller walking away never cancels a fetch others are awaiting.
    signal: AbortSignal.timeout(30_000),
  });
  return await client.request<T>(query, variables);
}

/**
 * Execute a WCL v2 GraphQL request with a bearer token, transparently caching responses.
 *
 * Ordering matters and is deliberate (docs/SPEC-MPLUS-COMPARE.md §5):
 *   1. Cache lookup      — a hit costs nothing and must not queue behind anything.
 *   2. Flight lookup     — a follower consumes NO permit and NO semaphore slot.
 *   3. Owner acquires the weighted permit, then a semaphore slot.
 *   4. Execute upstream, then populate the cache exactly once (owner only).
 *   5. Release the slot, and drop the flight when it settles.
 */
export async function wclRequest<T>(
  query: string,
  variables: Record<string, unknown> = {},
  opts: WclRequestOptions = {},
): Promise<T> {
  const useCache = opts.cache ?? true;
  const refresh = opts.refresh ?? false;
  const key = cacheKey(query, variables);

  // 1. Cache.
  if (useCache && !refresh) {
    const hit = getCache(key, opts.ttlMs);
    if (hit !== undefined) {
      try {
        return JSON.parse(hit) as T;
      } catch {
        deleteCache(key); // corrupt row: refetch and overwrite instead of failing on it forever
      }
    }
  }

  // Board gate: a cache MISS about to become a real fetch is the one true reservation boundary
  // (docs/SPEC-MPLUS-COMPARE.md §5). Inside a compare board this reserves points, and stops the
  // board on abort/deadline/cost-cap BEFORE any permit, flight or socket is touched, so an aborted
  // board issues zero calls. Identity is the cache key, so a report shared by two candidates
  // charges once. Outside a board this is a no-op. A cache HIT returned above never reaches here,
  // so cached pages are free, exactly as the upstream guard debits them.
  const gate = currentGate();
  if (gate) gate.charge(key, weightOf(query));

  // `cache: false` opts OUT of coalescing (null key): such an owner never writes the cache, so a
  // cache-enabled follower would receive the value while its own cache stayed empty. Those callers
  // asked for an isolated uncached read; they still take a permit and a slot, since they still
  // spend WCL points.
  return await coalesce<T>(
    useCache ? key : null,
    weightOf(query),
    () => execute<T>(query, variables),
    // Owner-only, success-only: the write happens exactly once and every follower of this flight
    // resolves against a populated cache.
    (data) => {
      if (useCache) setCache(key, JSON.stringify(data));
    },
  );
}
