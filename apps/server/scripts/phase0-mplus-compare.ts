/**
 * Phase 0 verification probe for `docs/SPEC-MPLUS-COMPARE.md`.
 *
 * Read-only. Deliberately does NOT go through `wcl/client.ts`: that cache has no TTL yet, so
 * running mutable rankings through it would permanently poison `data/cache.sqlite` with exactly
 * the stale-leaderboard bug the spec exists to fix. Every call here is direct + uncached, and
 * carries `rateLimitData` so cost per query family is measured, never estimated (spec §3).
 *
 * Lives under apps/server (not /scripts) because pnpm's strict node_modules only resolves
 * graphql-request / dotenv for this package.
 *
 * Run: pnpm --filter @raid/server exec tsx scripts/phase0-mplus-compare.ts
 * Verification tooling, not feature code.
 */
import { GraphQLClient } from 'graphql-request';
import { writeFileSync, mkdirSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { getAccessToken } from '../src/wcl/auth.js';
import { env } from '../src/env.js';
import { REPORT_QUERY, EVENTS_QUERY } from '../src/wcl/queries.js';

const OUT_DIR = fileURLToPath(new URL('../../../data/phase0/', import.meta.url));

let client: GraphQLClient;
let lastSpent: number | null = null;

interface RateLimit {
  limitPerHour: number;
  pointsSpentThisHour: number;
  pointsResetIn: number;
}

/** Every probe query appends rateLimitData so cost is measured, never estimated. */
async function q<T>(label: string, query: string, variables: Record<string, unknown> = {}): Promise<T> {
  const withRate = query.replace(
    /}\s*$/,
    '  rateLimitData { limitPerHour pointsSpentThisHour pointsResetIn }\n}',
  );
  const t0 = Date.now();
  const data = (await client.request(withRate, variables)) as T & { rateLimitData: RateLimit };
  const ms = Date.now() - t0;
  const spent = data.rateLimitData.pointsSpentThisHour;
  const delta = lastSpent === null ? null : +(spent - lastSpent).toFixed(3);
  lastSpent = spent;
  console.log(
    `[cost] ${label.padEnd(28)} ${delta === null ? '  (baseline)' : `${String(delta).padStart(8)} pts`}` +
      `  ${String(ms).padStart(5)}ms   spent=${spent.toFixed(1)}/${data.rateLimitData.limitPerHour}`,
  );
  return data;
}

function save(name: string, data: unknown): void {
  writeFileSync(`${OUT_DIR}${name}.json`, JSON.stringify(data, null, 2));
  console.log(`       saved -> data/phase0/${name}.json`);
}

async function main(): Promise<void> {
  mkdirSync(OUT_DIR, { recursive: true });
  const token = await getAccessToken();
  client = new GraphQLClient(env.WCL_GRAPHQL_URL, {
    headers: { Authorization: `Bearer ${token}` },
    signal: AbortSignal.timeout(30_000),
  });

  await q<unknown>('baseline', `query B { worldData { expansions { id } } }`);

  // --- Season selection incl. `frozen` (spec §3 [CONFIRM]) -------------------------------
  // Rule under test: exactly one UNFROZEN zone containing keystone difficulty 10.
  const zones = await q<{
    worldData: {
      zones: Array<{
        id: number;
        name: string;
        frozen: boolean;
        expansion: { id: number; name: string } | null;
        difficulties: Array<{ id: number; name: string }> | null;
        encounters: Array<{ id: number; name: string }> | null;
      }>;
    };
  }>(
    'worldData.zones',
    `query Zones {
      worldData {
        zones {
          id
          name
          frozen
          expansion { id name }
          difficulties { id name }
          encounters { id name }
        }
      }
    }`,
  );
  save('zones', zones.worldData.zones);

  const withKeystone = zones.worldData.zones.filter((z) =>
    (z.difficulties ?? []).some((d) => d.id === 10 || /keystone/i.test(d.name)),
  );
  const unfrozen = withKeystone.filter((z) => !z.frozen);

  console.log(`\n=== Season selection rule ===`);
  console.log(`zones total:              ${zones.worldData.zones.length}`);
  console.log(`zones w/ keystone diff:   ${withKeystone.length}`);
  for (const z of withKeystone) {
    const diffs = (z.difficulties ?? []).map((d) => `${d.id}:${d.name}`).join(', ');
    console.log(
      `  ${z.frozen ? 'FROZEN  ' : 'UNFROZEN'} zone ${String(z.id).padStart(3)} "${z.name}" ` +
        `(${z.expansion?.name ?? '?'}) encounters=${z.encounters?.length ?? 0} diffs=[${diffs}]`,
    );
  }
  console.log(
    `\nRULE RESULT: ${unfrozen.length} unfrozen keystone zone(s) -> ` +
      (unfrozen.length === 1
        ? `UNAMBIGUOUS: zone ${unfrozen[0].id} "${unfrozen[0].name}"`
        : `AMBIGUOUS -> spec §3 selection rule needs revision`),
  );
  if (unfrozen.length === 0) return;

  const season = unfrozen[0];
  console.log(`\nSeason zone ${season.id} "${season.name}" dungeons:`);
  for (const e of season.encounters ?? []) console.log(`  ${String(e.id).padStart(6)}  ${e.name}`);
  save('season-encounters', { zoneId: season.id, name: season.name, encounters: season.encounters });

  // --- Class/spec picker source (owner reported verified; re-confirm + capture fixture) ----
  const classes = await q<{
    gameData: {
      classes: Array<{
        id: number;
        name: string;
        slug: string;
        specs: Array<{ id: number; name: string; slug: string }>;
      }>;
    };
  }>(
    'gameData.classes',
    `query Classes($zone: Int!) {
      gameData {
        classes(zone_id: $zone) { id name slug specs { id name slug } }
      }
    }`,
    { zone: season.id },
  );
  save('classes', classes.gameData.classes);
  console.log(`\n=== Picker source ===`);
  console.log(`classes: ${classes.gameData.classes.length}`);
  for (const c of classes.gameData.classes) {
    console.log(`  ${c.name.padEnd(14)} [${c.slug}] ${c.specs.map((s) => s.name).join(', ')}`);
  }

  // The zone's difficulty list is its own source of truth; do not hardcode 10.
  const keystoneDiff = (season.difficulties ?? [])[0];
  console.log(
    `\nkeystone difficulty from zone: id=${keystoneDiff?.id} name="${keystoneDiff?.name}" ` +
      `(zone has ${(season.difficulties ?? []).length} difficulty/ies)`,
  );

  // --- characterRankings shape + the dedupe branch decision (spec §3) ---------------------
  const DUNGEON = (season.encounters ?? []).find((e) => /pit of saron/i.test(e.name)) ?? (season.encounters ?? [])[0];
  const CLASS = 'DemonHunter';
  const SPEC = 'Havoc';
  console.log(`\n=== characterRankings: ${DUNGEON.name} (${DUNGEON.id}) ${CLASS}/${SPEC} ===`);

  const ranks = await q<{ worldData: { encounter: { name: string; characterRankings: unknown } } }>(
    'characterRankings p1',
    `query Ranks($enc: Int!, $diff: Int!, $page: Int!) {
      worldData {
        encounter(id: $enc) {
          name
          characterRankings(
            className: "${CLASS}"
            specName: "${SPEC}"
            metric: dps
            difficulty: $diff
            page: $page
          )
        }
      }
    }`,
    { enc: DUNGEON.id, diff: keystoneDiff?.id ?? 10, page: 1 },
  );
  save('rankings-p1-raw', ranks.worldData.encounter.characterRankings);

  const cr = ranks.worldData.encounter.characterRankings as {
    page?: number;
    hasMorePages?: boolean;
    count?: number;
    rankings?: Array<Record<string, unknown>>;
  };
  console.log(`top-level keys: ${JSON.stringify(Object.keys(cr))}`);
  console.log(`page=${cr.page} hasMorePages=${cr.hasMorePages} count=${cr.count} rankings=${cr.rankings?.length}`);

  const rows = cr.rankings ?? [];
  if (rows.length) {
    console.log(`\n--- entry[0] full shape ---`);
    console.log(JSON.stringify(rows[0], null, 2).slice(0, 2500));
    console.log(`\n--- entry key presence across ${rows.length} rows ---`);
    const keys = new Set<string>();
    for (const r of rows) for (const k of Object.keys(r)) keys.add(k);
    for (const k of [...keys].sort()) {
      const present = rows.filter((r) => r[k] !== undefined && r[k] !== null).length;
      console.log(`  ${k.padEnd(22)} ${present}/${rows.length}`);
    }
  }

  // --- THE dedupe branch decision (spec §3 tree): hunt a real multi-upload pair -----------
  // Widen the sample across pages: multi-uploads are rare, and one page may contain none.
  type Entry = {
    name: string;
    server?: { name?: string; region?: string };
    bracketData?: number;
    amount?: number;
    startTime?: number;
    duration?: number;
    report?: { code?: string; fightID?: number };
  };
  const all: Array<Entry & { rank: number }> = [];
  const PAGES = 3;
  for (let p = 1; p <= PAGES; p++) {
    const pg =
      p === 1
        ? cr
        : ((
            await q<{ worldData: { encounter: { characterRankings: unknown } } }>(
              `characterRankings p${p}`,
              `query Ranks($enc: Int!, $diff: Int!, $page: Int!) {
                worldData {
                  encounter(id: $enc) {
                    characterRankings(
                      className: "${CLASS}"
                      specName: "${SPEC}"
                      metric: dps
                      difficulty: $diff
                      page: $page
                    )
                  }
                }
              }`,
              { enc: DUNGEON.id, diff: keystoneDiff?.id ?? 10, page: p },
            )
          ).worldData.encounter.characterRankings as typeof cr);
    const pr = (pg.rankings ?? []) as Entry[];
    pr.forEach((r, i) => all.push({ ...r, rank: (p - 1) * 100 + i + 1 }));
    if (!pg.hasMorePages) break;
  }

  const idOf = (e: Entry) => `${e.name}-${e.server?.name ?? '?'}-${e.server?.region ?? '?'}`;
  const byChar = new Map<string, Array<Entry & { rank: number }>>();
  for (const e of all) {
    const k = idOf(e);
    if (!byChar.has(k)) byChar.set(k, []);
    byChar.get(k)!.push(e);
  }
  const dupChars = [...byChar.entries()].filter(([, v]) => v.length > 1);

  console.log(`\n=== DEDUPE BRANCH DECISION (spec §3) ===`);
  console.log(`sampled ${all.length} rows over ${PAGES} page(s); ${byChar.size} unique characters`);
  console.log(`characters appearing >1x: ${dupChars.length}`);

  const overlaps = (a: Entry, b: Entry): boolean => {
    if (a.startTime == null || b.startTime == null || a.duration == null || b.duration == null) return false;
    return a.startTime < b.startTime + b.duration && b.startTime < a.startTime + a.duration;
  };

  let multiUpload = 0;
  let exactDup = 0;
  let separateAttempt = 0;
  for (const [char, entries] of dupChars) {
    console.log(`\n  ${char}  (${entries.length} entries)`);
    for (const e of entries) {
      console.log(
        `    #${String(e.rank).padStart(3)} +${e.bracketData} ${Math.round(e.amount ?? 0).toString().padStart(7)} dps` +
          `  ${e.report?.code}:${e.report?.fightID}  start=${e.startTime} dur=${e.duration}`,
      );
    }
    for (let i = 0; i < entries.length; i++) {
      for (let j = i + 1; j < entries.length; j++) {
        const a = entries[i];
        const b = entries[j];
        const sameRef = a.report?.code === b.report?.code && a.report?.fightID === b.report?.fightID;
        const ov = overlaps(a, b);
        let verdict: string;
        if (sameRef) {
          verdict = 'EXACT DUP (same code:fightID)';
          exactDup++;
        } else if (ov) {
          verdict = '*** MULTI-UPLOAD: different codes, OVERLAPPING windows ***';
          multiUpload++;
        } else {
          verdict = 'separate attempt (no overlap)';
          separateAttempt++;
        }
        const gap =
          a.startTime != null && b.startTime != null ? Math.abs(a.startTime - b.startTime) : NaN;
        console.log(`      #${a.rank} vs #${b.rank}: ${verdict}  |startDelta|=${gap}ms`);
      }
    }
  }

  // H0: anonymous rankings -- shape, detectability, volume. (They collapse into one pseudo-character
  //     under idOf(), which would otherwise masquerade as a same-bracket duplicate in H1.)
  const isAnon = (e: Entry) => e.name === 'Anonymous' || e.server?.name == null;
  const anon = all.filter(isAnon);
  console.log(`\n=== H0: anonymous rankings ===`);
  console.log(`  anonymous rows: ${anon.length}/${all.length}`);
  console.log(`  detectable by name === 'Anonymous': ${all.filter((e) => e.name === 'Anonymous').length}`);
  console.log(`  detectable by missing server:       ${all.filter((e) => e.server?.name == null).length}`);
  if (anon.length) {
    console.log(`  sample anonymous entry:`);
    console.log(JSON.stringify(anon[0], null, 2).slice(0, 900));
    console.log(
      `  anonymous rows carrying a report ref: ${anon.filter((e) => e.report?.code).length}/${anon.length}`,
    );
  }

  // H1: does WCL already dedupe to one entry per (character, bracket)? If so, a character's
  //     same real run can never appear twice, and the whole ref/refCount subsystem is dead code.
  //     Anonymous rows are EXCLUDED: they are not a character identity.
  let sameBracketPairs = 0;
  const sameBracketExamples: string[] = [];
  const namedDupChars = dupChars.filter(([, v]) => !isAnon(v[0]));
  for (const [char, entries] of namedDupChars) {
    const seen = new Map<number, number>();
    for (const e of entries) {
      const b = e.bracketData ?? -1;
      seen.set(b, (seen.get(b) ?? 0) + 1);
    }
    for (const [b, n] of seen) {
      if (n > 1) {
        sameBracketPairs++;
        sameBracketExamples.push(`${char} has ${n} entries at +${b}`);
      }
    }
  }

  // H2: can two DIFFERENT characters of this spec share one run? (the reviewer's "two same-spec
  //     players in one group" case, which the row model must keep as two rows)
  const byRun = new Map<string, Array<Entry & { rank: number }>>();
  for (const e of all) {
    const k = `${e.report?.code}:${e.report?.fightID}`;
    if (!byRun.has(k)) byRun.set(k, []);
    byRun.get(k)!.push(e);
  }
  const sharedRuns = [...byRun.entries()].filter(
    ([, v]) => new Set(v.map((e) => idOf(e))).size > 1,
  );

  console.log(`\n=== H1: is WCL already deduping per (character, bracket)? ===`);
  console.log(`  characters with 2+ entries at the SAME bracket: ${sameBracketPairs}`);
  for (const ex of sameBracketExamples.slice(0, 10)) console.log(`    ${ex}`);
  console.log(
    `  => ${sameBracketPairs === 0
      ? 'ZERO. Consistent with WCL returning one best entry per (character, bracket).'
      : 'NON-ZERO. Same-character same-bracket duplicates DO occur; ref grouping is needed.'}`,
  );

  console.log(`\n=== H2: do two different same-spec characters share one run? ===`);
  console.log(`  runs (code:fightID) hosting 2+ distinct characters: ${sharedRuns.length}`);
  for (const [run, v] of sharedRuns.slice(0, 10)) {
    console.log(`    ${run} -> ${v.map((e) => `#${e.rank} ${idOf(e)} +${e.bracketData}`).join(' | ')}`);
  }
  console.log(
    `  => ${sharedRuns.length > 0
      ? 'CONFIRMED: the row model MUST keep these as separate rows (dedupe by run alone would be wrong).'
      : 'none in this sample (rare: needs two of the same spec in one group).'}`,
  );

  console.log(`\n--- pair classification ---`);
  console.log(`  exact dups (same code:fightID):        ${exactDup}`);
  console.log(`  multi-upload (diff code, overlapping): ${multiUpload}`);
  console.log(`  separate attempts (no overlap):        ${separateAttempt}`);
  console.log(
    `\nBRANCH: ` +
      (multiUpload > 0
        ? `A or B -- real multi-upload pair(s) FOUND; inspect |startDelta| above for whether overlap is clean (A) or needs tolerance (B).`
        : `no multi-upload pair observed in this sample. Widen the sample or adopt branch C. ` +
          `Absence here is NOT proof they do not exist.`),
  );
  save('dedupe-sample', { sampled: all.length, uniqueChars: byChar.size, dupChars: dupChars.map(([k, v]) => ({ char: k, entries: v })) });

  // --- Cost model + hero-spec source (spec §7 Phase 0 deliverables 3 & 4) -----------------
  const top = all.find((e) => !isAnon(e) && e.report?.code)!;
  const CODE = top.report!.code!;
  const FIGHT = top.report!.fightID!;
  console.log(`\n=== Cost model on a real run: ${CODE}:${FIGHT} (${idOf(top)} +${top.bracketData}) ===`);

  // The EXACT exported REPORT_QUERY (the earlier probe's stand-in omitted masterData.abilities,
  // dungeonPulls and friendlyPlayers, so it understated real cost).
  const rep = await q<{
    reportData: {
      report: {
        masterData: { actors: Array<{ id: number; name: string; type: string; subType: string }> };
        fights: Array<{
          id: number;
          difficulty: number | null;
          startTime: number;
          endTime: number;
          friendlyPlayers: number[] | null;
          dungeonPulls: unknown[] | null;
        }>;
      };
    };
  }>('REPORT_QUERY (exact)', REPORT_QUERY, { code: CODE });
  const fights = rep.reportData.report.fights;
  const theFight = fights.find((f) => f.id === FIGHT)!;
  console.log(
    `  fights: ${fights.length} (keystone: ${fights.filter((f) => f.difficulty === 10).length})` +
      `  actors: ${rep.reportData.report.masterData.actors.length}` +
      `  dungeonPulls(fight ${FIGHT}): ${theFight.dungeonPulls?.length ?? 0}`,
  );

  // --- Actor resolution fast path (spec §4): friendlyPlayers ∩ masterData.actors, name + class --
  const friendly = new Set(theFight.friendlyPlayers ?? []);
  const candidates = rep.reportData.report.masterData.actors.filter(
    (ac) => ac.type === 'Player' && friendly.has(ac.id) && ac.name === top.name && ac.subType === 'DemonHunter',
  );
  console.log(`\n=== Actor resolution fast path ===`);
  console.log(`  friendlyPlayers in fight ${FIGHT}: ${friendly.size}`);
  console.log(`  name+class matches within them:    ${candidates.length} -> ${JSON.stringify(candidates)}`);
  console.log(
    `  => ${candidates.length === 1
      ? 'UNAMBIGUOUS from data we already fetch; no playerDetails needed for this row.'
      : 'AMBIGUOUS -> fight-scoped playerDetails fallback required (cross-realm name collision).'}`,
  );
  if (candidates.length !== 1) return;
  const ACTOR = candidates[0].id;

  // Hero spec: does combatantInfo arrive WITHOUT includeCombatantInfo (today's query)?
  const pdDefault = await q<{ reportData: { report: { playerDetails: unknown } } }>(
    'playerDetails (as today)',
    `query PD($code: String!, $f: [Int]) {
      reportData { report(code: $code) { playerDetails(fightIDs: $f) } }
    }`,
    { code: CODE, f: [FIGHT] },
  );
  const pdWith = await q<{ reportData: { report: { playerDetails: unknown } } }>(
    'playerDetails (+combatant)',
    `query PDC($code: String!, $f: [Int]) {
      reportData { report(code: $code) { playerDetails(fightIDs: $f, includeCombatantInfo: true) } }
    }`,
    { code: CODE, f: [FIGHT] },
  );
  const countCombatant = (pd: unknown): { players: number; withInfo: number; withTalents: number } => {
    const data = (pd as { data?: { playerDetails?: Record<string, unknown[]> } })?.data?.playerDetails ?? {};
    const flat = Object.values(data).flat() as Array<{ combatantInfo?: { talents?: unknown[] } }>;
    return {
      players: flat.length,
      withInfo: flat.filter((p) => p?.combatantInfo != null && Object.keys(p.combatantInfo).length > 0).length,
      withTalents: flat.filter((p) => (p?.combatantInfo?.talents?.length ?? 0) > 0).length,
    };
  };
  const a = countCombatant(pdDefault.reportData.report.playerDetails);
  const b = countCombatant(pdWith.reportData.report.playerDetails);
  console.log(`\n=== Hero-spec source (spec §3 [CONFIRM]) ===`);
  console.log(`  default query:            players=${a.players} withCombatantInfo=${a.withInfo} withTalents=${a.withTalents}`);
  console.log(`  includeCombatantInfo:true players=${b.players} withCombatantInfo=${b.withInfo} withTalents=${b.withTalents}`);
  console.log(
    `  => ${a.withTalents > 0
      ? 'combatantInfo ARRIVES BY DEFAULT. No query change, no cache invalidation needed.'
      : b.withTalents > 0
        ? 'combatantInfo REQUIRES includeCombatantInfo:true -> query text changes -> playerDetails cache family misses.'
        : 'combatantInfo ABSENT BOTH WAYS -> hero-spec scoping cannot be guaranteed; soften (spec §6).'}`,
  );
  save('playerDetails-default', pdDefault.reportData.report.playerDetails);
  save('playerDetails-combatant', pdWith.reportData.report.playerDetails);

  // Events: the real cost driver. One fight, tracked abilities only, all actors vs one actor.
  const { SEED_ABILITIES } = await import('@raid/core');
  const ids = [
    ...new Set([
      ...SEED_ABILITIES.map((d: { id: number }) => d.id),
      ...SEED_ABILITIES.flatMap((d: { aliases?: number[] }) => d.aliases ?? []),
    ]),
  ];
  const filter = `ability.id in (${ids.join(', ')})`;
  console.log(`\n=== Events cost (tracked ids: ${ids.length}) ===`);

  // Scoped by numeric sourceID, NOT `source.name = "..."`: names collide cross-realm and would
  // need escaping (this dataset has Unicode names like 보오롱 and Mikæl).
  const EVENTS_BY_ACTOR = /* GraphQL */ `
    query EventsByActor(
      $code: String!
      $start: Float!
      $end: Float!
      $fightIDs: [Int]!
      $dataType: EventDataType!
      $filter: String
      $sourceID: Int
    ) {
      reportData {
        report(code: $code) {
          events(
            dataType: $dataType
            hostilityType: Friendlies
            startTime: $start
            endTime: $end
            fightIDs: $fightIDs
            filterExpression: $filter
            sourceID: $sourceID
            limit: 10000
          ) {
            data
            nextPageTimestamp
          }
        }
      }
    }
  `;

  async function events(
    label: string,
    query: string,
    vars: Record<string, unknown>,
  ): Promise<{ pages: number; total: number; cost: number }> {
    const before = lastSpent!;
    let pages = 0;
    let total = 0;
    let start: number | null = theFight.startTime;
    while (start != null && pages < 12) {
      const r: {
        reportData: { report: { events: { data: unknown[]; nextPageTimestamp: number | null } } };
      } = await q(`${label} p${pages + 1}`, query, { ...vars, start, end: theFight.endTime });
      const ev = r.reportData.report.events;
      total += ev.data.length;
      start = ev.nextPageTimestamp;
      pages++;
    }
    const cost = lastSpent! - before;
    console.log(`  ${label.padEnd(26)} ${String(total).padStart(5)} events  ${pages} page(s)  ${cost.toFixed(2)} pts`);
    return { pages, total, cost };
  }

  const base = { code: CODE, fightIDs: [FIGHT], filter };
  // The encounter path today: all players, batched. (Here scoped to one fight for comparability.)
  const castsAll = await events('casts ALL players', EVENTS_QUERY, { ...base, dataType: 'Casts' });
  // The board row: one player, by actor id.
  const castsOne = await events('casts ONE player (id)', EVENTS_BY_ACTOR, { ...base, dataType: 'Casts', sourceID: ACTOR });
  // Death markers are in scope for a row (spec §1).
  const deathsOne = await events('deaths ONE player (id)', EVENTS_BY_ACTOR, {
    ...base,
    dataType: 'Deaths',
    filter: null,
    sourceID: ACTOR,
  });

  const rowCost = 1.0 /* REPORT_QUERY, amortized per report */ + castsOne.cost + deathsOne.cost;
  console.log(`\n=== COST SUMMARY (measured on the real pipeline) ===`);
  console.log(`  REPORT_QUERY (exact, shared per report code)`);
  console.log(`  casts, all 5 players:  ${castsAll.cost.toFixed(2)} pts (${castsAll.pages} page)`);
  console.log(`  casts, one player:     ${castsOne.cost.toFixed(2)} pts (${castsOne.pages} page)`);
  console.log(`  deaths, one player:    ${deathsOne.cost.toFixed(2)} pts (${deathsOne.pages} page)`);
  console.log(`  => approx per board row: ~${rowCost.toFixed(1)} pts (no playerDetails on the fast path)`);
  console.log(`  => cold 25-row board:    ~${(rowCost * 25 + 3).toFixed(0)} pts of 3600 (${(((rowCost * 25 + 3) / 3600) * 100).toFixed(1)}%)`);
  console.log(`  total spent this probe:  ${lastSpent!.toFixed(1)} / 3600`);
}

main().catch((err) => {
  console.error('\n[phase0] FAILED:', err instanceof Error ? err.message : err);
  if (err && typeof err === 'object' && 'response' in err) {
    console.error(JSON.stringify((err as { response: unknown }).response, null, 2).slice(0, 4000));
  }
  process.exit(1);
});
