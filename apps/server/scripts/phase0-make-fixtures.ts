/**
 * Builds the committed, sanitized test fixtures in `apps/server/test/fixtures/wcl/` from the
 * raw Phase 0 / 0b captures in ignored `data/phase0/`.
 *
 * Why sanitize: raw captures are ~100KB+ of real player identities, gear and report codes. Tests
 * need representative SHAPES, not real people. Identities and report codes are replaced
 * deterministically; every structural oddity a parser or rule must survive is preserved on purpose
 * (see the generated README).
 *
 * Two hard rules learned from review:
 *  1. NEVER copy probe-injected fields into a fixture. The probe adds a positional `rank` to its
 *     analysis objects; live named ranking rows have NO `rank`. Copying it would defeat the very
 *     test that rank must be COMPUTED, not trusted. `stripInjected()` below removes it.
 *  2. Sanitization must not destroy the thing under test (e.g. stripping server/region from
 *     playerDetails would break the actor-ambiguity fallback it exists to exercise).
 *
 * Run: pnpm --filter @raid/server exec tsx scripts/phase0-make-fixtures.ts
 */
import { readFileSync, writeFileSync, mkdirSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

const RAW = fileURLToPath(new URL('../../../data/phase0/', import.meta.url));
const OUT = fileURLToPath(new URL('../test/fixtures/wcl/', import.meta.url));

const read = (n: string) => JSON.parse(readFileSync(`${RAW}${n}.json`, 'utf8'));
const write = (n: string, d: unknown) => writeFileSync(`${OUT}${n}.json`, JSON.stringify(d, null, 2));

/** Deterministic pseudonyms. One is deliberately Unicode: live names include 보오롱 / Mikæl. */
const NAMES = ['Aeliniel', 'Bramblewick', 'Cindershard', '보오롱', 'Drifthollow', 'Emberlyn', 'Fernwhistle', 'Grimsayer'];
const SERVERS = ['Ravenhold', 'Stormmere', 'Ashvale'];
const nameMap = new Map<string, string>();
const codeMap = new Map<string, string>();

function fakeName(real: string): string {
  if (!nameMap.has(real)) {
    const i = nameMap.size;
    nameMap.set(real, i < NAMES.length ? NAMES[i] : `${NAMES[i % NAMES.length]}${i}`);
  }
  return nameMap.get(real)!;
}
function fakeCode(real: string): string {
  if (!codeMap.has(real)) {
    // Preserve the `a:` anonymised-code shape; the parser must treat it as unfetchable.
    const anon = real.startsWith('a:');
    codeMap.set(real, `${anon ? 'a:' : ''}FIXTURECODE${String(codeMap.size).padStart(2, '0')}`);
  }
  return codeMap.get(real)!;
}

/**
 * Remove fields the PROBE injected that WCL never returns. `rank` is positional bookkeeping added
 * by phase0-mplus-compare.ts for its own analysis; live named rows have no `rank`.
 */
function stripInjected<T extends Record<string, unknown>>(row: T, isHidden: boolean): T {
  const out = { ...row };
  // Hidden rows DO carry a real `rank` from WCL; named rows do not. Only strip the injected one.
  if (!isHidden) delete (out as Record<string, unknown>).rank;
  return out;
}

interface Row {
  name: string;
  server?: { id: number; name: string; region: string } | null;
  guild?: unknown;
  report: { code: string; fightID: number; startTime: number };
  hidden?: boolean;
  rank?: number;
  [k: string]: unknown;
}

function sanitizeRow(r: Row): Row {
  const out = stripInjected({ ...r }, r.hidden === true);
  out.name = r.hidden ? 'Anonymous' : fakeName(r.name);
  out.report = { ...r.report, code: fakeCode(r.report.code) };
  if (r.server) out.server = { ...r.server, name: SERVERS[(r.server.id ?? 0) % SERVERS.length] };
  if (r.guild) out.guild = { id: 1, name: 'Fixture Guild', faction: (r.guild as { faction?: number }).faction ?? 0 };
  return out;
}

// ---------------------------------------------------------------------------------------------

function rankings(): number {
  const p1 = read('rankings-p1-raw') as { rankings: Row[] };
  const dedupe = read('dedupe-sample') as { dupChars: Array<{ char: string; entries: Row[] }> };
  const picked: Row[] = [];
  const push = (r: Row | undefined) => {
    if (r && !picked.some((p) => p.report.code === r.report.code && p.report.fightID === r.report.fightID)) picked.push(r);
  };

  push(p1.rankings[0]); // rank-1: report.fightID resolves to a whole keystone fight
  push(p1.rankings[1]); // the bracket-ordering proof: +24@268k ABOVE +23@272k
  const repeat = dedupe.dupChars.find((d) => d.entries.length >= 3 && !d.entries[0].hidden);
  for (const e of repeat?.entries ?? []) push(e); // one character, 3 brackets = separate attempts
  const hiddenGroup = dedupe.dupChars.find((d) => d.entries.some((e) => e.hidden));
  for (const e of (hiddenGroup?.entries ?? []).filter((e) => e.hidden).slice(0, 2)) push(e);
  push(p1.rankings.find((r) => r.guild == null && !r.hidden)); // nullable optional
  for (const r of p1.rankings.slice(2)) {
    if (picked.length >= 12) break;
    push(r);
  }

  const rows = picked.map(sanitizeRow);
  write('rankings-havoc-pitofsaron', {
    page: 1,
    hasMorePages: true,
    // count === rankings.length so the "count is the PAGE LENGTH, never a leaderboard total"
    // invariant stays true in the subset. Live capture had count: 100 == its page length.
    count: rows.length,
    rankings: rows,
  });
  const named = rows.filter((r) => !r.hidden);
  console.log(
    `  rankings-havoc-pitofsaron.json    ${rows.length} rows | hidden ${rows.length - named.length} | ` +
      `no-guild ${rows.filter((r) => r.guild == null).length} | unicode ${rows.filter((r) => /[^\x20-\x7E]/.test(r.name)).length} | ` +
      `named-with-rank ${named.filter((r) => r.rank !== undefined).length} (MUST be 0)`,
  );
  return named.filter((r) => r.rank !== undefined).length;
}

function reportQuery(): void {
  const rep = read('report-raw') as {
    code: string; title: string; startTime: number; endTime: number;
    zone: unknown; guild: unknown;
    masterData: { actors: Array<Record<string, unknown>>; abilities: Array<Record<string, unknown>> };
    fights: Array<Record<string, unknown>>;
  };
  const ctx = read('fixture-context') as { fight: number; victimActorId: number };

  const theFight = rep.fights.find((f) => f.id === ctx.fight)!;
  const friendly = new Set((theFight.friendlyPlayers as number[]) ?? []);
  // Keep: the chosen keystone fight (has dungeonPulls) + one other keystone run (proves a report
  // holds many runs, which is why encounter-scoped fetching is wrong for a board row).
  const otherKeystone = rep.fights.find((f) => f.difficulty === 10 && f.id !== ctx.fight)!;
  const actors = rep.masterData.actors
    .filter((a) => friendly.has(a.id as number) || a.type !== 'Player')
    .slice(0, 12)
    .map((a) => (a.type === 'Player' ? { ...a, name: fakeName(String(a.name)) } : a));

  write('report-query', {
    code: fakeCode(rep.code),
    title: 'Fixture Keystone Session',
    startTime: rep.startTime,
    endTime: rep.endTime,
    zone: rep.zone,
    guild: null,
    masterData: { actors, abilities: rep.masterData.abilities.slice(0, 10) },
    fights: [theFight, otherKeystone],
  });
  console.log(
    `  report-query.json                 ${actors.length} actors (${[...friendly].length} friendlyPlayers) | ` +
      `2 fights | dungeonPulls ${(theFight.dungeonPulls as unknown[])?.length ?? 0}`,
  );

  // SYNTHETIC variant: live data had NO cross-realm name collision (all 234 characters unique), so
  // the ambiguity fallback has no natural capture. Duplicate one player's name onto a second actor.
  // Marked synthetic so it is never mistaken for a real capture.
  const players = actors.filter((a) => a.type === 'Player');
  const twin = { ...players[0], id: 9001 };
  write('report-query-ambiguous-actor', {
    _synthetic: 'HAND-BUILT, NOT A CAPTURE. Live data had no cross-realm name collision (234/234 ' +
      'unique), so the ambiguity fallback has no natural capture. Two actors share a name+class so ' +
      'name-only matching returns 2 and must fall back to fight-scoped playerDetails for ' +
      'server/region. masterData.actors carries NO server field, which is precisely why the ' +
      'fallback exists.',
    code: fakeCode(rep.code),
    masterData: { actors: [...actors, twin], abilities: [] },
    fights: [{ ...theFight, friendlyPlayers: [...friendly, 9001] }],
  });
  console.log(`  report-query-ambiguous-actor.json SYNTHETIC: 2 actors named "${twin.name}"`);
}

function events(): void {
  const raw = read('fixture-context') as Record<string, unknown>;
  // Sanitised: the raw context carries the real report code and victim name.
  const ctx = {
    _note: 'Provenance for the event fixtures below. Ids are report-local and numeric.',
    code: fakeCode(String(raw.code)),
    fight: raw.fight,
    victimActorId: raw.victimActorId,
    victimName: fakeName(String(raw.victimName)),
    deathsInFight: raw.deathsInFight,
    victimDeaths: raw.victimDeaths,
    sourceIdScopingEffective: raw.sourceIdScopingEffective,
    targetIdScopingIgnored: raw.targetIdScopingIgnored,
  };
  // Death/cast events carry only numeric ids -> no identities to sanitize.
  const unscoped = read('deaths-fight-unscoped') as unknown[];
  const scoped = read('deaths-fight-scoped') as unknown[];
  write('deaths-fight-unscoped', unscoped);
  write('deaths-fight-scoped', scoped);
  write('casts-fight-scoped', (read('casts-fight-scoped') as unknown[]).slice(0, 25));

  const ci = (read('combatantinfo-fight') as Array<Record<string, unknown>>).map((r) => ({
    sourceID: r.sourceID,
    fight: r.fight,
    specID: r.specID,
    // Trim the tree; the shape (trait-entry ids, NOT spell ids) is the point.
    talentTree: ((r.talentTree as unknown[]) ?? []).slice(0, 6),
  }));
  write('combatantinfo-fight', ci);
  write('_context', ctx);
  console.log(
    `  deaths-fight-unscoped.json        ${unscoped.length} rows (whole fight)\n` +
      `  deaths-fight-scoped.json          ${scoped.length} rows (sourceID-scoped, the victim only)\n` +
      `  casts-fight-scoped.json           25 rows\n` +
      `  combatantinfo-fight.json          ${ci.length} players, specID + talentTree`,
  );
}

function playerDetails(): void {
  const pd = read('playerDetails-combatant') as { data: { playerDetails: Record<string, unknown[]> } };
  const trimmed: Record<string, unknown[]> = {};
  for (const [bucket, players] of Object.entries(pd.data.playerDetails)) {
    // Keep ALL players. An earlier slice(0,1) per bucket dropped the Havoc DH (the ranked spec
    // under test), leaving a fixture that could not exercise "find the selected spec in this fight".
    trimmed[bucket] = (players as Array<Record<string, unknown>>).map((p) => {
      const ci = (p.combatantInfo ?? {}) as Record<string, unknown>;
      return {
        name: fakeName(String(p.name)),
        id: p.id,
        type: p.type,
        // KEPT (review 4): stripping these broke the actor-ambiguity fallback this fixture supports.
        server: p.server ? SERVERS[String(p.server).length % SERVERS.length] : undefined,
        region: p.region,
        icon: p.icon,
        specs: p.specs,
        combatantInfo: {
          talents: ci.talents ?? [], // the bug: EMPTY
          talentTree: ((ci.talentTree as unknown[]) ?? []).slice(0, 5), // the data actually lives here
          specIDs: ci.specIDs,
          // gear/stats/artifact dropped: real item data, irrelevant to any test.
        },
      };
    });
  }
  write('playerDetails-combatantInfo', { data: { playerDetails: trimmed } });
  const all = Object.values(trimmed).flat() as Array<Record<string, unknown>>;
  console.log(
    `  playerDetails-combatantInfo.json  ${all.length} players | with server ${all.filter((p) => p.server).length} | ` +
      `with region ${all.filter((p) => p.region).length}`,
  );
}

function seasonAndClasses(): void {
  const zones = read('zones') as Array<{ frozen: boolean; difficulties?: Array<{ id: number }> }>;
  const keystone = zones.filter((z) => (z.difficulties ?? []).some((d) => d.id === 10));
  const unfrozen = keystone.filter((z) => !z.frozen);
  const frozen = keystone.filter((z) => z.frozen).slice(0, 3);
  // Include NON-keystone zones too: the selection rule must reject them, and a fixture of only
  // keystone zones cannot test that.
  const nonKeystone = zones.filter((z) => !(z.difficulties ?? []).some((d) => d.id === 10)).slice(0, 2);
  write('season-zones', { zones: [...unfrozen, ...frozen, ...nonKeystone] });
  write('classes', { classes: read('classes') });
  console.log(
    `  season-zones.json                 ${unfrozen.length} unfrozen keystone + ${frozen.length} frozen keystone + ${nonKeystone.length} non-keystone\n` +
      `  classes.json                      13 classes`,
  );
}

function main(): void {
  mkdirSync(OUT, { recursive: true });
  console.log('writing fixtures -> apps/server/test/fixtures/wcl/');
  const contaminated = rankings();
  reportQuery();
  events();
  playerDetails();
  seasonAndClasses();
  if (contaminated > 0) {
    console.error(`\nFAIL: ${contaminated} named ranking row(s) still carry an injected \`rank\`.`);
    process.exit(1);
  }
  console.log('\nok: no named ranking row carries an injected `rank`.');
}

main();
