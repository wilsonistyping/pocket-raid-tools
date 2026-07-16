/**
 * Phase 0b probe for `docs/SPEC-MPLUS-COMPARE.md`, closing two gaps review 4 found in v5:
 *
 *  1. DEATH SCOPING CORRECTNESS. Phase 0 measured a sourceID-scoped Deaths query on a run where
 *     the player never died: 0 events proves COST, not correctness. The shipped path
 *     (cooldowns.ts:367) fetches Deaths UNSCOPED and identifies the dead player by `targetID`.
 *     If a board row scopes deaths by sourceID it may silently render none. Compare, on a run
 *     with a KNOWN death:
 *        a) unscoped + local targetID filter   (what ships today)
 *        b) sourceID-scoped
 *        c) targetID-scoped                     (if supported)
 *
 *  2. FIGHT-SCOPED SPEC for the own-run flow. ReportMeta derives spec report-wide and drops it for
 *     spec-swappers (report.ts:184), so `/own-run?code` cannot name a player's spec for a given run.
 *     summary.ts:143 shows CombatantInfo EVENTS carry per-fight `specID` + `talentTree`. Check
 *     whether one CombatantInfo fetch resolves spec per fight.
 *
 * Read-only, cache-bypassing, rateLimitData on every call.
 * Run: pnpm --filter @raid/server exec tsx scripts/phase0b-deaths-and-spec.ts
 */
import { GraphQLClient } from 'graphql-request';
import { writeFileSync, mkdirSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { getAccessToken } from '../src/wcl/auth.js';
import { env } from '../src/env.js';
import { REPORT_QUERY } from '../src/wcl/queries.js';

const OUT_DIR = fileURLToPath(new URL('../../../data/phase0/', import.meta.url));
const CODE = 'dGhgbkAz2NpW1QR3'; // the Phase 0 report: 14 fights, 11 keystone runs

let client: GraphQLClient;
let lastSpent: number | null = null;

async function q<T>(label: string, query: string, variables: Record<string, unknown> = {}): Promise<T> {
  const withRate = query.replace(
    /}\s*$/,
    '  rateLimitData { limitPerHour pointsSpentThisHour pointsResetIn }\n}',
  );
  const t0 = Date.now();
  const data = (await client.request(withRate, variables)) as T & {
    rateLimitData: { pointsSpentThisHour: number };
  };
  const ms = Date.now() - t0;
  const spent = data.rateLimitData.pointsSpentThisHour;
  const delta = lastSpent === null ? null : +(spent - lastSpent).toFixed(2);
  lastSpent = spent;
  console.log(`[cost] ${label.padEnd(34)} ${delta === null ? '(base)' : `${String(delta).padStart(6)} pts`}  ${String(ms).padStart(5)}ms`);
  return data;
}

const EVENTS = /* GraphQL */ `
  query Ev(
    $code: String!
    $start: Float!
    $end: Float!
    $fightIDs: [Int]!
    $dataType: EventDataType!
    $sourceID: Int
    $targetID: Int
  ) {
    reportData {
      report(code: $code) {
        events(
          dataType: $dataType
          hostilityType: Friendlies
          startTime: $start
          endTime: $end
          fightIDs: $fightIDs
          sourceID: $sourceID
          targetID: $targetID
          limit: 10000
        ) {
          data
          nextPageTimestamp
        }
      }
    }
  }
`;

interface DeathEvent {
  timestamp: number;
  fight?: number;
  sourceID?: number;
  targetID?: number;
  type?: string;
}

async function main(): Promise<void> {
  mkdirSync(OUT_DIR, { recursive: true });
  client = new GraphQLClient(env.WCL_GRAPHQL_URL, {
    headers: { Authorization: `Bearer ${await getAccessToken()}` },
    signal: AbortSignal.timeout(30_000),
  });

  const rep = await q<{
    reportData: {
      report: {
        masterData: { actors: Array<{ id: number; name: string; type: string; subType: string }> };
        fights: Array<{ id: number; difficulty: number | null; startTime: number; endTime: number; keystoneLevel?: number; friendlyPlayers: number[] | null }>;
      };
    };
  }>('REPORT_QUERY', REPORT_QUERY, { code: CODE });

  const actorName = new Map(rep.reportData.report.masterData.actors.map((a) => [a.id, a.name]));
  const keystone = rep.reportData.report.fights.filter((f) => f.difficulty === 10);
  const start = Math.min(...keystone.map((f) => f.startTime));
  const end = Math.max(...keystone.map((f) => f.endTime));

  // --- 1. Find a run with a known death (unscoped, exactly as cooldowns.ts does) --------------
  const unscopedAll = await q<{
    reportData: { report: { events: { data: DeathEvent[]; nextPageTimestamp: number | null } } };
  }>('Deaths UNSCOPED (all keystone)', EVENTS, {
    code: CODE,
    fightIDs: keystone.map((f) => f.id),
    start,
    end,
    dataType: 'Deaths',
  });
  const deaths = unscopedAll.reportData.report.events.data;
  console.log(`\n=== Deaths across ${keystone.length} keystone runs: ${deaths.length} ===`);
  if (!deaths.length) {
    console.log('No deaths in this report; cannot verify. Pick another report.');
    return;
  }
  console.log(`  sample death event: ${JSON.stringify(deaths[0])}`);
  const byFight = new Map<number, DeathEvent[]>();
  for (const d of deaths) {
    if (d.fight == null) continue;
    byFight.set(d.fight, [...(byFight.get(d.fight) ?? []), d]);
  }
  for (const [f, ds] of byFight) {
    console.log(
      `  fight ${String(f).padStart(2)}: ${ds.length} death(s) -> targets ${[...new Set(ds.map((d) => `${d.targetID}:${actorName.get(d.targetID!) ?? '?'}`))].join(', ')}`,
    );
  }

  const [FIGHT, fightDeaths] = [...byFight.entries()].sort((a, b) => b[1].length - a[1].length)[0];
  const theFight = keystone.find((f) => f.id === FIGHT)!;
  const VICTIM = fightDeaths[0].targetID!;
  console.log(`\nChosen: fight ${FIGHT}, victim actor ${VICTIM} (${actorName.get(VICTIM)}), ${fightDeaths.filter((d) => d.targetID === VICTIM).length} death(s) for them`);

  const base = { code: CODE, fightIDs: [FIGHT], start: theFight.startTime, end: theFight.endTime, dataType: 'Deaths' };

  // a) what ships: unscoped, filter targetID locally
  const a = await q<{ reportData: { report: { events: { data: DeathEvent[] } } } }>(
    'a) Deaths unscoped + local filter',
    EVENTS,
    base,
  );
  const aRaw = a.reportData.report.events.data.length;
  const aCount = a.reportData.report.events.data.filter((d) => d.targetID === VICTIM).length;

  // b) sourceID-scoped (what the v5 spec/probe assumed)
  const b = await q<{ reportData: { report: { events: { data: DeathEvent[] } } } }>(
    'b) Deaths sourceID-scoped',
    EVENTS,
    { ...base, sourceID: VICTIM },
  );
  const bCount = b.reportData.report.events.data.filter((d) => d.targetID === VICTIM).length;
  const bRaw = b.reportData.report.events.data.length;

  // c) targetID-scoped
  let cCount = -1;
  let cRaw = -1;
  try {
    const c = await q<{ reportData: { report: { events: { data: DeathEvent[] } } } }>(
      'c) Deaths targetID-scoped',
      EVENTS,
      { ...base, targetID: VICTIM },
    );
    cRaw = c.reportData.report.events.data.length;
    cCount = c.reportData.report.events.data.filter((d) => d.targetID === VICTIM).length;
  } catch (err) {
    console.log(`  c) targetID-scoped FAILED: ${err instanceof Error ? err.message.slice(0, 160) : err}`);
  }

  /**
   * A scoped param must be judged on its RAW row count, not on rows-after-a-local-filter.
   * An IGNORED param returns every row (raw === aRaw) and then "passes" a local filter,
   * which is exactly how a silently-ignored arg masquerades as working.
   */
  const verdict = (raw: number, filtered: number): string => {
    if (raw === -1) return 'UNSUPPORTED (query errored)';
    if (raw === aRaw && aRaw !== aCount) return `IGNORED by the server (returned all ${raw} rows, not the victim's ${aCount})`;
    if (raw === aCount && filtered === aCount) return `EFFECTIVE (server returned exactly the victim's ${raw} rows)`;
    return `UNEXPECTED (raw ${raw}, filtered ${filtered}, reference ${aCount})`;
  };

  console.log(`\n=== DEATH SCOPING VERDICT (victim actor ${VICTIM}) ===`);
  console.log(`  reference: fight ${FIGHT} has ${aRaw} deaths total; victim ${VICTIM} died ${aCount}x`);
  console.log(`  a) unscoped + local targetID filter : raw ${aRaw} -> ${aCount}  [shipped behaviour, cooldowns.ts:367]`);
  console.log(`  b) sourceID-scoped                  : raw ${bRaw} -> ${bCount}   ${verdict(bRaw, bCount)}`);
  console.log(`  c) targetID-scoped                  : raw ${cRaw} -> ${cCount}   ${verdict(cRaw, cCount)}`);
  console.log(
    `\n  NOTE the shape: a death event is { sourceID: -1, targetID: <victim>, killerID: <killer> }.\n` +
      `  So the payload's own sourceID is NOT the victim, yet the sourceID ARGUMENT may still scope\n` +
      `  to the dying actor. Argument semantics and payload semantics are different things here.`,
  );
  save('deaths-verdict', { fight: FIGHT, victim: VICTIM, a: aCount, b: bCount, bRaw, c: cCount, cRaw, sample: deaths.slice(0, 3) });

  // --- 2. Fight-scoped spec via CombatantInfo events (own-run flow) --------------------------
  const ci = await q<{
    reportData: { report: { events: { data: Array<{ sourceID?: number; specID?: number; fight?: number; talentTree?: unknown[] }> } } };
  }>('CombatantInfo (one fight)', EVENTS, { ...base, dataType: 'CombatantInfo' });
  const rows = ci.reportData.report.events.data;
  console.log(`\n=== Fight-scoped spec via CombatantInfo events (fight ${FIGHT}) ===`);
  console.log(`  rows: ${rows.length} (friendlyPlayers: ${theFight.friendlyPlayers?.length ?? 0})`);
  for (const r of rows) {
    console.log(
      `    actor ${String(r.sourceID).padStart(3)} ${(actorName.get(r.sourceID!) ?? '?').padEnd(14)} specID=${r.specID}  talentTree=${r.talentTree?.length ?? 0} entries`,
    );
  }
  console.log(
    `  => ${rows.length > 0 && rows.every((r) => r.specID != null)
      ? 'CombatantInfo yields per-fight specID for every player in ONE query: the own-run spec source.'
      : 'CombatantInfo did NOT yield specID for all players; own-run needs fight-scoped playerDetails.'}`,
  );
  save('combatantinfo-fight', rows);

  // --- 3. Raw captures the row-pipeline fixtures need (review 4: fixtures cover picker/ranking
  //        and the hero bug, but NOT the central Compare row pipeline) ------------------------
  const { SEED_ABILITIES } = await import('@raid/core');
  const ids = [
    ...new Set([
      ...SEED_ABILITIES.map((d: { id: number }) => d.id),
      ...SEED_ABILITIES.flatMap((d: { aliases?: number[] }) => d.aliases ?? []),
    ]),
  ];
  const EVENTS_FILTERED = EVENTS.replace('$targetID: Int', '$targetID: Int, $filter: String').replace(
    'targetID: $targetID',
    'targetID: $targetID\n          filterExpression: $filter',
  );
  const casts = await q<{ reportData: { report: { events: { data: unknown[] } } } }>(
    'Casts sourceID-scoped (fixture)',
    EVENTS_FILTERED,
    { ...base, dataType: 'Casts', sourceID: VICTIM, filter: `ability.id in (${ids.join(', ')})` },
  );

  save('report-raw', rep.reportData.report);
  save('deaths-fight-unscoped', a.reportData.report.events.data);
  save('deaths-fight-scoped', b.reportData.report.events.data);
  save('casts-fight-scoped', casts.reportData.report.events.data);
  save('fixture-context', {
    code: CODE,
    fight: FIGHT,
    victimActorId: VICTIM,
    victimName: actorName.get(VICTIM),
    deathsInFight: aRaw,
    victimDeaths: aCount,
    sourceIdScopingEffective: bRaw === aCount,
    targetIdScopingIgnored: cRaw === aRaw,
  });
  console.log(`\nsaved raw row-pipeline captures -> data/phase0/ (report-raw, deaths-*, casts-*, combatantinfo-*)`);
  console.log(`total spent this probe: ${lastSpent!.toFixed(1)} / 3600`);
}

function save(name: string, data: unknown): void {
  writeFileSync(`${OUT_DIR}${name}.json`, JSON.stringify(data, null, 2));
}

main().catch((err) => {
  console.error('\n[phase0b] FAILED:', err instanceof Error ? err.message : err);
  if (err && typeof err === 'object' && 'response' in err) {
    console.error(JSON.stringify((err as { response: unknown }).response, null, 2).slice(0, 2500));
  }
  process.exit(1);
});
