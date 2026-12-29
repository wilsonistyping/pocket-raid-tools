/**
 * Builds the committed, sanitized Ula'tek review fixtures in `apps/server/test/fixtures/wcl/ulatek/`
 * from the raw probe captures in ignored `data/probe-ulatek/` (docs/SPEC-ULATEK-REVIEW.md).
 *
 * Sanitizing: every player and pet name becomes a deterministic pseudonym, the report codes become
 * FIXTURECODE ids, the title is replaced. Event rows carry only numeric ids and are not renamed.
 * Numeric and structural values are untouched. To keep the files small, rows are cut to the ability
 * ids and windows the tests need, and fields no review code reads (the resource stat block:
 * classResources, attackPower, spellPower, armor, absorb, versatility, avoidance, itemLevel, plus
 * damage amounts) are dropped. What each file keeps and drops is listed in the fixtures README.
 *
 * The build FAILS if any real player name or real report code survives into an output file.
 *
 * Some files come from the app's own SQLite cache (`data/cache.sqlite`, gitignored), read page by
 * page by cache key: the live index responses for pulls 2, 5 and 6, the eggLosses windows of pulls 2
 * (n=0) and 5 (n=0, n=1), and pull 7's Stage Two. No WCL call is made; the script fails if an entry
 * is missing. To fill them, load for report knHDMChY7Rd3JbcQ: the review index, those three
 * eggLosses windows, and the pull 7 stageTwo window. The index for pulls 7 and 8 and the pull 7
 * waves window use cached pages when complete, falling back to the full-pull captures.
 *
 * Run: pnpm --filter @raid/server exec tsx scripts/ulatek-make-fixtures.ts
 */
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { gunzipSync } from 'node:zlib';
import { createHash } from 'node:crypto';
import Database from 'better-sqlite3';
import { bumpClusters, resolveWavesWindow, ULATEK_REVIEW } from '@raid/core';
import { decodeCacheValue } from '../src/cache/codec.js';
import { REVIEW_EVENTS_QUERY } from '../src/wcl/queries.js';
import { reviewIndexFilter, stageTwoFilter } from '../src/services/review.js';

const RAW = fileURLToPath(new URL('../../../data/probe-ulatek/', import.meta.url));
const OUT = fileURLToPath(new URL('../test/fixtures/wcl/ulatek/', import.meta.url));

type Row = Record<string, unknown> & { timestamp: number; type: string; abilityGameID?: number; fight?: number };

const readJson = <T>(rel: string): T => JSON.parse(readFileSync(`${RAW}${rel}`, 'utf8')) as T;
const readGz = <T>(rel: string): T => JSON.parse(gunzipSync(readFileSync(`${RAW}${rel}`)).toString('utf8')) as T;

const REPORT = 'knHDMChY7Rd3JbcQ';
const OTHER_REPORT = '9H7WFKbjzL8dhmCv';
const CODES: Record<string, string> = { [REPORT]: 'FIXTURECODE10', [OTHER_REPORT]: 'FIXTURECODE11' };

/** The review index filter's ability ids (apps/server/src/services/review.ts `reviewIndexFilter`). */
const INDEX_IDS = new Set([
  1298570, 1319282, 1311807, 1308927, 1299010, 1292211, 1307612, 1307617, 1307635, 1312150, 1292403, 1300685, 1287265,
]);
const SHELL_TICK = 1307617;
const inIndex = (e: Row) => INDEX_IDS.has(e.abilityGameID ?? -1) || e.type === 'death';

/** Fields kept on event rows. Everything a review classifier or normalizer reads. */
const KEEP = [
  'timestamp',
  'type',
  'sourceID',
  'sourceInstance',
  'targetID',
  'targetInstance',
  'abilityGameID',
  'fight',
  'tick',
  'stack',
  'resourceActor',
  'hitPoints',
  'maxHitPoints',
  'x',
  'y',
  'facing',
  'mapID',
  'killerID',
  'killingAbilityGameID',
];
function trim(e: Row): Row {
  const out: Record<string, unknown> = {};
  for (const k of KEEP) if (e[k] !== undefined) out[k] = e[k];
  // An absorbed row's amount is the shield progress (Hardened): kept there, dropped elsewhere.
  if (e.type === 'absorbed' && e.amount !== undefined) out.amount = e.amount;
  return out as Row;
}
const byTime = (a: Row, b: Row) => a.timestamp - b.timestamp;

/** Compact but diffable: one row per line. */
function rowsText(rows: Row[]): string {
  return `[\n${rows.map((r) => JSON.stringify(r)).join(',\n')}\n]`;
}

// ---- Report metadata (REPORT_QUERY `reportData.report` shape) ----------------------------------

interface MetaActor { id: number; name: string; type: string; subType?: string; petOwner?: number | null; gameID?: number; icon?: string }
interface Meta {
  title: string;
  startTime: number;
  endTime: number;
  zone: { id: number; name: string };
  masterData: { actors: MetaActor[]; abilities: Array<{ gameID: number; name: string; icon: string }> };
  phases: Array<{ encounterID: number; phases: Array<{ id: number; name: string }> }>;
  fights: Array<Record<string, unknown> & { id: number; friendlyPlayers?: number[] }>;
}
interface ProbeFights {
  lite: { fights: Array<Record<string, unknown> & { id: number; encounterID: number; difficulty: number }> };
  det: Array<{ id: number; startTime: number; endTime: number; phaseTransitions: Array<{ id: number; startTime: number }> }>;
}

const meta = readJson<Meta>(`meta-${REPORT}.json`);
const probeFights = readJson<ProbeFights>('verify/fights.json');

/** Deterministic pseudonyms in actor-id order. One deliberately Unicode, like live data. */
const NAMES = ['Aeliniel', 'Bramblewick', 'Cindershard', '보오롱', 'Drifthollow', 'Emberlyn', 'Fernwhistle', 'Grimsayer', 'Hollowmere', 'Ivorytusk'];
const realPlayerNames = new Set<string>();
let playerIndex = 0;
const actors = [...meta.masterData.actors]
  .sort((a, b) => a.id - b.id)
  .map((a) => {
    if (a.type === 'Player') {
      realPlayerNames.add(a.name);
      const i = playerIndex++;
      return { ...a, name: i < NAMES.length ? NAMES[i]! : `${NAMES[i % NAMES.length]}${Math.floor(i / NAMES.length) + 1}` };
    }
    if (a.type === 'Pet') return { ...a, name: `Pet ${a.id}` };
    return a;
  });

const REVIEW_ABILITY_IDS = new Set([...INDEX_IDS, 1300312, 1299650]);
const abilities = meta.masterData.abilities.filter((a) => REVIEW_ABILITY_IDS.has(a.gameID));

const fightsWithPlayers = new Map(meta.fights.map((f) => [f.id, f.friendlyPlayers ?? []]));
const fights = probeFights.lite.fights
  .filter((f) => f.encounterID === 3492 && f.difficulty === 5)
  .map((f) => {
    const det = probeFights.det.find((d) => d.id === f.id)!;
    return {
      id: f.id,
      encounterID: f.encounterID,
      name: f.name,
      kill: f.kill,
      fightPercentage: f.fightPercentage,
      bossPercentage: f.bossPercentage,
      startTime: det.startTime,
      endTime: det.endTime,
      difficulty: f.difficulty,
      // The probe captured friendlyPlayers for pulls 7 and 8 only (README).
      friendlyPlayers: fightsWithPlayers.get(f.id) ?? [],
      phaseTransitions: det.phaseTransitions,
    };
  });

const report = {
  code: CODES[REPORT],
  title: 'Fixture report',
  startTime: meta.startTime,
  endTime: meta.endTime,
  zone: meta.zone,
  guild: null,
  masterData: { actors, abilities },
  phases: meta.phases.filter((p) => p.encounterID === 3492),
  fights,
};

// ---- Index rows: what the filtered ReviewEvents query returns, per pull --------------------------

const anchorsAll = readJson<Row[]>('verify/emit-allpulls.json');
const anchorRows = (fid: number) => anchorsAll.filter((e) => e.fight === fid && inIndex(e)).map(trim);

const cacheDb = new Database(fileURLToPath(new URL('../../../data/cache.sqlite', import.meta.url)), { readonly: true });

/**
 * The cached live ReviewEvents response for (fight, span, filter), following `nextPageTimestamp`
 * through the cache exactly as the service pages it (same variables, so the same cache keys:
 * sha256(query NUL JSON(variables)), as in `wclRequest`). On a miss, replace the entire result
 * with the probe capture when available. Never splice a partial response onto it.
 */
function cachedRows(fid: number, start: number, end: number, filter: string | null, onMiss?: () => Row[]): Row[] {
  const out: Row[] = [];
  let cursor = start;
  for (let page = 0; page < 50; page++) {
    const variables = { code: REPORT, start: cursor, end, fightIDs: [fid], filter };
    const key = createHash('sha256').update(REVIEW_EVENTS_QUERY).update('\0').update(JSON.stringify(variables)).digest('hex');
    const row = cacheDb.prepare('SELECT value FROM cache WHERE key = ?').get(key) as { value: string | Buffer } | undefined;
    if (!row && onMiss) return onMiss();
    if (!row) throw new Error(`pull ${fid} ${start}..${end} page from ${cursor}: not cached; load the route for ${REPORT} first`);
    const events = (JSON.parse(decodeCacheValue(row.value)) as { reportData: { report: { events: { data: Row[]; nextPageTimestamp: number | null } } } })
      .reportData.report.events;
    out.push(...events.data);
    if (events.nextPageTimestamp == null) return out;
    cursor = events.nextPageTimestamp;
  }
  throw new Error(`pull ${fid}: more than 50 cached pages`);
}

/** The cached live index response for one pull, Shell ticks dropped (README). */
function cachedIndexRows(fid: number, fullPull?: () => Row[]): Row[] {
  const fight = fights.find((f) => f.id === fid)!;
  const onMiss = fullPull && (() => fullPull().filter(inIndex));
  return cachedRows(fid, fight.startTime, fight.endTime, reviewIndexFilter(ULATEK_REVIEW), onMiss)
    .filter((e) => e.abilityGameID !== SHELL_TICK)
    .map(trim);
}

// Keep a full pull only while deriving its index and window. Both can miss independently.
function pullSeven() {
  let capture: Row[] | undefined;
  const full = () => (capture ??= readGz<Row[]>(`ev-${REPORT}-f7-all.json.gz`));
  const index = cachedIndexRows(7, full);
  const fight = fights.find((f) => f.id === 7)!;
  const { startAbs, endAbs } = resolveWavesWindow(index, ULATEK_REVIEW, fight)!;
  const waves = cachedRows(7, startAbs, endAbs, null, full)
    .filter((e) => e.timestamp >= startAbs && e.timestamp <= endAbs);
  return { index, waves };
}

const f7 = pullSeven();
const indexRows: Record<string, Row[]> = {
  1: anchorRows(1),
  2: cachedIndexRows(2),
  3: anchorRows(3),
  4: anchorRows(4),
  5: cachedIndexRows(5),
  6: cachedIndexRows(6),
  7: f7.index,
  8: cachedIndexRows(8, () => readGz<Row[]>(`ev-${REPORT}-f8-all.json.gz`)),
};

// ---- The f7 waves window: positioned player rows, at most one per player per second ------------

const actorType = new Map(actors.map((a) => [a.id, a.type]));
const lastKept = new Map<number, number>();
const windowF7 = f7.waves
  .filter((e) => {
    if (e.type === 'death') return true;
    const ra = e.resourceActor;
    const id = (ra === 1 ? e.sourceID : ra === 2 ? e.targetID : undefined) as number | undefined;
    if (id == null || actorType.get(id) !== 'Player') return false;
    const last = lastKept.get(id);
    if (last != null && e.timestamp - last < 1000) return false;
    lastKept.set(id, e.timestamp);
    return true;
  })
  .map(trim);

// ---- eggLosses windows: the cached live unfiltered windows of every bump cluster ----------------
// Victims at full rate (closest approach needs every sample); other players thinned to one row per
// second; death rows kept. Windows of one pull are merged (they overlap in pull 5).

const resourceId = (e: Row) => (e.resourceActor === 1 ? e.sourceID : e.resourceActor === 2 ? e.targetID : undefined) as number | undefined;
const bumpWindows: Record<string, Row[]> = {};
for (const fid of [2, 5]) {
  const fight = fights.find((f) => f.id === fid)!;
  const clusters = bumpClusters(indexRows[String(fid)]!, ULATEK_REVIEW);
  const victims = new Set(clusters.flatMap((c) => c.victims));
  const seen = new Set<string>();
  const merged: Row[] = [];
  for (const c of clusters) {
    const start = Math.max(fight.startTime, c.firstAbs - 5000);
    const end = Math.min(fight.endTime, c.lastAbs + 1000);
    for (const e of cachedRows(fid, start, end, null)) {
      const k = JSON.stringify(e);
      if (!seen.has(k)) {
        seen.add(k);
        merged.push(e);
      }
    }
  }
  const kept = new Map<number, number>();
  bumpWindows[String(fid)] = merged
    .sort(byTime)
    .filter((e) => {
      if (e.type === 'death') return true;
      const id = resourceId(e);
      if (id == null || actorType.get(id) !== 'Player') return false;
      if (victims.has(id)) return true;
      const last = kept.get(id);
      if (last != null && e.timestamp - last < 1000) return false;
      kept.set(id, e.timestamp);
      return true;
    })
    .map(trim);
}

// ---- Stage Two (pull 7): the cached live filtered response, cut to a small slice ----------------
// Kept: every player at most one row per 8 s over the whole phase; every player at the service's
// own rate (first row per 250 ms) from 200 to 206 s and within 1 s of each Noxious Shell pickup;
// Doomscale Shell rows; egg rows at most one per 500 ms per egg plus each egg's HP bracket rows;
// Hardened absorbed rows for eggs 14 and 16 only; every Hardened removebuff. Other absorbed rows
// are dropped (3,330 in all), so shield marks exist only for those two eggs.

const STAGE_TWO_KEPT_SHIELDS = new Set([14, 16]);
const stageTwo: Row[] = (() => {
  const fight = fights.find((f) => f.id === 7)!;
  const pts = fight.phaseTransitions;
  const i = pts.findIndex((p) => p.id === ULATEK_REVIEW.anchors.stageTwoPhaseId);
  const start = pts[i]!.startTime;
  const end = pts[i + 1]?.startTime ?? fight.endTime;
  const eggNames = actors.filter((a) => a.gameID != null && ULATEK_REVIEW.anchors.eggNpcs.includes(a.gameID)).map((a) => a.name);
  const raw = cachedRows(7, start, end, stageTwoFilter(ULATEK_REVIEW, eggNames)).sort(byTime);
  const t0 = fight.startTime;
  const pickups = indexRows['7']!
    .filter((e) => e.abilityGameID === ULATEK_REVIEW.anchors.shell && e.type === 'applydebuff' && e.timestamp >= start && e.timestamp < end)
    .map((e) => ({ t: e.timestamp, id: e.targetID as number }));
  const eggGame = new Map(actors.filter((a) => a.gameID != null).map((a) => [a.id, a.gameID!]));
  const isEgg = (id: number | undefined) => id != null && ULATEK_REVIEW.anchors.eggNpcs.includes(eggGame.get(id) ?? -1);

  // Each egg's bracket rows: the last row with HP above 1 and the first at HP 1.
  const bracketRows = new Set<Row>();
  const lastAbove = new Map<string, Row>();
  const bracketDone = new Set<string>();
  for (const e of raw) {
    const id = resourceId(e);
    if (!isEgg(id) || typeof e.hitPoints !== 'number') continue;
    const k = `${id}:${e.targetInstance}`;
    if (bracketDone.has(k)) continue;
    if (e.hitPoints > 1) lastAbove.set(k, e);
    else if (e.hitPoints === 1 && lastAbove.has(k)) {
      bracketRows.add(lastAbove.get(k)!);
      bracketRows.add(e);
      bracketDone.add(k);
    }
  }

  const sparse = new Map<string, number>();
  const bucketSeen = new Set<string>();
  return raw
    .filter((e) => {
      const a = ULATEK_REVIEW.anchors;
      if (e.abilityGameID === a.doomscaleShell) return true;
      if (e.abilityGameID === a.hardened) {
        return e.type === 'removebuff' || STAGE_TWO_KEPT_SHIELDS.has(e.targetInstance as number);
      }
      const id = resourceId(e);
      if (id == null) return false;
      if (isEgg(id)) {
        if (bracketRows.has(e)) return true;
        const k = `${id}:${e.targetInstance}:${Math.floor((e.timestamp - t0) / 500)}`;
        if (bucketSeen.has(k)) return false;
        bucketSeen.add(k);
        return true;
      }
      if (actorType.get(id) !== 'Player') return false;
      const bucket = `${id}:${Math.floor((e.timestamp - t0) / 250)}`;
      const dense =
        (e.timestamp >= t0 + 200_000 && e.timestamp < t0 + 206_000) ||
        pickups.some((p) => p.id === id && Math.abs(p.t - e.timestamp) <= 1000);
      if (dense) {
        if (bucketSeen.has(bucket)) return false;
        bucketSeen.add(bucket);
        return true;
      }
      const last = sparse.get(String(id));
      if (last != null && e.timestamp - last < 8000) return false;
      if (bucketSeen.has(bucket)) return false;
      bucketSeen.add(bucket);
      sparse.set(String(id), e.timestamp);
      return true;
    })
    .map(trim);
})();

// ---- A single-victim bump from another report (the derived-partner path) ------------------------

const egg9H7 = readJson<{ pulls: Array<{ id: number; startTime: number; endTime: number }> }>(`verify/egg-${OTHER_REPORT}.json`);
const f17 = egg9H7.pulls.find((p) => p.id === 17)!;
const singleVictim = {
  _provenance: `report ${CODES[OTHER_REPORT]} fight 17, the 4.6 s window around the Splash at 331.42 s, index ids only`,
  fight: { id: 17, startTime: f17.startTime, endTime: f17.endTime },
  rows: readJson<Row[]>('verify/win-9H7-f17.json').filter(inIndex).map(trim),
};

// ---- Write, then prove nothing identifying survived ---------------------------------------------

mkdirSync(OUT, { recursive: true });
const files: Record<string, string> = {
  'report.json': JSON.stringify(report, null, 1),
  'index-rows.json': `{\n${Object.entries(indexRows)
    .map(([fid, rows]) => `"${fid}": ${rowsText(rows)}`)
    .join(',\n')}\n}`,
  'window-f7-waves.json': rowsText(windowF7),
  'window-bumps.json': `{\n${Object.entries(bumpWindows)
    .map(([fid, rows]) => `"${fid}": ${rowsText(rows)}`)
    .join(',\n')}\n}`,
  'stage-two-f7.json': rowsText(stageTwo),
  'bump-single-victim.json': `{\n"_provenance": ${JSON.stringify(singleVictim._provenance)},\n"fight": ${JSON.stringify(singleVictim.fight)},\n"rows": ${rowsText(singleVictim.rows)}\n}`,
};

const leaks: string[] = [];
for (const [name, text] of Object.entries(files)) {
  for (const real of realPlayerNames) if (real.length >= 3 && text.includes(real)) leaks.push(`${name}: player name "${real}"`);
  for (const code of Object.keys(CODES)) if (text.includes(code)) leaks.push(`${name}: report code ${code}`);
}
if (leaks.length) {
  console.error('Refusing to write fixtures, identities survived:\n' + leaks.join('\n'));
  process.exit(1);
}

let total = 0;
for (const [name, text] of Object.entries(files)) {
  writeFileSync(`${OUT}${name}`, text + '\n');
  total += Buffer.byteLength(text);
  console.log(`${name.padEnd(26)} ${(Buffer.byteLength(text) / 1024).toFixed(1)} KB`);
}
console.log(`total ${(total / 1024).toFixed(1)} KB`);
for (const [fid, rows] of Object.entries(indexRows)) console.log(`index f${fid}: ${rows.length} rows`);
console.log(`window f7: ${windowF7.length} rows; single victim: ${singleVictim.rows.length} rows; stage two f7: ${stageTwo.length} rows`);
