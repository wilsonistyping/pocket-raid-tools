import { mkdirSync } from 'node:fs';
import { dirname } from 'node:path';
import { setImmediate as nextTurn } from 'node:timers/promises';
import { cacheCapBytes, MAX_WRITE_BYTES, openCacheFile } from './volume.js';
import { SEED_ABILITIES } from '@raid/core';
import type { AbilityDef, AbilityCategory } from '@raid/core';
import { clearBuiltResponses } from '../builtResponses.js';
import { env } from '../env.js';
import { decodeCacheValue, encodeCacheValue } from './codec.js';

mkdirSync(dirname(env.CACHE_DB_PATH), { recursive: true });

const db = openCacheFile(env.CACHE_DB_PATH);

db.exec(`
  CREATE TABLE IF NOT EXISTS cache (
    key TEXT PRIMARY KEY,
    value TEXT NOT NULL,
    created_at INTEGER NOT NULL
  );
  CREATE TABLE IF NOT EXISTS abilities (
    id INTEGER PRIMARY KEY,
    name TEXT NOT NULL,
    category TEXT NOT NULL,
    class TEXT,
    cooldown_sec INTEGER,
    duration_sec INTEGER,
    icon TEXT,
    spec TEXT,
    hero_spec TEXT,
    exclude_specs TEXT,
    spec_category TEXT,
    class_category TEXT,
    aliases TEXT
  );
`);

// Report/guild history moved to the browser (apps/web/src/history.ts) — per-user, not shared.
// Old DBs may still carry the abandoned recent_reports/guilds tables; they are ignored.

// Migration: cache rows created before eviction existed lack last_used_at (NULL reads as
// created_at, so pre-migration rows age from their creation, not from zero).
const cacheCols = db.prepare('PRAGMA table_info(cache)').all() as Array<{ name: string }>;
if (!cacheCols.some((c) => c.name === 'last_used_at')) {
  db.exec('ALTER TABLE cache ADD COLUMN last_used_at INTEGER');
}
// A verified page belongs to one complete read. A normal overwrite clears that association.
if (!cacheCols.some((c) => c.name === 'version')) {
  db.exec('ALTER TABLE cache ADD COLUMN version TEXT');
}

// Eviction order. Without it, finding the oldest row reads every stored value. The first boot after
// this ships builds it before the server takes requests; later boots find it in place.
db.exec('CREATE INDEX IF NOT EXISTS cache_used_at ON cache (COALESCE(last_used_at, created_at))');

// Migration: the server used to copy Wowhead tooltips into the cache (`wh:` keys), which their terms
// bar. The web app shows them through Wowhead's own script, so the copies go.
db.exec("DELETE FROM cache WHERE key GLOB 'wh:*'");

// Migration: DBs created before icons / per-spec scoping / per-spec category overrides lack these
// columns. `exclude_specs` and `spec_category` store JSON (a string[] and a category map).
const abilityCols = db.prepare('PRAGMA table_info(abilities)').all() as Array<{ name: string }>;
if (!abilityCols.some((c) => c.name === 'icon')) {
  db.exec('ALTER TABLE abilities ADD COLUMN icon TEXT');
}
if (!abilityCols.some((c) => c.name === 'spec')) {
  db.exec('ALTER TABLE abilities ADD COLUMN spec TEXT');
}
if (!abilityCols.some((c) => c.name === 'hero_spec')) {
  db.exec('ALTER TABLE abilities ADD COLUMN hero_spec TEXT');
}
if (!abilityCols.some((c) => c.name === 'exclude_specs')) {
  db.exec('ALTER TABLE abilities ADD COLUMN exclude_specs TEXT');
}
if (!abilityCols.some((c) => c.name === 'spec_category')) {
  db.exec('ALTER TABLE abilities ADD COLUMN spec_category TEXT');
}
if (!abilityCols.some((c) => c.name === 'class_category')) {
  db.exec('ALTER TABLE abilities ADD COLUMN class_category TEXT');
}
if (!abilityCols.some((c) => c.name === 'aliases')) {
  db.exec('ALTER TABLE abilities ADD COLUMN aliases TEXT');
}

// ---- Generic response cache (immutable by default, optional TTL) ---------
const getCacheStmt = db.prepare(
  'SELECT value, version, created_at, COALESCE(last_used_at, created_at) AS used_at FROM cache WHERE key = ?',
);
const getCacheTimesStmt = db.prepare(
  'SELECT created_at, COALESCE(last_used_at, created_at) AS used_at FROM cache WHERE key = ?',
);
const setCacheStmt = db.prepare(
  'INSERT OR REPLACE INTO cache (key, value, created_at, last_used_at, version) VALUES (?, ?, ?, ?, ?)',
);
const touchCacheStmt = db.prepare('UPDATE cache SET last_used_at = ? WHERE key = ?');
const deleteCacheStmt = db.prepare('DELETE FROM cache WHERE key = ?');
const deleteOldestStmt = db.prepare(`
  DELETE FROM cache WHERE rowid = (
    SELECT rowid FROM cache WHERE COALESCE(last_used_at, created_at) < ?
    ORDER BY COALESCE(last_used_at, created_at) LIMIT 1
  )`);
const countCacheStmt = db.prepare('SELECT COUNT(*) FROM cache').pluck();
/** Delete the entry with this many older ones. */
const deleteAtAgeRankStmt = db.prepare(`
  DELETE FROM cache WHERE rowid = (
    SELECT rowid FROM cache ORDER BY COALESCE(last_used_at, created_at) LIMIT 1 OFFSET ?
  )`);

// Recency is only needed at day granularity for eviction, so a hit refreshes last_used_at at
// most once a day — reads stay read-only instead of writing on every cache hit.
const TOUCH_INTERVAL_MS = 24 * 60 * 60 * 1000;

// A full (or read-only) volume must degrade to "caching paused", never to failed requests:
// setCache runs AFTER the upstream fetch succeeded (the data is in hand, the quota is spent),
// and getCache's recency touch is bookkeeping on the read path. Warn at most once a minute.
let lastWriteWarn = 0;
function warnCacheWrite(err: unknown): void {
  const now = Date.now();
  if (now - lastWriteWarn < 60_000) return;
  lastWriteWarn = now;
  console.warn('[cache] write failed:', err instanceof Error ? err.message : err);
}

/** A newer request may explicitly accept a previous version of an immutable subset. */
export type CacheVersion = string | { value: string; accepts(previous: string): boolean };

/**
 * Read a cached value.
 *
 * `maxAgeMs` omitted (the default) = **immutable**: the value never expires, which is correct for
 * finished-report data and is the behaviour every existing caller relies on. Pass `maxAgeMs` for
 * responses that genuinely change upstream (M+ rankings, season discovery — see
 * `docs/SPEC-MPLUS-COMPARE.md` §5); caching those forever would freeze a live leaderboard.
 *
 * Age is measured from `created_at`, i.e. when the value was last WRITTEN (`INSERT OR REPLACE`
 * resets it), NOT from `last_used_at`. `last_used_at` is recency-of-use for eviction, so using it
 * here would let a frequently-read value stay "fresh" forever and never refetch.
 *
 * Plain version strings require an exact match. A versioned read never accepts unversioned data.
 */
export function getCache(key: string, maxAgeMs?: number, version?: CacheVersion): string | undefined {
  const row = getCacheStmt.get(key) as
    | { value: string | Buffer; version: string | null; created_at: number; used_at: number }
    | undefined;
  if (!row) return undefined;
  if (version != null) {
    if (row.version == null) return undefined;
    if (typeof version === 'string' ? version !== row.version
      : version.value !== row.version && !version.accepts(row.version)) return undefined;
  }
  const now = Date.now();
  // Expired: report a miss and let the caller refetch. The row is left alone rather than deleted;
  // the refetch's setCache overwrites it (and resets created_at) once the data is actually in hand.
  if (maxAgeMs != null && now - row.created_at > maxAgeMs) return undefined;
  let value: string;
  try {
    value = decodeCacheValue(row.value);
  } catch {
    deleteCache(key); // damaged on disk: a miss, so the caller refetches it
    return undefined;
  }
  touchIfDue(key, row.used_at, now);
  return value;
}

/** Time since the last write, without copying the response body into JavaScript. */
export function getCacheAgeMs(key: string): number | undefined {
  const row = getCacheTimesStmt.get(key) as { created_at: number; used_at: number } | undefined;
  if (!row) return undefined;
  const now = Date.now();
  touchIfDue(key, row.used_at, now);
  return now - row.created_at;
}

function touchIfDue(key: string, usedAt: number, now: number): void {
  if (now - usedAt > TOUCH_INTERVAL_MS) {
    try {
      touchCacheStmt.run(now, key);
    } catch (err) {
      warnCacheWrite(err);
    }
  }
}

/** Empty the response cache. Test-only: lets a suite start each case genuinely cold. */
export function clearCache(): void {
  db.prepare('DELETE FROM cache').run();
  clearBuiltResponses();
}

export function setCache(key: string, value: string, version?: string): void {
  setCacheBatch(new Map([[key, value]]), version);
}

const pageSize = db.pragma('page_size', { simple: true }) as number;
const capBytes = cacheCapBytes(env.CACHE_DB_PATH);

/** Database size without the free pages, which SQLite reuses before the file grows. */
function usedBytes(): number {
  const pages = db.pragma('page_count', { simple: true }) as number;
  return (pages - (db.pragma('freelist_count', { simple: true }) as number)) * pageSize;
}

/**
 * Free one entry. Recency is only known to the day, so once every entry was used within it, drop
 * the oldest of five random ones. Strict order would miss on every read when people cycle through
 * slightly more than fits; one random pick would often hit the pages just written.
 */
function evictOne(now: number): boolean {
  if (deleteOldestStmt.run(now - TOUCH_INTERVAL_MS).changes > 0) return true;
  const lowestOfFive = 1 - Math.random() ** (1 / 5);
  return deleteAtAgeRankStmt.run(Math.floor(lowestOfFive * (countCacheStmt.get() as number))).changes > 0;
}

const writeBatch = db.transaction((entries: ReadonlyMap<string, string>, version: string | null) => {
  const now = Date.now();
  let written = 0;
  for (const [key, value] of entries) {
    const before = usedBytes();
    setCacheStmt.run(key, encodeCacheValue(value), now, now, version);
    written += usedBytes() - before;
    // Rolls back with its evictions, so an oversized write leaves the cache as it was.
    if (written > MAX_WRITE_BYTES) throw new Error(`skipped a write over ${MAX_WRITE_BYTES} bytes`);
    while (usedBytes() > capBytes && evictOne(now));
  }
});

/** Publish a verified index and its new pages together. A failed write rolls back the entire batch. */
export function setCacheBatch(entries: ReadonlyMap<string, string>, version?: string): void {
  try {
    writeBatch(entries, version ?? null);
  } catch (err) {
    warnCacheWrite(err);
  }
}

/** Drop one cache entry (best-effort) — used to self-heal a corrupt row on JSON parse failure. */
export function deleteCache(key: string): void {
  try {
    deleteCacheStmt.run(key);
  } catch (err) {
    warnCacheWrite(err);
  }
}

// ---- Cache eviction --------------------------------------------------------
// Raw WCL responses are refetchable (a few rate-limit points each), so eviction is safe. Writes drop
// the least recently used entries at the size cap; entries unused for MAX_UNUSED_DAYS go regardless.
const MAX_UNUSED_DAYS = 45;

/**
 * Drop cache entries unused for MAX_UNUSED_DAYS, one at a time so requests run in between. The file
 * keeps its size and later writes reuse the space. Called at startup and on a timer (index.ts).
 */
export async function pruneCache(): Promise<number> {
  const cutoff = Date.now() - MAX_UNUSED_DAYS * 24 * 60 * 60 * 1000;
  let removed = 0;
  while (deleteOldestStmt.run(cutoff).changes > 0) {
    removed++;
    await nextTurn();
  }
  return removed;
}

// ---- Ability taxonomy store ----------------------------------------------
interface AbilityRow {
  id: number;
  name: string;
  category: string;
  class: string | null;
  cooldown_sec: number | null;
  duration_sec: number | null;
  icon: string | null;
  spec: string | null;
  hero_spec: string | null;
  exclude_specs: string | null;
  spec_category: string | null;
  class_category: string | null;
  aliases: string | null;
}

/** Parse a JSON column to a typed value, tolerating malformed/empty content. */
function parseJson<T>(s: string | null): T | undefined {
  if (!s) return undefined;
  try {
    return JSON.parse(s) as T;
  } catch {
    return undefined;
  }
}

function rowToDef(r: AbilityRow): AbilityDef {
  return {
    id: r.id,
    name: r.name,
    category: r.category as AbilityCategory,
    class: r.class ?? undefined,
    cooldownSec: r.cooldown_sec ?? undefined,
    durationSec: r.duration_sec ?? undefined,
    icon: r.icon ?? undefined,
    spec: r.spec ?? undefined,
    heroSpec: r.hero_spec ?? undefined,
    excludeSpecs: parseJson<string[]>(r.exclude_specs),
    specCategory: parseJson<Record<string, AbilityCategory>>(r.spec_category),
    classCategory: parseJson<Record<string, AbilityCategory>>(r.class_category),
    aliases: parseJson<number[]>(r.aliases),
  };
}

const upsertAbilityStmt = db.prepare(
  `INSERT INTO abilities
     (id, name, category, class, cooldown_sec, duration_sec, icon, spec, hero_spec, exclude_specs, spec_category, class_category, aliases)
   VALUES
     (@id, @name, @category, @class, @cooldown_sec, @duration_sec, @icon, @spec, @hero_spec, @exclude_specs, @spec_category, @class_category, @aliases)
   ON CONFLICT(id) DO UPDATE SET
     name = excluded.name,
     category = excluded.category,
     class = excluded.class,
     cooldown_sec = excluded.cooldown_sec,
     duration_sec = excluded.duration_sec,
     icon = excluded.icon,
     spec = excluded.spec,
     hero_spec = excluded.hero_spec,
     exclude_specs = excluded.exclude_specs,
     spec_category = excluded.spec_category,
     class_category = excluded.class_category,
     aliases = excluded.aliases`,
);

// Cache the SQLite rows, keeping JSON serialized so callers get independent mutable definitions.
let abilityRows: readonly AbilityRow[] | undefined;

export function upsertAbility(d: AbilityDef): void {
  upsertAbilityStmt.run({
    id: d.id,
    name: d.name,
    category: d.category,
    class: d.class ?? null,
    cooldown_sec: d.cooldownSec ?? null,
    duration_sec: d.durationSec ?? null,
    icon: d.icon ?? null,
    spec: d.spec ?? null,
    hero_spec: d.heroSpec ?? null,
    exclude_specs: d.excludeSpecs?.length ? JSON.stringify(d.excludeSpecs) : null,
    spec_category:
      d.specCategory && Object.keys(d.specCategory).length ? JSON.stringify(d.specCategory) : null,
    class_category:
      d.classCategory && Object.keys(d.classCategory).length ? JSON.stringify(d.classCategory) : null,
    aliases: d.aliases?.length ? JSON.stringify(d.aliases) : null,
  });
  abilityRows = undefined;
}

// The seed in packages/core is the authoritative source for the curated taxonomy (and is mirrored,
// human-readable, in docs/TAXONOMY.md). On every startup we sync the table to it: upsert every seed
// row so category/icon/field edits in taxonomy.ts take effect, and drop any previously-seeded row
// the seed no longer lists. Any legacy category-'custom' rows (from the removed runtime
// "add ability" editor) are left untouched rather than dropped.
const seedTaxonomy = db.transaction((defs: AbilityDef[]) => {
  for (const d of defs) upsertAbility(d);
  const seedIds = new Set(defs.map((d) => d.id));
  const del = db.prepare('DELETE FROM abilities WHERE id = ?');
  const existing = db.prepare("SELECT id FROM abilities WHERE category != 'custom'").all() as Array<{
    id: number;
  }>;
  for (const r of existing) if (!seedIds.has(r.id)) del.run(r.id);
});
seedTaxonomy(SEED_ABILITIES);

export function loadAbilityMap(): Map<number, AbilityDef> {
  abilityRows ??= db.prepare('SELECT * FROM abilities').all() as AbilityRow[];
  return new Map(abilityRows.map((r) => [r.id, rowToDef(r)]));
}

export function allAbilities(): AbilityDef[] {
  const rows = db.prepare('SELECT * FROM abilities ORDER BY category, name').all() as AbilityRow[];
  return rows.map(rowToDef);
}
