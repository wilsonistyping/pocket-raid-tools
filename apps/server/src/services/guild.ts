import type { GuildRef, GuildReportsPage } from '@raid/core';
import { wclRequest } from '../wcl/client.js';
import { GUILD_LOOKUP_QUERY, GUILD_REPORTS_QUERY } from '../wcl/queries.js';

// Guild data is mutable (a guild keeps uploading), so it can't live in the immutable SQLite
// cache — but fully uncached, this route let a single IP inside the rate limit spend the entire
// hourly WCL quota by itself (60 req/min × 60 min ≈ 3,600 queries/hr). A short in-memory TTL
// keeps lists fresh to the minute while making repeat hits free.
const MICRO_TTL_MS = 60 * 1000;
const MICRO_MAX_ENTRIES = 500;
const microCache = new Map<string, { at: number; value: unknown }>();
const inFlight = new Map<string, Promise<unknown>>();

function remember(key: string, now: number, value: unknown): void {
  microCache.delete(key); // Replacing an entry doesn't need an extra eviction.
  if (microCache.size >= MICRO_MAX_ENTRIES) {
    for (const [k, v] of microCache) if (now - v.at >= MICRO_TTL_MS) microCache.delete(k);
    for (const k of microCache.keys()) {
      if (microCache.size < MICRO_MAX_ENTRIES) break;
      microCache.delete(k); // still full of fresh entries: drop the oldest insertions
    }
  }
  microCache.set(key, { at: now, value });
}

// cache:false bypasses the WCL client's shared requests as well as SQLite.
async function microCached<T>(key: string, fetcher: () => Promise<T>, requestKey = key): Promise<T> {
  const pending = inFlight.get(requestKey);
  if (pending) return pending as Promise<T>;
  const now = Date.now();
  const hit = microCache.get(key);
  if (hit && now - hit.at < MICRO_TTL_MS) return hit.value as T;

  const request = fetcher();
  inFlight.set(requestKey, request);
  try {
    const value = await request;
    // Two spellings can finish out of order. A miss mustn't overwrite a concurrent match.
    if (value !== null || microCache.get(key) === hit) remember(key, now, value);
    return value;
  } finally {
    inFlight.delete(requestKey);
  }
}

interface GuildLookupResult {
  guildData: {
    guild: {
      id: number;
      name: string;
      server?: { slug?: string | null; region?: { slug?: string | null } | null } | null;
    } | null;
  } | null;
}

/**
 * Resolve a guild by name + server + region against WCL. Returns null when no such guild exists
 * (a miss, not an error). Micro-cached (in-memory TTL), not SQLite-cached.
 */
export async function resolveGuild(
  name: string,
  serverSlug: string,
  serverRegion: string,
): Promise<GuildRef | null> {
  // Completed lookups ignore name case, but only identical WCL inputs can share a pending read.
  const key = (spelling: string) => JSON.stringify(['lookup', serverRegion, serverSlug, spelling]);
  const g = await microCached(
    key(name.toLowerCase()),
    async () => {
      const res = await wclRequest<GuildLookupResult>(
        GUILD_LOOKUP_QUERY,
        { name, serverSlug, serverRegion },
        { cache: false },
      );
      return res.guildData?.guild ?? null;
    },
    key(name),
  );
  if (!g) return null;
  return {
    id: g.id,
    name: g.name,
    serverSlug: g.server?.slug ?? undefined,
    serverRegion: g.server?.region?.slug ?? undefined,
  };
}

interface GuildReportsResult {
  reportData: {
    reports: {
      total: number;
      current_page: number;
      has_more_pages: boolean;
      data: Array<{
        code: string;
        title?: string | null;
        startTime: number;
        endTime: number;
        zone?: { name?: string | null } | null;
      }>;
    } | null;
  };
}

/**
 * One page of a guild's PUBLIC reports, newest first. Micro-cached (in-memory TTL): the list is
 * mutable so it can't be SQLite-cached, but repeat hits within a minute are free.
 */
export async function getGuildReports(guildId: number, page = 1): Promise<GuildReportsPage> {
  const r = await microCached(JSON.stringify(['reports', guildId, page]), async () => {
    const res = await wclRequest<GuildReportsResult>(
      GUILD_REPORTS_QUERY, { guildID: guildId, page }, { cache: false },
    );
    return res.reportData.reports;
  });
  return {
    reports: (r?.data ?? []).map((x) => ({
      code: x.code,
      title: x.title ?? '',
      startTime: x.startTime,
      endTime: x.endTime,
      zoneName: x.zone?.name ?? undefined,
    })),
    total: r?.total ?? 0,
    hasMorePages: r?.has_more_pages ?? false,
    page: r?.current_page ?? page,
  };
}
