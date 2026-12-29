import { GraphQLClient } from 'graphql-request';
import { createHash } from 'node:crypto';
import { env } from '../env.js';
import { getAccessToken } from './auth.js';
import { deleteCache, getCache, getCacheAgeMs, setCache, type CacheVersion } from '../cache/db.js';
import { coalesce, weightOf } from './upstream.js';
import { currentGate, throwIfCandidateTimedOut } from './boardContext.js';
import { currentRequestGate } from './requestContext.js';
import { markUpstream, reportRowsChanged } from '../builtResponses.js';

// The separator is a NUL, written as the escape '\0' rather than a literal NUL byte: NUL cannot
// occur in a GraphQL query, so it is an unambiguous delimiter and two different (query, variables)
// pairs cannot collide into the same key. Kept as an escape because a literal NUL in the source
// makes git classify this file as binary, silently disabling diff/blame/review on it.
export function cacheKey(query: string, variables: unknown): string {
  return createHash('sha256')
    .update(query)
    .update('\0')
    .update(JSON.stringify(variables ?? {}))
    .digest('hex');
}

export interface WclRequestOptions<T = unknown> {
  /** A wide time range can cost more than the usual page for its query family. */
  minimumWeight?: number;
  /** An upload can change players or event evidence without changing fight IDs or times. */
  version?: CacheVersion;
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
  /**
   * Reject a malformed response, such as `report: null` or a page cursor that does not advance,
   * instead of caching it: return a message to reject, undefined to accept. The flight owner runs
   * it before the cache write, so a bad response is never stored, a failed `refresh` leaves the
   * previous good entry in place, and every follower gets the same error. A cached row that fails it
   * reads as a miss, which heals rows stored before the check existed. Omitted, nothing changes.
   */
  validate?: (data: T) => string | undefined;
}

/** Milliseconds since this response was cached, or undefined if it is absent. */
export function cachedAgeMs(
  query: string,
  variables: Record<string, unknown> = {},
): number | undefined {
  return getCacheAgeMs(cacheKey(query, variables));
}

/**
 * Upstream call tracing, off unless `PRT_TRACE_WCL` is set.
 *
 * Only cache MISSES reach {@link execute}, so the trace is exactly the list of calls a request paid
 * for. That is the question worth asking: page latency on a cold report is dominated by WCL's own
 * response time, and without this you cannot tell a slow upstream from a fan-out of our own making.
 * Timing here rather than around `wclRequest` keeps cache hits out of the numbers.
 */
const TRACE = !!process.env.PRT_TRACE_WCL;

/** The operation name from the query text, for a readable trace line. */
function operationName(query: string): string {
  return /query\s+(\w+)/.exec(query)?.[1] ?? 'anon';
}

/** The actual network call. Owned by nobody once started; see upstream.ts. */
async function execute<T>(query: string, variables: Record<string, unknown>): Promise<T> {
  const startedAt = TRACE ? Date.now() : 0;
  const token = await getAccessToken();
  const client = new GraphQLClient(env.WCL_GRAPHQL_URL, {
    headers: { Authorization: `Bearer ${token}` },
    // A black-holed WCL socket would otherwise pin the request (and any Promise.all fan-out
    // it belongs to) for undici's ~300s default. This is the flight's OWN timeout: no caller's
    // signal reaches here, so one caller walking away never cancels a fetch others are awaiting.
    signal: AbortSignal.timeout(30_000),
  });
  const result = await client.request<T>(query, variables);
  if (TRACE) {
    const ms = String(Date.now() - startedAt).padStart(6);
    console.log(`[wcl] ${ms}ms  ${operationName(query)}  ${JSON.stringify(variables).slice(0, 140)}`);
  }
  return result;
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
  opts: WclRequestOptions<T> = {},
): Promise<T> {
  const useCache = opts.cache ?? true;
  const refresh = opts.refresh ?? false;
  const key = cacheKey(query, variables);
  const { validate } = opts;
  const accepted = (data: T): T => {
    const problem = validate?.(data);
    if (problem) throw new Error(problem);
    return data;
  };

  // 1. Cache.
  if (useCache && !refresh) {
    const hit = getCache(key, opts.ttlMs, opts.version);
    if (hit !== undefined) {
      let row: { data: T } | undefined;
      try {
        row = { data: JSON.parse(hit) as T };
      } catch {
        deleteCache(key); // corrupt row: refetch and overwrite instead of failing on it forever
      }
      if (row && !validate?.(row.data)) return row.data;
    }
  }

  // Board gate (docs/SPEC-MPLUS-COMPARE.md §5). A cache HIT returned above never reaches here, so
  // cached pages are free. The four contracts are kept separate:
  //   D. throwIfStopped()   — do not even START a fetch once the board has hard-stopped.
  //   A. charge (owner)     — reserve points in the coalesce OWNER path, so a follower is free and a
  //                           retry pays; passed as beforeOwnerExec.
  //   C. raceAwait()        — stop AWAITING promptly on abort/deadline; the flight itself completes
  //                           and still caches (it is owned by nobody once started).
  // Outside a board `gate` is undefined and none of this runs.
  markUpstream();
  const gate = currentGate();
  gate?.throwIfStopped();
  // A timed-out candidate must not start a NEW fetch (its in-flight one completes). Checked HERE,
  // the real boundary, so nested fetches inside getReportMeta/buildCooldowns are covered too. This
  // is a per-candidate SKIP (plain error -> classified 'timeout'), not a board stop.
  throwIfCandidateTimedOut();
  // The single-shot own-run / pinned-run endpoints run under a request gate instead of a board gate
  // (never both — separate ALS scopes). Same D contract: a superseded/abandoned caller starts no new
  // fetch. Its C (raceAwait) is applied below.
  const reqGate = currentRequestGate();
  reqGate?.throwIfStopped();

  const weight = Math.max(weightOf(query), opts.minimumWeight ?? 0);
  const version = typeof opts.version === 'string' ? opts.version : opts.version?.value;
  const flightKey = version == null ? key : key + ':' + version;
  const run = () => execute<T>(query, variables).then(accepted);
  const flight = coalesce<T>(useCache ? flightKey : null, weight, run, {
    onOwnerResult: (data) => {
      if (!useCache) return;
      const value = JSON.stringify(data);
      const { code } = variables;
      const prior = typeof code === 'string' ? getCache(key) : undefined;
      setCache(key, value, version);
      // A refresh can outlive the request that asked for it, so the write itself is the signal.
      if (typeof code === 'string' && prior !== undefined && prior !== value) reportRowsChanged(code);
    },
    beforeOwnerExec: gate ? () => gate.charge(weight) : undefined,
  });

  // Race the caller's await against its lifecycle: a board via the board gate, a single request via
  // the request gate. In both the flight itself is untouched and still caches. They are mutually
  // exclusive, so this ordering never drops one in favour of the other.
  // A follower re-checks: the flight it joined may belong to a caller that passed no validator.
  if (gate) return accepted(await gate.raceAwait(flight));
  if (reqGate) return accepted(await reqGate.raceAwait(flight));
  return accepted(await flight);
}
