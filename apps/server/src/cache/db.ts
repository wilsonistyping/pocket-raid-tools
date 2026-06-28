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
    icon TEXT
  );
`);

// Migration: DBs created before icons were persisted lack the `icon` column.
const abilityCols = db.prepare('PRAGMA table_info(abilities)').all() as Array<{ name: string }>;
if (!abilityCols.some((c) => c.name === 'icon')) {
  db.exec('ALTER TABLE abilities ADD COLUMN icon TEXT');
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
  };
}

const upsertAbilityStmt = db.prepare(
  `INSERT INTO abilities (id, name, category, class, cooldown_sec, duration_sec, icon)
   VALUES (@id, @name, @category, @class, @cooldown_sec, @duration_sec, @icon)
   ON CONFLICT(id) DO UPDATE SET
     name = excluded.name,
     category = excluded.category,
     class = excluded.class,
     cooldown_sec = excluded.cooldown_sec,
     duration_sec = excluded.duration_sec,
     icon = excluded.icon`,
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
  });
}

// One-time taxonomy correction: Mirror Image is no longer tracked as a defensive. Drop any stale
// row(s) by name (an earlier seed also gave it Vampiric Blood's id 55233, overwriting it); the
// add-only seed below then restores Vampiric Blood at 55233 when that was the row removed.
db.prepare("DELETE FROM abilities WHERE name = 'Mirror Image'").run();

// Seed the taxonomy on first run (empty table).
const abilityCount = (db.prepare('SELECT COUNT(*) AS n FROM abilities').get() as { n: number }).n;
if (abilityCount === 0) {
  const seed = db.transaction((defs: AbilityDef[]) => {
    for (const d of defs) upsertAbility(d);
  });
  seed(SEED_ABILITIES);
} else {
  // Backfill icons for DBs seeded before the icon column existed (only fills blanks,
  // so runtime edits to other fields are preserved).
  const backfillIconStmt = db.prepare(
    "UPDATE abilities SET icon = @icon WHERE id = @id AND (icon IS NULL OR icon = '')",
  );
  const backfill = db.transaction((defs: AbilityDef[]) => {
    for (const d of defs) if (d.icon) backfillIconStmt.run({ id: d.id, icon: d.icon });
  });
  backfill(SEED_ABILITIES);

  // Propagate seed *additions* (e.g. a taxonomy expansion) to an existing DB: insert any
  // seed id not already present. Add-only — existing rows (and runtime edits) are untouched.
  const present = new Set(
    (db.prepare('SELECT id FROM abilities').all() as Array<{ id: number }>).map((r) => r.id),
  );
  const addMissing = db.transaction((defs: AbilityDef[]) => {
    for (const d of defs) if (!present.has(d.id)) upsertAbility(d);
  });
  addMissing(SEED_ABILITIES);
}

const deleteAbilityStmt = db.prepare('DELETE FROM abilities WHERE id = ?');

/** Remove an ability from the taxonomy. Returns true if a row was deleted. */
export function deleteAbility(id: number): boolean {
  return deleteAbilityStmt.run(id).changes > 0;
}

export function loadAbilityMap(): Map<number, AbilityDef> {
  const rows = db.prepare('SELECT * FROM abilities').all() as AbilityRow[];
  return new Map(rows.map((r) => [r.id, rowToDef(r)]));
}

export function allAbilities(): AbilityDef[] {
  const rows = db.prepare('SELECT * FROM abilities ORDER BY category, name').all() as AbilityRow[];
  return rows.map(rowToDef);
}
