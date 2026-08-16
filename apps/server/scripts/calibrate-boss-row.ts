/**
 * Calibration gate for automatic Boss-row derivation (`docs/SPEC-BOSS-ROW-AUTO.md` §5).
 *
 * The question it answers: is there a single cast-rate threshold that reproduces human boss-mechanic
 * curation well enough to ship? The archived Midnight Season 1 tier is the labeled set. Its
 * whitelists came from lorrgs, curated by people who are not us, so it is independent ground truth.
 *
 * This is a GATE, not a step. If no threshold reaches acceptable agreement, the feature does not
 * ship and we say so.
 *
 * Read-only and uncached, following phase0-mplus-compare.ts. Every call carries rateLimitData, so
 * the unfiltered-events cost the spec asks us to measure is measured, not estimated.
 *
 * Run: pnpm --filter @raid/server exec tsx scripts/calibrate-boss-row.ts
 * Verification tooling, not feature code.
 */
import { GraphQLClient } from 'graphql-request';
import { writeFileSync, mkdirSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { getAccessToken } from '../src/wcl/auth.js';
import { env } from '../src/env.js';
import {
  MIDNIGHT_S1,
  BOSS_ABILITIES,
  SEED_ABILITIES,
  explainDerivation,
  type EnemyCastRow,
} from '@raid/core';

const OUT_DIR = fileURLToPath(new URL('../../../data/phase0/', import.meta.url));

let client: GraphQLClient;
let lastSpent: number | null = null;
let totalSpent = 0;

interface RateLimit {
  limitPerHour: number;
  pointsSpentThisHour: number;
  pointsResetIn: number;
}

async function q<T>(label: string, query: string, variables: Record<string, unknown> = {}): Promise<T> {
  const withRate = query.replace(
    /}\s*$/,
    '  rateLimitData { limitPerHour pointsSpentThisHour pointsResetIn }\n}',
  );
  const data = (await client.request(withRate, variables)) as T & { rateLimitData: RateLimit };
  const spent = data.rateLimitData.pointsSpentThisHour;
  const delta = lastSpent === null ? 0 : +(spent - lastSpent).toFixed(3);
  if (lastSpent !== null) totalSpent += delta;
  lastSpent = spent;
  console.log(`[cost] ${label.padEnd(38)} ${String(delta).padStart(8)} pts   spent=${spent.toFixed(1)}`);
  return data;
}

const REPORTS_QUERY = /* GraphQL */ `
  query R($zone: Int!) {
    reportData {
      reports(zoneID: $zone, limit: 20) {
        data { code }
      }
    }
  }
`;

const FIGHTS_QUERY = /* GraphQL */ `
  query F($code: String!) {
    reportData {
      report(code: $code) {
        masterData { abilities { gameID name icon } }
        fights(killType: Encounters) { id encounterID name difficulty kill startTime endTime }
      }
    }
  }
`;

/**
 * Enemy casts with NO filterExpression. This is the unfiltered call the spec's §4 correction
 * requires: only the raw event stream carries sourceID and sourceInstance, which the Casts table
 * does not, and without instance counts the whole rate normalization is meaningless.
 */
const ENEMY_CASTS = /* GraphQL */ `
  query EC($code: String!, $start: Float!, $end: Float!, $fight: Int!) {
    reportData {
      report(code: $code) {
        events(
          dataType: Casts
          hostilityType: Enemies
          startTime: $start
          endTime: $end
          fightIDs: [$fight]
          limit: 10000
        ) {
          data
          nextPageTimestamp
        }
      }
    }
  }
`;

interface Fight {
  id: number;
  encounterID: number;
  name: string;
  difficulty: number;
  kill: boolean;
  startTime: number;
  endTime: number;
}

interface CastEvent {
  type?: string;
  sourceID?: number;
  sourceInstance?: number;
  abilityGameID?: number;
}

/** Aggregate one fight's enemy casts into the row shape the pure deriver consumes. */
async function collectRows(
  code: string,
  fight: Fight,
  abilityRef: Map<number, { name: string; icon?: string }>,
): Promise<{ rows: EnemyCastRow[]; events: number }> {
  const casts = new Map<number, { casts: number; instances: Set<string> }>();
  let start = fight.startTime;
  let events = 0;
  // Guard the loop: a pathological fight must not page forever and drain the rate limit.
  for (let page = 0; page < 12; page++) {
    const res = await q<{
      reportData: { report: { events: { data: CastEvent[]; nextPageTimestamp: number | null } } };
    }>(`casts ${fight.name} p${page + 1}`, ENEMY_CASTS, {
      code,
      start,
      end: fight.endTime,
      fight: fight.id,
    });
    const { data, nextPageTimestamp } = res.reportData.report.events;
    for (const e of data ?? []) {
      events++;
      // 'cast' only. Counting 'begincast' too would double every cast that has a cast bar and
      // silently halve the apparent rate of exactly the slow, telegraphed mechanics we want to keep.
      if (e.type !== 'cast') continue;
      const id = e.abilityGameID;
      if (id == null || e.sourceID == null) continue;
      let agg = casts.get(id);
      if (!agg) {
        agg = { casts: 0, instances: new Set() };
        casts.set(id, agg);
      }
      agg.casts++;
      // A single-instance NPC omits sourceInstance entirely, so it collapses to one key.
      agg.instances.add(`${e.sourceID}:${e.sourceInstance ?? 0}`);
    }
    if (!nextPageTimestamp) break;
    start = nextPageTimestamp;
  }

  const rows: EnemyCastRow[] = [];
  for (const [spellId, agg] of casts) {
    const ref = abilityRef.get(spellId);
    rows.push({
      spellId,
      name: ref?.name ?? `spell ${spellId}`,
      icon: ref?.icon,
      casts: agg.casts,
      sourceName: '',
      sourceInstances: agg.instances.size,
    });
  }
  return { rows, events };
}

interface Sample {
  encounterID: number;
  name: string;
  code: string;
  fightID: number;
  durationMs: number;
  rows: EnemyCastRow[];
  /** lorrgs-curated ids for this encounter: the ground-truth labels. */
  truth: Set<number>;
  events: number;
}

/** Precision/recall of the derived set against the lorrgs labels, at one threshold. */
function score(samples: Sample[], maxCastRate: number, playerSpellIds: Set<number>) {
  let tp = 0;
  let fp = 0;
  let fn = 0;
  const misses: string[] = [];
  for (const s of samples) {
    const verdicts = explainDerivation(s.rows, {
      maxCastRate,
      sampledDurationMs: s.durationMs,
      playerSpellIds,
    });
    const keptIds = new Set(verdicts.filter((v) => v.kept).map((v) => v.row.spellId));
    for (const id of s.truth) {
      // Only count a label as missable if the ability actually appears in the sampled pull. A
      // mechanic that never fired cannot be a failure of the threshold.
      const present = s.rows.some((r) => r.spellId === id);
      if (!present) continue;
      if (keptIds.has(id)) tp++;
      else {
        fn++;
        misses.push(`${s.name}: ${s.rows.find((r) => r.spellId === id)?.name ?? id}`);
      }
    }
    for (const id of keptIds) if (!s.truth.has(id)) fp++;
  }
  const precision = tp + fp === 0 ? 0 : tp / (tp + fp);
  const recall = tp + fn === 0 ? 0 : tp / (tp + fn);
  // F2 weights recall over precision: a dropped mechanic is worse than one extra icon (spec §5).
  const f2 =
    precision + recall === 0 ? 0 : (5 * precision * recall) / (4 * precision + recall);
  return { maxCastRate, tp, fp, fn, precision, recall, f2, misses };
}

async function main(): Promise<void> {
  mkdirSync(OUT_DIR, { recursive: true });
  client = new GraphQLClient(env.WCL_GRAPHQL_URL, {
    headers: { authorization: `Bearer ${await getAccessToken()}` },
  });

  const playerSpellIds = new Set(SEED_ABILITIES.map((a) => a.spellId));
  const wanted = new Map<number, string>(
    Object.entries(MIDNIGHT_S1.encounters).map(([id, name]) => [Number(id), name]),
  );

  // 1. Find reports covering the archived tier's zones.
  const codes: string[] = [];
  for (const zone of MIDNIGHT_S1.zoneIds) {
    const res = await q<{ reportData: { reports: { data: { code: string }[] } } }>(
      `reports zone ${zone}`,
      REPORTS_QUERY,
      { zone },
    );
    for (const r of res.reportData.reports.data ?? []) codes.push(r.code);
  }

  // 2. One representative pull per encounter: prefer a kill, then the longest.
  const best = new Map<number, { code: string; fight: Fight; abilityRef: Map<number, { name: string; icon?: string }> }>();
  for (const code of codes) {
    if (best.size === wanted.size) break;
    const res = await q<{
      reportData: {
        report: { masterData: { abilities: { gameID: number; name: string; icon: string }[] }; fights: Fight[] };
      };
    }>(`fights ${code}`, FIGHTS_QUERY, { code });
    const rep = res.reportData.report;
    if (!rep) continue;
    const abilityRef = new Map(
      (rep.masterData?.abilities ?? []).map((a) => [
        a.gameID,
        { name: a.name, icon: a.icon?.replace(/\.(jpg|png)$/i, '') },
      ]),
    );
    for (const f of rep.fights ?? []) {
      if (!wanted.has(f.encounterID)) continue;
      if (!BOSS_ABILITIES[f.encounterID]?.length) continue;
      const dur = f.endTime - f.startTime;
      const cur = best.get(f.encounterID);
      const curDur = cur ? cur.fight.endTime - cur.fight.startTime : -1;
      const score = (f.kill ? 1e9 : 0) + dur;
      const curScore = cur ? (cur.fight.kill ? 1e9 : 0) + curDur : -1;
      if (score > curScore) best.set(f.encounterID, { code, fight: f, abilityRef });
    }
  }

  console.log(`\nsampling ${best.size} of ${wanted.size} archived encounters`);

  // 3. Aggregate each sample.
  const samples: Sample[] = [];
  for (const [encounterID, sel] of best) {
    const { rows, events } = await collectRows(sel.code, sel.fight, sel.abilityRef);
    samples.push({
      encounterID,
      name: wanted.get(encounterID) ?? String(encounterID),
      code: sel.code,
      fightID: sel.fight.id,
      durationMs: sel.fight.endTime - sel.fight.startTime,
      rows,
      truth: new Set((BOSS_ABILITIES[encounterID] ?? []).map((b) => b.spellId)),
      events,
    });
  }

  console.log('\n=== samples ===');
  for (const s of samples) {
    console.log(
      `  ${s.name.padEnd(30)} ${s.code} f${String(s.fightID).padEnd(4)} ` +
        `${(s.durationMs / 1000).toFixed(0).padStart(4)}s  ${String(s.events).padStart(6)} events  ` +
        `${String(s.rows.length).padStart(3)} distinct spells  ${s.truth.size} curated`,
    );
  }

  // 4. Sweep the threshold.
  console.log('\n=== threshold sweep (casts per instance per minute) ===');
  console.log('  rate      TP   FP   FN   precision  recall   F2');
  const results = [];
  for (const rate of [0.5, 1, 1.5, 2, 3, 4, 5, 6, 8, 10, 15, 20, 30, 60]) {
    const r = score(samples, rate, playerSpellIds);
    results.push(r);
    console.log(
      `  ${String(rate).padStart(5)}  ${String(r.tp).padStart(4)} ${String(r.fp).padStart(4)} ` +
        `${String(r.fn).padStart(4)}     ${r.precision.toFixed(3)}   ${r.recall.toFixed(3)}  ${r.f2.toFixed(3)}`,
    );
  }

  const bestResult = results.reduce((a, b) => (b.f2 > a.f2 ? b : a));
  console.log(
    `\nbest F2 ${bestResult.f2.toFixed(3)} at rate ${bestResult.maxCastRate} ` +
      `(precision ${bestResult.precision.toFixed(3)}, recall ${bestResult.recall.toFixed(3)})`,
  );
  if (bestResult.misses.length) {
    console.log(`\nmissed mechanics at that threshold (${bestResult.misses.length}):`);
    for (const m of bestResult.misses.slice(0, 25)) console.log(`  - ${m}`);
  }
  console.log(`\ntotal rate-limit points spent: ${totalSpent.toFixed(1)}`);
  console.log(`events fetched: ${samples.reduce((n, s) => n + s.events, 0)}`);

  writeFileSync(
    `${OUT_DIR}boss-row-calibration.json`,
    JSON.stringify({ samples: samples.map((s) => ({ ...s, truth: [...s.truth] })), results }, null, 2),
  );
  console.log(`\nwritten to ${OUT_DIR}boss-row-calibration.json`);
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
