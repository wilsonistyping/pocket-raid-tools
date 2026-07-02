import Database from 'better-sqlite3';
import { mkdirSync } from 'node:fs';
import { dirname } from 'node:path';
import { SEED_ABILITIES } from '@raid/core';
import type { AbilityDef, AbilityCategory } from '@raid/core';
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
`);

// Report/guild history moved to the browser (apps/web/src/history.ts) — per-user, not shared.
// Old DBs may still carry the abandoned recent_reports/guilds tables; they are ignored.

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
