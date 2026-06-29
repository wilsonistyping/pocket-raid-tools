import Database from 'better-sqlite3';
import { mkdirSync } from 'node:fs';
import { dirname } from 'node:path';
import { SEED_ABILITIES } from '@raid/core';
import type { AbilityDef, AbilityCategory, RecentReport, GuildRef, Guild } from '@raid/core';
import { env } from '../env.js';

mkdirSync(dirname(env.CACHE_DB_PATH), { recursive: true });

const db = new Database(env.CACHE_DB_PATH);
db.pragma('journal_mode = WAL');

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
  CREATE TABLE IF NOT EXISTS recent_reports (
    code TEXT PRIMARY KEY,
    title TEXT NOT NULL,
    guild_id INTEGER,
    guild_name TEXT,
    zone_name TEXT,
    start_time INTEGER,
    end_time INTEGER,
    boss_count INTEGER,
    pull_count INTEGER,
    kill_count INTEGER,
    last_opened_at INTEGER NOT NULL
  );
  CREATE TABLE IF NOT EXISTS guilds (
    id INTEGER PRIMARY KEY,
    name TEXT NOT NULL,
    server_slug TEXT,
    server_region TEXT,
    last_seen_at INTEGER NOT NULL
  );
`);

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

// ---- Generic immutable-response cache ------------------------------------
const getCacheStmt = db.prepare('SELECT value FROM cache WHERE key = ?');
const setCacheStmt = db.prepare(
  'INSERT OR REPLACE INTO cache (key, value, created_at) VALUES (?, ?, ?)',
);

export function getCache(key: string): string | undefined {
  const row = getCacheStmt.get(key) as { value: string } | undefined;
  return row?.value;
}

export function setCache(key: string, value: string): void {
  setCacheStmt.run(key, value, Date.now());
}

// ---- Recent reports (history of opened logs) -----------------------------
// `guild_*` / `zone_name` columns are populated once guild capture lands; until then they stay null.
interface RecentRow {
  code: string;
  title: string;
  guild_name: string | null;
  zone_name: string | null;
  start_time: number | null;
  end_time: number | null;
  boss_count: number | null;
  pull_count: number | null;
  kill_count: number | null;
  last_opened_at: number;
}

function rowToRecent(r: RecentRow): RecentReport {
  return {
    code: r.code,
    title: r.title,
    guildName: r.guild_name ?? undefined,
    zoneName: r.zone_name ?? undefined,
    startTime: r.start_time ?? 0,
    endTime: r.end_time ?? 0,
    bossCount: r.boss_count ?? 0,
    pullCount: r.pull_count ?? 0,
    killCount: r.kill_count ?? 0,
    lastOpenedAt: r.last_opened_at,
  };
}

/** What an opened report contributes to the recents row (display fields are denormalized here). */
export interface RecentReportInput {
  code: string;
  title: string;
  guildId?: number;
  guildName?: string;
  zoneName?: string;
  startTime: number;
  endTime: number;
  bossCount: number;
  pullCount: number;
  killCount: number;
}

// COALESCE keeps an already-known guild/zone if a later open lacks it (e.g. a cached meta).
const upsertRecentStmt = db.prepare(
  `INSERT INTO recent_reports
     (code, title, guild_id, guild_name, zone_name, start_time, end_time,
      boss_count, pull_count, kill_count, last_opened_at)
   VALUES
     (@code, @title, @guild_id, @guild_name, @zone_name, @start_time, @end_time,
      @boss_count, @pull_count, @kill_count, @last_opened_at)
   ON CONFLICT(code) DO UPDATE SET
     title = excluded.title,
     guild_id = COALESCE(excluded.guild_id, recent_reports.guild_id),
     guild_name = COALESCE(excluded.guild_name, recent_reports.guild_name),
     zone_name = COALESCE(excluded.zone_name, recent_reports.zone_name),
     start_time = excluded.start_time,
     end_time = excluded.end_time,
     boss_count = excluded.boss_count,
     pull_count = excluded.pull_count,
     kill_count = excluded.kill_count,
     last_opened_at = excluded.last_opened_at`,
);

/** Record (or bump) a report in the history. Best-effort: callers must not fail a load on this. */
export function upsertRecent(r: RecentReportInput): void {
  upsertRecentStmt.run({
    code: r.code,
    title: r.title,
    guild_id: r.guildId ?? null,
    guild_name: r.guildName ?? null,
    zone_name: r.zoneName ?? null,
    start_time: r.startTime,
    end_time: r.endTime,
    boss_count: r.bossCount,
    pull_count: r.pullCount,
    kill_count: r.killCount,
    last_opened_at: Date.now(),
  });
}

const listRecentStmt = db.prepare(
  'SELECT * FROM recent_reports ORDER BY last_opened_at DESC LIMIT ?',
);

/** Most-recently-opened reports first. */
export function listRecent(limit = 30): RecentReport[] {
  return (listRecentStmt.all(limit) as RecentRow[]).map(rowToRecent);
}

const deleteRecentStmt = db.prepare('DELETE FROM recent_reports WHERE code = ?');

/** Drop a report from the history. Returns true if a row was removed. */
export function deleteRecent(code: string): boolean {
  return deleteRecentStmt.run(code).changes > 0;
}

// ---- Guilds (captured from opened reports) -------------------------------
const upsertGuildStmt = db.prepare(
  `INSERT INTO guilds (id, name, server_slug, server_region, last_seen_at)
   VALUES (@id, @name, @server_slug, @server_region, @last_seen_at)
   ON CONFLICT(id) DO UPDATE SET
     name = excluded.name,
     server_slug = COALESCE(excluded.server_slug, guilds.server_slug),
     server_region = COALESCE(excluded.server_region, guilds.server_region),
     last_seen_at = excluded.last_seen_at`,
);

/** Remember a guild seen on an opened report, so its reports can be browsed later. */
export function upsertGuild(g: GuildRef): void {
  upsertGuildStmt.run({
    id: g.id,
    name: g.name,
    server_slug: g.serverSlug ?? null,
    server_region: g.serverRegion ?? null,
    last_seen_at: Date.now(),
  });
}

interface GuildRow {
  id: number;
  name: string;
  server_slug: string | null;
  server_region: string | null;
  last_seen_at: number;
}

const listGuildsStmt = db.prepare('SELECT * FROM guilds ORDER BY last_seen_at DESC');

/** Captured guilds, most-recently-seen first (for the guild picker). */
export function listGuilds(): Guild[] {
  return (listGuildsStmt.all() as GuildRow[]).map((r) => ({
    id: r.id,
    name: r.name,
    serverSlug: r.server_slug ?? undefined,
    serverRegion: r.server_region ?? undefined,
    lastSeenAt: r.last_seen_at,
  }));
}

const deleteGuildStmt = db.prepare('DELETE FROM guilds WHERE id = ?');

/** Forget a guild. Returns true if a row was removed. */
export function deleteGuild(id: number): boolean {
  return deleteGuildStmt.run(id).changes > 0;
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
  const rows = db.prepare('SELECT * FROM abilities').all() as AbilityRow[];
  return new Map(rows.map((r) => [r.id, rowToDef(r)]));
}

export function allAbilities(): AbilityDef[] {
  const rows = db.prepare('SELECT * FROM abilities ORDER BY category, name').all() as AbilityRow[];
  return rows.map(rowToDef);
}
