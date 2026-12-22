import type { Guild, GuildRef, RecentReport, ReportMeta } from '@raid/core';

/**
 * Browser-local history: recently-opened reports and guilds captured from them.
 *
 * Lives in localStorage so it is per-user (per-browser), not shared across everyone hitting the
 * deployed server — the server keeps no record of who opened what. Storage failures (private
 * browsing, quota) degrade to an empty history, never to an error.
 */

const RECENTS_KEY = 'prt.recents.v1';
const GUILDS_KEY = 'prt.guilds.v1';
export const MAX_RECENTS = 30;

function read<T>(key: string): T[] {
  try {
    const raw = localStorage.getItem(key);
    const parsed = raw ? (JSON.parse(raw) as unknown) : [];
    return Array.isArray(parsed) ? (parsed as T[]) : [];
  } catch {
    return [];
  }
}

function write(key: string, items: unknown[]): void {
  try {
    localStorage.setItem(key, JSON.stringify(items));
  } catch {
    /* storage unavailable — history just doesn't persist */
  }
}

// ---- Recent reports -------------------------------------------------------

/** Most-recently-opened first. */
export function listRecents(): RecentReport[] {
  return read<RecentReport>(RECENTS_KEY);
}

/** Record (or bump) an opened report, and capture its guild for the guild picker. */
export function recordReport(meta: ReportMeta): void {
  const prior = listRecents().find((r) => r.code === meta.code);
  const entry: RecentReport = {
    code: meta.code,
    title: meta.title,
    // Keep an already-known guild/zone if this open lacks it (e.g. a partial live snapshot).
    guildName: meta.guild?.name ?? prior?.guildName,
    zoneName: meta.zoneName ?? prior?.zoneName,
    startTime: meta.startTime,
    endTime: meta.endTime,
    bossCount: meta.encounters.length,
    pullCount: meta.encounters.reduce((n, e) => n + e.pulls.length, 0),
    killCount: meta.encounters.reduce((n, e) => n + e.pulls.filter((p) => p.kill).length, 0),
    lastOpenedAt: Date.now(),
  };
  const rest = listRecents().filter((r) => r.code !== meta.code);
  write(RECENTS_KEY, [entry, ...rest].slice(0, MAX_RECENTS));
  if (meta.guild) upsertGuild(meta.guild);
}

export function deleteRecent(code: string): void {
  write(
    RECENTS_KEY,
    listRecents().filter((r) => r.code !== code),
  );
}

/** Wipe the whole report history (saved guilds are kept). */
export function clearRecents(): void {
  write(RECENTS_KEY, []);
}

// ---- Guilds (captured from opened reports or looked up) --------------------

/** Most-recently-seen first. */
export function listGuilds(): Guild[] {
  return read<Guild>(GUILDS_KEY);
}

export function upsertGuild(g: GuildRef): void {
  const prior = listGuilds().find((x) => x.id === g.id);
  const entry: Guild = {
    id: g.id,
    name: g.name,
    serverSlug: g.serverSlug ?? prior?.serverSlug,
    serverRegion: g.serverRegion ?? prior?.serverRegion,
    lastSeenAt: Date.now(),
    linked: prior?.linked ?? false,
  };
  write(GUILDS_KEY, [entry, ...listGuilds().filter((x) => x.id !== g.id)]);
}

/** Guilds the user linked, in saved order — these feed the landing page's latest-reports lists. */
export function listLinkedGuilds(): Guild[] {
  return listGuilds().filter((g) => g.linked);
}

/** Link/unlink a saved guild (linked guilds show their latest public reports on the landing). */
export function setGuildLinked(id: number, linked: boolean): void {
  write(
    GUILDS_KEY,
    listGuilds().map((g) => (g.id === id ? { ...g, linked } : g)),
  );
}

export function deleteGuild(id: number): void {
  write(
    GUILDS_KEY,
    listGuilds().filter((g) => g.id !== id),
  );
}
