/**
 * 12.1 coverage audit for The Venomous Abyss (zone 53).
 *
 * Question: on real Heroic/Mythic logs of the live tier, what does the app miss? Three
 * measurements, each against the same sampled pulls:
 *
 *   1. Player abilities. Casts per caster per minute for every friendly cast in the sample,
 *      split into tracked (in the taxonomy seed) and untracked. The proven cliff (~1 cast/min,
 *      see project memory 2026-07-27) separates decisions from rotation, so an untracked ability
 *      with several casters below the cliff is a candidate to track, and a tracked ability that
 *      never fires in the whole sample is a candidate to drop or re-id.
 *   2. Boss rows. Enemy cast rows per encounter per difficulty, run through the calibrated
 *      deriver, compared against the hand-curated seed: seed ids never seen, and derived-kept ids
 *      the seed lacks (difficulty-gated mechanics).
 *   3. Deaths. Killing blows per encounter where overkill >= damage (one-shots), to ground the
 *      no-fault notes in observed unsurvivable mechanics rather than guesses.
 *
 * Reads through the server's cached WCL client, so a rerun is free and the sampled reports stay
 * in the cache for the app to open. Writes JSON + a markdown summary to data/audit-12-1/.
 *
 * Run: pnpm --filter @raid/server exec tsx scripts/audit-tier-12-1.ts [reportCode ...]
 * Verification tooling, not feature code.
 */
import { mkdirSync, writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { wclRequest } from '../src/wcl/client.js';
import { getReportMeta } from '../src/services/report.js';
import { fetchEvents, fetchEnemyCasts } from '../src/services/cooldowns.js';
import { DEATHS_TABLE_QUERY } from '../src/wcl/queries.js';
import {
  SEED_ABILITIES,
  BOSS_ABILITIES,
  VENOMOUS_ABYSS,
  explainDerivation,
  DEFAULT_MAX_CAST_RATE,
  type EnemyCastRow,
  type Fight,
  type ReportMeta,
  type WclEvent,
} from '@raid/core';

const OUT_DIR = fileURLToPath(new URL('../../../data/audit-12-1/', import.meta.url));
const ZONE = VENOMOUS_ABYSS.zoneIds[0];
const ENCOUNTERS = Object.keys(VENOMOUS_ABYSS.encounters).map(Number);
const HEROIC = 4;
const MYTHIC = 5;
const DIFF_NAME: Record<number, string> = { 3: 'Normal', 4: 'Heroic', 5: 'Mythic' };

const log = (s: string) => console.log(s);

// ---------------------------------------------------------------------------------------------
// 1. Sample reports: finished, recent, with Heroic/Mythic encounter pulls. Greedy cover: every
//    encounter at Mythic and at Heroic by at least one kill (or the longest wipe when none).
// ---------------------------------------------------------------------------------------------

interface Candidate {
  meta: ReportMeta;
  /** encounterID -> difficulty -> best fight (kill beats wipe, then longer beats shorter). */
  best: Map<string, Fight>;
}

function bestFights(meta: ReportMeta): Map<string, Fight> {
  const best = new Map<string, Fight>();
  for (const enc of meta.encounters) {
    if (enc.kind !== 'raid' || !ENCOUNTERS.includes(enc.encounterID)) continue;
    for (const f of enc.pulls) {
      if (f.difficulty !== HEROIC && f.difficulty !== MYTHIC) continue;
      const key = `${enc.encounterID}:${f.difficulty}`;
      const cur = best.get(key);
      const better =
        !cur ||
        (f.kill && !cur.kill) ||
        (f.kill === cur.kill && f.endTime - f.startTime > cur.endTime - cur.startTime);
      if (better) best.set(key, f);
    }
  }
  return best;
}

const FIGHT_RANKINGS = /* GraphQL */ `
  query FR($id: Int!, $difficulty: Int!) {
    worldData {
      encounter(id: $id) {
        fightRankings(difficulty: $difficulty, page: 1)
      }
    }
  }
`;

interface Ranking {
  duration: number;
  report: { code: string; fightID: number };
  guild?: { name: string } | null;
  deaths?: number;
}

/**
 * Sample via WCL fight rankings: the top speed kills per encounter per difficulty are finished,
 * public, kill pulls by definition. `reportData.reports(zoneID:)` lists the most recently
 * UPDATED logs instead, which on a raid night are all still uploading.
 *
 * Rankings are mutable, so the call is uncached. One ranking per encounter/difficulty, plus the
 * next-ranked one as a second independent guild when the first report has not been taken yet, so
 * each boss row has two guilds' kits behind it.
 */
async function* sampleReports(explicit: string[]): AsyncGenerator<Candidate> {
  if (explicit.length) {
    for (const code of new Set(explicit)) {
      const meta = await getReportMeta(code, { hydratePlayerScope: true });
      yield { meta, best: bestFights(meta) };
    }
    return;
  }

  const picks: Array<{ enc: number; diff: number; code: string; fightID: number; guild: string }> = [];
  for (const enc of ENCOUNTERS) {
    for (const diff of [MYTHIC, HEROIC]) {
      const res = await wclRequest<{ worldData: { encounter: { fightRankings: { rankings: Ranking[] } | null } | null } }>(
        FIGHT_RANKINGS,
        { id: enc, difficulty: diff },
        { cache: false },
      );
      const rankings = res.worldData.encounter?.fightRankings?.rankings ?? [];
      if (!rankings.length) {
        log(`[sample] ${VENOMOUS_ABYSS.encounters[enc]} ${DIFF_NAME[diff]}: no rankings`);
        continue;
      }
      // Skip the very fastest kill (often a cheesed or stacked composition) in favour of ranks
      // 2 and 3, which are still clean kills with full kits.
      for (const r of rankings.slice(1, 3)) {
        picks.push({ enc, diff, code: r.report.code, fightID: r.report.fightID, guild: r.guild?.name ?? '(personal)' });
      }
    }
  }
  // Group the small ranking rows so only one full report needs to stay in memory.
  const pending = new Map<string, typeof picks>();
  for (const p of picks) {
    const group = pending.get(p.code);
    if (group) group.push(p);
    else pending.set(p.code, [p]);
  }
  log(`[sample] ${picks.length} ranked kills across ${pending.size} reports`);

  for (const { code } of picks) {
    const group = pending.get(code);
    if (!group) continue;
    let meta: ReportMeta;
    try {
      meta = await getReportMeta(code, { hydratePlayerScope: true });
    } catch (err) {
      log(`[sample] ${code} skipped: ${(err as Error).message}`);
      group.shift(); // A later pick from the same report can still succeed.
      continue;
    }
    pending.delete(code);
    const fights = meta.encounters.flatMap((e) => e.pulls);
    const best = new Map<string, Fight>();
    for (const p of group) {
      const fight = fights.find((f) => f.id === p.fightID);
      if (!fight) {
        log(`[sample] ${code} f${p.fightID} not found in report meta`);
        continue;
      }
      const key = `${p.enc}:${p.diff}`;
      if (!best.has(key)) best.set(key, fight);
      log(`[sample]   ${VENOMOUS_ABYSS.encounters[p.enc]} ${DIFF_NAME[p.diff]} <- ${code} f${p.fightID} ${p.guild}`);
    }
    if (best.size) yield { meta, best };
  }
}

// ---------------------------------------------------------------------------------------------
// 2. Player abilities
// ---------------------------------------------------------------------------------------------

interface PlayerAbilityAgg {
  spellId: number;
  name: string;
  icon?: string;
  casts: number;
  casters: number;
  /** Sum over casters of the sampled minutes they were present for. */
  casterMinutes: number;
  classes: Map<string, number>;
  specs: Map<string, number>;
}

const playerAgg = new Map<number, PlayerAbilityAgg>();
const seedById = new Map(SEED_ABILITIES.map((a) => [a.id, a]));
const seedAliasToCanonical = new Map<number, number>();
for (const a of SEED_ABILITIES) for (const alias of a.aliases ?? []) seedAliasToCanonical.set(alias, a.id);
const seedNameMismatch: Array<{ id: number; seed: string; wcl: string }> = [];
const seenSeedIds = new Set<number>();

async function auditPlayers(c: Candidate) {
  const { meta } = c;
  const fights = [...c.best.values()];
  if (!fights.length) return;
  const abilityRef = new Map(meta.abilities.map((a) => [a.gameID, a]));
  const actorById = new Map(meta.actors.map((a) => [a.id, a]));
  for (const a of meta.abilities) {
    const seed = seedById.get(a.gameID);
    if (seed && a.name && seed.name !== a.name && !seedNameMismatch.some((m) => m.id === a.gameID)) {
      seedNameMismatch.push({ id: a.gameID, seed: seed.name, wcl: a.name });
    }
  }
  // Minutes per actor across the sampled fights.
  const minutes = new Map<number, number>();
  for (const f of fights) {
    const mins = (f.endTime - f.startTime) / 60_000;
    for (const id of f.friendlyPlayers) minutes.set(id, (minutes.get(id) ?? 0) + mins);
  }
  const fightIDs = fights.map((f) => f.id);
  const start = Math.min(...fights.map((f) => f.startTime));
  const end = Math.max(...fights.map((f) => f.endTime));
  const events = await fetchEvents(meta.code, fightIDs, start, end, 'Casts', null, false);
  log(`[players] ${meta.code}: ${events.length} friendly cast events over ${fights.length} fights`);
  const perCaster = new Map<number, Set<number>>(); // actor ID -> spells cast in this report
  for (const e of events) {
    if (e.type !== 'cast') continue;
    const id = e.abilityGameID;
    const src = e.sourceID;
    if (id == null || src == null) continue;
    const actor = actorById.get(src);
    if (!actor || actor.type !== 'Player') continue;
    const canonical = seedAliasToCanonical.get(id) ?? id;
    if (seedById.has(canonical)) seenSeedIds.add(canonical);
    let agg = playerAgg.get(id);
    if (!agg) {
      const ref = abilityRef.get(id);
      agg = {
        spellId: id,
        name: ref?.name ?? `spell ${id}`,
        icon: ref?.icon,
        casts: 0,
        casters: 0,
        casterMinutes: 0,
        classes: new Map(),
        specs: new Map(),
      };
      playerAgg.set(id, agg);
    }
    agg.casts++;
    let spells = perCaster.get(src);
    if (!spells) perCaster.set(src, (spells = new Set()));
    if (!spells.has(id)) {
      spells.add(id);
      agg.casters++;
      agg.casterMinutes += minutes.get(src) ?? 0;
      const cls = actor.subType ?? '?';
      agg.classes.set(cls, (agg.classes.get(cls) ?? 0) + 1);
      const spec = `${cls}-${actor.spec ?? '?'}`;
      agg.specs.set(spec, (agg.specs.get(spec) ?? 0) + 1);
    }
  }
}

// ---------------------------------------------------------------------------------------------
// 3. Boss rows per encounter per difficulty
// ---------------------------------------------------------------------------------------------

interface BossSample {
  encounterID: number;
  difficulty: number;
  code: string;
  fightID: number;
  kill: boolean | null;
  durationMs: number;
  rows: EnemyCastRow[];
}
const bossSamples: BossSample[] = [];

async function auditBoss(c: Candidate) {
  const { meta } = c;
  const abilityRef = new Map(meta.abilities.map((a) => [a.gameID, a]));
  const actorById = new Map(meta.actors.map((a) => [a.id, a]));
  for (const [key, f] of c.best) {
    const [encStr, diffStr] = key.split(':');
    const events = await fetchEnemyCasts(meta.code, [f.id], f.startTime, f.endTime, null, false);
    const agg = new Map<number, { casts: number; instances: Set<string>; sources: Map<string, number> }>();
    for (const e of events) {
      if (e.type !== 'cast') continue;
      const id = e.abilityGameID;
      if (id == null || e.sourceID == null) continue;
      let a = agg.get(id);
      if (!a) agg.set(id, (a = { casts: 0, instances: new Set(), sources: new Map() }));
      a.casts++;
      a.instances.add(`${e.sourceID}:${(e as WclEvent & { sourceInstance?: number }).sourceInstance ?? 0}`);
      const src = actorById.get(e.sourceID)?.name ?? `#${e.sourceID}`;
      a.sources.set(src, (a.sources.get(src) ?? 0) + 1);
    }
    const rows: EnemyCastRow[] = [...agg].map(([spellId, a]) => ({
      spellId,
      name: abilityRef.get(spellId)?.name ?? `spell ${spellId}`,
      icon: abilityRef.get(spellId)?.icon,
      casts: a.casts,
      sourceName: [...a.sources].sort((x, y) => y[1] - x[1])[0]?.[0] ?? '',
      sourceInstances: a.instances.size,
    }));
    bossSamples.push({
      encounterID: Number(encStr),
      difficulty: Number(diffStr),
      code: meta.code,
      fightID: f.id,
      kill: f.kill,
      durationMs: f.endTime - f.startTime,
      rows,
    });
    log(`[boss] ${VENOMOUS_ABYSS.encounters[Number(encStr)]} ${DIFF_NAME[Number(diffStr)]} ${meta.code} f${f.id} ${f.kill ? 'KILL' : 'wipe'}: ${events.length} enemy casts, ${rows.length} distinct`);
  }
}

// ---------------------------------------------------------------------------------------------
// 4. One-shot deaths per encounter (kills only, Heroic/Mythic)
// ---------------------------------------------------------------------------------------------

interface DeathEntry {
  name?: string;
  killingBlow?: { guid?: number; name?: string; abilityIcon?: string };
  damage?: { total?: number };
  overkill?: number;
  events?: Array<{ amount?: number; overkill?: number; ability?: { guid?: number; name?: string } }>;
  deathWindow?: number;
}
interface KbAgg {
  encounterID: number;
  difficulty: number;
  abilityId: number;
  name: string;
  source: string;
  deaths: number;
  oneShots: number;
}
const kbAgg = new Map<string, KbAgg>();

async function auditDeaths(c: Candidate) {
  const { meta } = c;
  for (const [key, f] of c.best) {
    const [encStr, diffStr] = key.split(':');
    const res = await wclRequest<{ reportData: { report: { table: { data?: { entries?: DeathEntry[] } } | null } } }>(
      DEATHS_TABLE_QUERY,
      { code: meta.code, start: f.startTime, end: f.endTime, fightIDs: [f.id] },
    );
    const entries = res.reportData.report?.table?.data?.entries ?? [];
    for (const d of entries) {
      const kb = d.killingBlow;
      if (!kb?.guid) continue;
      const last = d.events?.length ? d.events[d.events.length - 1] : undefined;
      const amount = last?.amount ?? 0;
      const overkill = last?.overkill ?? 0;
      const oneShot = overkill > 0 && overkill >= amount;
      const k = `${encStr}:${diffStr}:${kb.guid}`;
      let a = kbAgg.get(k);
      if (!a) {
        kbAgg.set(k, (a = {
          encounterID: Number(encStr),
          difficulty: Number(diffStr),
          abilityId: kb.guid,
          name: kb.name ?? `spell ${kb.guid}`,
          source: '',
          deaths: 0,
          oneShots: 0,
        }));
      }
      a.deaths++;
      if (oneShot) a.oneShots++;
    }
    log(`[deaths] ${VENOMOUS_ABYSS.encounters[Number(encStr)]} ${DIFF_NAME[Number(diffStr)]} ${meta.code} f${f.id}: ${entries.length} deaths`);
  }
}

// ---------------------------------------------------------------------------------------------
// Report
// ---------------------------------------------------------------------------------------------

function fmtMap(m: Map<string, number>): string {
  return [...m].sort((a, b) => b[1] - a[1]).map(([k, v]) => `${k}×${v}`).join(' ');
}

function sampleLine(c: Candidate): string {
  const keys = [...c.best.entries()].map(([k, f]) => {
    const [e, d] = k.split(':');
    return `${VENOMOUS_ABYSS.encounters[Number(e)]} ${DIFF_NAME[Number(d)]}${f.kill ? ' (kill)' : ''}`;
  });
  return `- **${c.meta.code}** ${c.meta.guild?.name ?? ''} "${c.meta.title}" — ${keys.join('; ')}`;
}

function writeReport(samples: string[], classesSeen: Map<string, number>) {
  mkdirSync(OUT_DIR, { recursive: true });
  const md: string[] = [];
  md.push(`# 12.1 coverage audit (${new Date().toISOString().slice(0, 10)})`, '');
  md.push('## Sampled reports', '', ...samples);

  // Players: untracked candidates below the cliff with >= 3 casters.
  const rows = [...playerAgg.values()].map((a) => ({
    ...a,
    rate: a.casterMinutes > 0 ? a.casts / a.casterMinutes : 0,
    tracked: seedById.has(seedAliasToCanonical.get(a.spellId) ?? a.spellId),
  }));
  md.push('', '## Untracked player abilities, casters >= 3, rate < 1.5 casts/caster/min', '');
  md.push('Sorted by casters desc. Rate is casts per caster per sampled minute (the ~1/min cliff separates decisions from rotation).', '');
  md.push('| id | name | casters | casts | rate | classes | specs |', '|---|---|---|---|---|---|---|');
  for (const r of rows
    .filter((r) => !r.tracked && r.casters >= 3 && r.rate < 1.5 && r.rate > 0)
    .sort((a, b) => b.casters - a.casters || a.rate - b.rate)) {
    md.push(`| ${r.spellId} | ${r.name} | ${r.casters} | ${r.casts} | ${r.rate.toFixed(2)} | ${fmtMap(r.classes)} | ${fmtMap(r.specs)} |`);
  }
  md.push('', '## Tracked abilities with HIGH rate (>= 1.5/min): rotation leaking into the timeline', '');
  md.push('| id | name | category | casters | rate |', '|---|---|---|---|---|');
  for (const r of rows.filter((r) => r.tracked && r.rate >= 1.5).sort((a, b) => b.rate - a.rate)) {
    const seed = seedById.get(seedAliasToCanonical.get(r.spellId) ?? r.spellId)!;
    md.push(`| ${r.spellId} | ${r.name} | ${seed.category} | ${r.casters} | ${r.rate.toFixed(2)} |`);
  }
  md.push('', '## Seed abilities never cast in the whole sample', '');
  md.push(`Players sampled per class: ${fmtMap(classesSeen)}`, '');
  md.push('| id | name | category | class | spec |', '|---|---|---|---|---|');
  for (const a of SEED_ABILITIES.filter((a) => !seenSeedIds.has(a.id)).sort((a, b) => (a.class ?? '').localeCompare(b.class ?? ''))) {
    md.push(`| ${a.id} | ${a.name} | ${a.category} | ${a.class ?? '(any)'} | ${a.spec ?? ''} |`);
  }
  md.push('', '## Seed name differs from WCL masterData', '');
  for (const m of seedNameMismatch) md.push(`- ${m.id}: seed "${m.seed}" vs WCL "${m.wcl}"`);

  // Boss rows.
  md.push('', '## Boss rows per encounter and difficulty', '');
  const playerSpellIds = new Set(SEED_ABILITIES.flatMap((a) => [a.id, ...(a.aliases ?? [])]));
  const playerSpellNames = new Set(SEED_ABILITIES.map((a) => a.name.toLowerCase()));
  for (const enc of ENCOUNTERS) {
    const seed = new Map((BOSS_ABILITIES[enc] ?? []).map((b) => [b.spellId, b]));
    const samples = bossSamples.filter((s) => s.encounterID === enc).sort((a, b) => b.difficulty - a.difficulty);
    if (!samples.length) continue;
    md.push(`### ${VENOMOUS_ABYSS.encounters[enc]} (${enc}) — seed has ${seed.size} ids`, '');
    for (const s of samples) {
      const verdicts = explainDerivation(s.rows, {
        maxCastRate: DEFAULT_MAX_CAST_RATE,
        sampledDurationMs: s.durationMs,
        playerSpellIds,
        playerSpellNames,
      });
      const kept = verdicts.filter((v) => v.kept);
      const seenIds = new Set(s.rows.map((r) => r.spellId));
      const seedMissing = [...seed.values()].filter((b) => !seenIds.has(b.spellId));
      const derivedNotInSeed = kept.filter((v) => !seed.has(v.row.spellId));
      md.push(`**${DIFF_NAME[s.difficulty]}** ${s.code} f${s.fightID} ${s.kill ? 'kill' : 'wipe'} ${(s.durationMs / 60000).toFixed(1)} min — ${s.rows.length} distinct enemy casts, deriver keeps ${kept.length}`, '');
      if (seedMissing.length) md.push(`- Seed ids NOT seen: ${seedMissing.map((b) => `${b.name} (${b.spellId})`).join(', ')}`);
      if (derivedNotInSeed.length) {
        md.push('- Derived-kept but NOT in seed:');
        for (const v of derivedNotInSeed.sort((a, b) => b.row.casts - a.row.casts)) {
          md.push(`  - ${v.row.spellId} ${v.row.name} — ${v.row.casts} casts, ${v.row.sourceInstances} inst, src ${v.row.sourceName}`);
        }
      }
      md.push('');
    }
  }

  // Deaths.
  md.push('', '## Killing blows per encounter/difficulty (one-shot = overkill >= hit)', '');
  md.push('| encounter | diff | ability | deaths | one-shots |', '|---|---|---|---|---|');
  for (const a of [...kbAgg.values()].sort((x, y) => x.encounterID - y.encounterID || y.difficulty - x.difficulty || y.deaths - x.deaths)) {
    if (a.deaths < 2) continue;
    md.push(`| ${VENOMOUS_ABYSS.encounters[a.encounterID]} | ${DIFF_NAME[a.difficulty]} | ${a.name} (${a.abilityId}) | ${a.deaths} | ${a.oneShots} |`);
  }

  writeFileSync(`${OUT_DIR}audit.md`, md.join('\n'));
  writeFileSync(
    `${OUT_DIR}players.json`,
    JSON.stringify(rows.map((r) => ({ ...r, classes: [...r.classes], specs: [...r.specs] })), null, 1),
  );
  writeFileSync(`${OUT_DIR}boss.json`, JSON.stringify(bossSamples, null, 1));
  writeFileSync(`${OUT_DIR}deaths.json`, JSON.stringify([...kbAgg.values()], null, 1));
  log(`[done] wrote ${OUT_DIR}audit.md`);
}

async function main() {
  const explicit = process.argv.slice(2);
  const samples: string[] = [];
  const classesSeen = new Map<string, number>();
  for await (const c of sampleReports(explicit)) {
    samples.push(sampleLine(c));
    for (const a of c.meta.actors) {
      if (a.type === 'Player' && a.subType) classesSeen.set(a.subType, (classesSeen.get(a.subType) ?? 0) + 1);
    }
    await auditPlayers(c);
    await auditBoss(c);
    await auditDeaths(c);
  }
  writeReport(samples, classesSeen);
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
