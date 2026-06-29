import type { GuildRef, GuildReportsPage } from '@raid/core';
import { wclRequest } from '../wcl/client.js';
import { GUILD_LOOKUP_QUERY, GUILD_REPORTS_QUERY } from '../wcl/queries.js';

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
 * (a miss, not an error). Uncached — a one-off user lookup.
 */
export async function resolveGuild(
  name: string,
  serverSlug: string,
  serverRegion: string,
): Promise<GuildRef | null> {
  const res = await wclRequest<GuildLookupResult>(
    GUILD_LOOKUP_QUERY,
    { name, serverSlug, serverRegion },
    { cache: false },
  );
  const g = res.guildData?.guild;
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
 * One page of a guild's PUBLIC reports, newest first. Not cached: a guild keeps uploading, so the
 * list is mutable, and the per-request cache has no TTL. The query itself is cheap metadata.
 */
export async function getGuildReports(guildId: number, page = 1): Promise<GuildReportsPage> {
  const res = await wclRequest<GuildReportsResult>(
    GUILD_REPORTS_QUERY,
    { guildID: guildId, page },
    { cache: false },
  );
  const r = res.reportData.reports;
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
