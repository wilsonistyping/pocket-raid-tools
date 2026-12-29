/**
 * Opt-in check of the raid Damage taken and Deaths services against real, already-cached logs.
 * Reads SQLite only: fetch is disabled before any service loads, so a cache miss fails with a hint.
 * Run from apps/server against a copy of the cache, never data/cache.sqlite:
 *
 *   CACHE_DB_PATH=data/raid-qa/qa.sqlite node --import tsx scripts/verify-raid-analysis.ts [--d=<report code>]
 *
 * q, l and n use report codes already named in the repo. Any raid code can be set or replaced with
 * `--q=`, `--l=`, `--n=`, `--d=`; a raid with no code is skipped. Run it twice to prove the warm
 * cache answers the same both times.
 */
import assert from 'node:assert/strict';
import { existsSync, statSync } from 'node:fs';
import type { Statement } from 'better-sqlite3';
import type { DeathReport, WclDamageByAbility } from '@raid/core';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const repoRoot = resolve(fileURLToPath(import.meta.url), '../../../..');
const dbPath = process.env.CACHE_DB_PATH && resolve(repoRoot, process.env.CACHE_DB_PATH);
const original = resolve(repoRoot, 'data/cache.sqlite');
function isOriginal(file: string) {
  // Compare file identity as Windows permits multiple spellings of a path, plus links.
  if (!existsSync(original)) return false;
  const a = statSync(file, { bigint: true });
  const b = statSync(original, { bigint: true });
  return a.dev === b.dev && a.ino === b.ino;
}
if (!dbPath || !existsSync(dbPath) || isOriginal(dbPath)) {
  console.error('Set CACHE_DB_PATH to a warmed copy of the cache, e.g. CACHE_DB_PATH=data/raid-qa/qa.sqlite (not data/cache.sqlite).');
  process.exit(2);
}

let fetches = 0;
globalThis.fetch = (() => { fetches++; throw new Error('network blocked'); }) as typeof fetch;

const { default: Database } = await import('better-sqlite3');
/** Every cache key a service call looks up, hit or miss, so two selections can be compared by key. */
const lookups: { key: string; hit: boolean }[] = [];
const prepare = Database.prototype.prepare;
Database.prototype.prepare = function (this: unknown, sql: string) {
  const stmt = prepare.call(this, sql) as Statement<[string]>;
  if (stmt.reader && sql.includes('FROM cache WHERE key')) {
    const get = stmt.get.bind(stmt);
    stmt.get = (key: string) => { const row = get(key); lookups.push({ key, hit: !!row }); return row; };
  }
  return stmt;
} as typeof prepare;

const { findEncounterGroup } = await import('@raid/core');
const { getEncounterCooldowns } = await import('../src/services/cooldowns.js');
const { getDamageMechanics, getDamageTimeline } = await import('../src/services/damageTaken.js');
const { getEncounterDeaths, getDeathDetail } = await import('../src/services/deaths.js');
const { wclRequest } = await import('../src/wcl/client.js');
const { DAMAGE_ABILITIES_QUERY } = await import('../src/wcl/queries.js');

const SCOPE = "target.type = 'player' and (source.disposition = 'enemy' or source.name = 'Environment')";
const GLAIVES = 1254076;

interface Raid { id: string; code?: string; encounterID: number; difficulty: number; boss: 'curated' | 'derived'; deaths?: number }
const raids: Raid[] = [
  { id: 'q', code: 'QxhvCpGFWrPL64Rg', encounterID: 3429, difficulty: 3, boss: 'curated', deaths: 58 },
  { id: 'l', code: 'tHWrbwRdF68JxNLG', encounterID: 3183, difficulty: 5, boss: 'curated', deaths: 722 },
  { id: 'n', code: 'N7cnYhW649gw8x2T', encounterID: 3492, difficulty: 5, boss: 'curated', deaths: 759 },
  { id: 'd', encounterID: 3135, difficulty: 5, boss: 'derived' },
];
for (const arg of process.argv.slice(2)) {
  const m = /^--([qlnd])=(\w+)$/.exec(arg);
  if (!m) throw new Error(`Unknown option ${arg}`);
  raids.find((r) => r.id === m[1])!.code = m[2];
}

/** Rows checked on the list only; their detail is not in the warmed cache. */
const LIST_ONLY = new Set(['24:3:44062', '25:3:44034']);
/** Death rows worth reading by hand, keyed `pull:actor:offsetMs`. Each runs on the list row and the detail. */
const deathChecks: Record<string, Record<string, (v: DeathReport, detail: boolean) => void>> = {
  q: {
    '37:138:168260': (v) => { // Discipline, Dreadful Presence
      assert.equal(v.spec, 'Discipline');
      assert(v.killingBlow);
      assert.deepEqual([v.killingBlow.abilityId, v.killingBlow.amount, v.killingBlow.overkill, v.killingBlow.offsetMs], [1288635, 37387, 34849, 168250]);
      assert(!JSON.stringify(v).includes('Dispersion'));
      assert(v.signals.some((s) => s.code === 'readiness_unknown'));
    },
  },
  l: {
    '4:5:9162': (v, detail) => { // Shadow, personal Dispersion active
      assert.equal(v.spec, 'Shadow');
      if (detail) assert(v.defenses.some((d) => d.name === 'Dispersion' && d.state === 'active'));
    },
    '5:15:56643': (v) => { // Heaven's Glaives, pull 5
      assert(v.killingBlow);
      assert.deepEqual(
        [v.killingBlow.abilityId, v.killingBlow.offsetMs, v.killingBlow.amount, v.killingBlow.absorbed, v.killingBlow.overkill],
        [GLAIVES, 56626, 108013, 15521, 31679],
      );
    },
  },
  n: {
    '21:13:75825': (v, detail) => { // personal Barkskin plus external Ironbark
      if (detail) assert.deepEqual(v.defenses.filter((d) => d.state === 'active').map((d) => [d.name, d.fromActorId, d.kind]), [['Barkskin', 13, 'personal'], ['Ironbark', 9, 'external']]);
    },
    '42:22:147464': (v, detail) => { // The lethal impact precedes the death save's expiry.
      assert(v.killingBlow);
      assert.equal(v.killingBlow.deathSave, 'Shroud of Purgatory');
      assert.equal(v.killingBlow.offsetMs, 144460);
      assert(!v.defenses.some((d) => d.name === 'Anti-Magic Shell' && d.state === 'possible'));
      if (detail) assert.deepEqual([v.killingBlow.amount, v.killingBlow.absorbed], [126610, 259915]);
      else assert.equal(v.killingBlow.amount, undefined);
    },
    '24:3:44062': (v) => assert(!v.defenses.some((d) => d.abilityId === 642 && d.state === 'possible')),
    '25:3:44034': (v) => assert(!v.defenses.some((d) => d.abilityId === 642 && d.state === 'possible')),
  },
};

const opts = (r: Raid) => ({ difficulty: r.difficulty });
/** Cache keys a call looked up, plus how many were misses. */
async function tracked<T>(fn: () => Promise<T>) {
  const from = lookups.length;
  const value = await fn();
  const seen = lookups.slice(from);
  return { value, keys: new Set(seen.map((l) => l.key)), misses: seen.filter((l) => !l.hit).length };
}

async function verify(r: Raid) {
  const code = r.code!;
  const [cd, picker] = await Promise.all([
    getEncounterCooldowns(code, r.encounterID, { ...opts(r), includeReport: true }),
    getDamageMechanics(code, r.encounterID, opts(r)),
  ]);
  assert.equal(cd.bossRowSource, r.boss, 'boss row source');
  const ids = picker.mechanics.filter((m) => m.marquee).map((m) => m.abilityId);

  // Raw WCL scoped table, with the exact variables the service sends so it is the same cache row.
  assert(cd.report, 'missing cooldown report');
  const encounter = findEncounterGroup(cd.report.encounters, r.encounterID, r.difficulty);
  assert(encounter, 'missing encounter in cooldown report');
  const { pulls } = encounter;
  type Entry = WclDamageByAbility & { hitCount?: number; tickCount?: number; totalReduced: number };
  type Table = { reportData: { report: { table: { data: { entries: Entry[] } } } } };
  const table = (await wclRequest<Table>(DAMAGE_ABILITIES_QUERY, {
    code, start: Math.min(...pulls.map((f) => f.startTime)), end: Math.max(...pulls.map((f) => f.endTime)),
    fightIDs: pulls.map((f) => f.id), filter: SCOPE,
  })).reportData.report.table.data.entries;
  assert(ids.length > 0, 'Expected at least one default mechanic');

  const first = await tracked(() => getDamageTimeline(code, r.encounterID, ids, opts(r)));
  const second = await tracked(() => getDamageTimeline(code, r.encounterID, [...ids].reverse().concat(ids[0]!), opts(r)));
  const data = first.value;
  assert.deepEqual(second.value, data, 'equivalent selection returns the same timeline');
  assert.deepEqual([...second.keys].sort(), [...first.keys].sort(), 'equivalent selection reads the same cache keys');
  assert(first.keys.size > 0, 'No cache reads recorded');
  assert.equal(second.misses, 0);

  const totals = new Map<number, { hits: number; reduced: number }>();
  let marks = 0;
  let hits = 0;
  for (const p of data.pulls) {
    const c = cd.pulls.find((x) => x.pullId === p.pullId)!;
    assert.deepEqual(p.bossUses, c.bossUses, `boss row, pull ${p.pullId}`);
    assert.deepEqual(p.phases, c.phases, `phases, pull ${p.pullId}`);
    for (const a of p.players) {
      assert.deepEqual(a.deaths ?? [], c.players.find((x) => x.actorId === a.actorId)?.deaths ?? [], `deaths, pull ${p.pullId} actor ${a.actorId}`);
      for (const m of a.marks) {
        let total = totals.get(m.abilityId);
        if (!total) totals.set(m.abilityId, (total = { hits: 0, reduced: 0 }));
        total.hits += m.hitCount;
        total.reduced += m.amount + (m.overkill ?? 0);
        marks++;
        hits += m.hitCount;
      }
    }
  }

  for (const id of ids) {
    const row = table.find((e) => e.guid === id)!;
    const total = totals.get(id);
    assert.equal(total?.hits ?? 0, (row.hitCount ?? 0) + (row.tickCount ?? 0), `hit count, ${row.name}`);
    assert.equal(total?.reduced ?? 0, row.totalReduced, `totalReduced, ${row.name}`);
  }

  if (r.id === 'l') {
    const lethal = data.pulls.find((p) => p.pullId === 5)!.players.find((a) => a.actorId === 15)!.marks.find((m) => m.abilityId === GLAIVES && m.deathOffsetMs != null)!;
    assert.deepEqual([lethal.offsetMs, lethal.amount, lethal.absorbed, lethal.overkill, lethal.deathOffsetMs], [56626, 108013, 15521, 31679, 56643]);
  }

  const summary = `${r.id} boss=${cd.bossRowSource} pulls=${pulls.length} mechanics=${picker.mechanics.length} selected=${ids.length} marks=${marks} hits=${hits} keys=${first.keys.size}`;
  if (r.deaths == null) return summary; // no Deaths capture for this raid

  const deaths = await getEncounterDeaths(code, r.encounterID, opts(r));
  assert.equal(deaths.deaths.length, r.deaths);
  assert.equal(new Set(deaths.deaths.map((d) => d.key)).size, deaths.deaths.length, 'unique death keys');
  assert.deepEqual(await getEncounterDeaths(code, r.encounterID, opts(r)), deaths);
  let detailed = 0;
  for (const [key, check] of Object.entries(deathChecks[r.id] ?? {})) {
    const row = deaths.deaths.find((d) => d.key === key);
    assert(row, `death ${key} in list`);
    if (LIST_ONLY.has(key)) { check(row, false); detailed++; continue; }
    const detail = await getDeathDetail(code, r.encounterID, key, opts(r));
    assert.deepEqual(await getDeathDetail(code, r.encounterID, key, opts(r)), detail);
    if (row.killingBlow?.amount != null) assert.deepEqual(row.killingBlow, detail.killingBlow);
    check(row, false);
    check(detail, true);
    assert(!row.defenses.some((d) => d.state === 'possible' && detail.defenses.some((a) => a.abilityId === d.abilityId && a.state === 'active')));
    detailed++;
  }

  return `${summary} deaths=${deaths.deaths.length} delayed=${deaths.deaths.filter((d) => d.killingBlow?.deathSave).length} spot=${detailed}`;
}

let failed = 0;
for (const r of raids) {
  if (!r.code) { console.log(`${r.id} skipped (pass --${r.id}=<report code>)`); continue; }
  try {
    console.log('OK  ', await verify(r));
  } catch (e) {
    failed++;
    const msg = e instanceof Error ? e.message : String(e);
    console.log('FAIL', r.id, msg.split('\n')[0]);
    if (/network blocked|Missing WCL/.test(msg)) console.log(`     ${r.id}: not in the cache. Open its Damage taken and Deaths views once with network on ${process.env.CACHE_DB_PATH}, then rerun.`);
  }
}
const misses = lookups.filter((l) => !l.hit).length;
console.log(`fetch attempts ${fetches}, misses ${misses}, lookups ${lookups.length}`);
if (fetches || misses) console.error('Cache incomplete. Warm the missing report data before replaying offline.');
process.exitCode = failed || fetches || misses || !lookups.length ? 1 : 0;
