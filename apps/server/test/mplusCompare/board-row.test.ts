import { describe, it, expect, beforeEach, vi } from 'vitest';
import { readFileSync, mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

/**
 * The NEW contract a Compare board row must satisfy (docs/SPEC-MPLUS-COMPARE.md §5).
 *
 * A row is one player of one run. The old path fetched every run of the dungeon, all five players'
 * casts, all deaths, roles and enemy casts, so building the board on it would spend quota on data
 * the row never reads. The decisive assertion is "no playerDetails", NOT "only REPORT_QUERY":
 * getReportMeta also issues AFFIXES_QUERY via getAffixRefs, so the narrower claim would be false.
 */

process.env.CACHE_DB_PATH = join(mkdtempSync(join(tmpdir(), 'prt-row-')), 'test.sqlite');

vi.mock('../../src/wcl/client.js', () => ({
  wclRequest: vi.fn(),
  isCached: vi.fn(() => false),
}));

const { wclRequest } = await import('../../src/wcl/client.js');
const { buildCooldowns } = await import('../../src/services/cooldowns.js');
const { getReportMeta } = await import('../../src/services/report.js');
const { REPORT_QUERY, PLAYER_DETAILS_QUERY, AFFIXES_QUERY, EVENTS_QUERY, EVENTS_BY_ACTOR_QUERY, ENEMY_CASTS_QUERY } =
  await import('../../src/wcl/queries.js');

const fixtures = fileURLToPath(new URL('../fixtures/wcl/', import.meta.url));
const load = <T>(n: string): T => JSON.parse(readFileSync(`${fixtures}${n}.json`, 'utf8')) as T;

const report = load<{ fights: Array<{ id: number; startTime: number; endTime: number }> }>('report-query');
const castEvents = load<Array<{ sourceID: number; fight: number }>>('casts-fight-scoped');
const deathEvents = load<Array<{ targetID: number; fight: number }>>('deaths-fight-unscoped');

const CODE = 'FIXTURECODE00';
const DUNGEON = 10658;
const FIGHT = 4; // one of the report's two runs of this dungeon
const ACTOR = 1; // the actor the cast/death fixtures are scoped to

const mock = vi.mocked(wclRequest);

function familyOf(query: string): string {
  if (query === REPORT_QUERY) return 'REPORT_QUERY';
  if (query === PLAYER_DETAILS_QUERY) return 'PLAYER_DETAILS_QUERY';
  if (query === AFFIXES_QUERY) return 'AFFIXES_QUERY';
  if (query === EVENTS_QUERY) return 'EVENTS_QUERY';
  if (query === EVENTS_BY_ACTOR_QUERY) return 'EVENTS_BY_ACTOR_QUERY';
  if (query === ENEMY_CASTS_QUERY) return 'ENEMY_CASTS_QUERY';
  return 'UNKNOWN';
}
type Call = { family: string; variables: Record<string, unknown> };
const issued = (): Call[] =>
  mock.mock.calls.map(([q, v]) => ({ family: familyOf(q as string), variables: (v ?? {}) as Record<string, unknown> }));
const of = (f: string) => issued().filter((c) => c.family === f);

/** Build one board row exactly as the Compare service will. */
async function buildRow() {
  const meta = await getReportMeta(CODE, { hydratePlayerScope: false });
  const encounter = meta.encounters.find((e) => e.encounterID === DUNGEON)!;
  return buildCooldowns(CODE, meta, encounter, {
    fightIDs: [FIGHT],
    sourceActorId: ACTOR,
    includeEnemies: false,
    includeDeaths: true,
    includeRoles: false,
  });
}

beforeEach(() => {
  mock.mockReset();
  mock.mockImplementation(async (query: string, variables: Record<string, unknown>) => {
    switch (familyOf(query)) {
      case 'REPORT_QUERY':
        return { reportData: { report } };
      case 'AFFIXES_QUERY':
        return { gameData: { affixes: [{ id: 9, name: 'Tyrannical', icon: 'a.jpg' }] } };
      case 'EVENTS_QUERY':
      case 'EVENTS_BY_ACTOR_QUERY':
        return {
          reportData: {
            report: {
              events: {
                data: (variables.dataType === 'Deaths' ? deathEvents : castEvents).filter(
                  // The stub honours sourceID the way WCL does, so an unscoped fetch cannot pass by
                  // accident: for Deaths the argument selects the DYING actor (targetID).
                  (e: Record<string, number>) =>
                    variables.sourceID == null ||
                    (variables.dataType === 'Deaths' ? e.targetID : e.sourceID) === variables.sourceID,
                ),
                nextPageTimestamp: null,
              },
            },
          },
        };
      case 'PLAYER_DETAILS_QUERY':
        return { reportData: { report: { playerDetails: { data: { playerDetails: { tanks: [], healers: [], dps: [] } } } } } };
      case 'ENEMY_CASTS_QUERY':
        return { reportData: { report: { events: { data: [], nextPageTimestamp: null } } } };
      default:
        throw new Error(`unstubbed query family: ${query.slice(0, 60)}`);
    }
  });
});

describe('a Compare board row', () => {
  it('issues NO playerDetails at all', async () => {
    // The contract. getReportMeta hydrates player scope over EVERY fight by default (~2 pts per
    // cold report) for spec data the board never reads: the ranking already supplies class+spec.
    await buildRow();
    expect(of('PLAYER_DETAILS_QUERY')).toHaveLength(0);
  });

  it('issues only report metadata, affixes, and two actor-scoped event fetches', async () => {
    await buildRow();
    const families = issued().map((c) => c.family).sort();
    expect(families).toEqual([
      'AFFIXES_QUERY',
      'EVENTS_BY_ACTOR_QUERY',
      'EVENTS_BY_ACTOR_QUERY',
      'REPORT_QUERY',
    ]);
    // AFFIXES_QUERY is why the contract is "no playerDetails" and not "only REPORT_QUERY".
    expect(of('AFFIXES_QUERY')).toHaveLength(1);
    expect(of('ENEMY_CASTS_QUERY')).toHaveLength(0); // no enemy row on the board
  });

  it('uses the separate actor-scoped cache family, never the shared unscoped one', async () => {
    // Adding $sourceID to EVENTS_QUERY would have changed its text and orphaned every cached cast
    // and death response for every report.
    await buildRow();
    expect(of('EVENTS_QUERY')).toHaveLength(0);
    expect(of('EVENTS_BY_ACTOR_QUERY')).toHaveLength(2);
  });

  it('scopes casts and deaths to ONE fight and ONE actor', async () => {
    await buildRow();
    const [casts, deaths] = [
      of('EVENTS_BY_ACTOR_QUERY').find((c) => c.variables.dataType === 'Casts')!,
      of('EVENTS_BY_ACTOR_QUERY').find((c) => c.variables.dataType === 'Deaths')!,
    ];
    for (const call of [casts, deaths]) {
      expect(call.variables.fightIDs).toEqual([FIGHT]); // one run, not all of them
      expect(call.variables.sourceID).toBe(ACTOR);
      expect(call.variables.code).toBe(CODE);
    }
    // The window narrows to the single fight rather than spanning every run of the dungeon.
    const fight = report.fights.find((f) => f.id === FIGHT)!;
    expect(casts.variables.start).toBe(fight.startTime);
    expect(casts.variables.end).toBe(fight.endTime);
    expect(String(casts.variables.filter)).toMatch(/^ability\.id in \(/);
    expect(deaths.variables.filter).toBeNull();
  });

  it('returns ONLY the selected player, never the rest of the group', async () => {
    // The contract is "one player per row". Scoping the fetch is NOT enough to scope the result:
    // buildEncounterCooldownTimeline builds a row per friendlyPlayer (normalize.ts:365), so without
    // an output filter this returns five rows, one populated and four empty. Asserting only that
    // the selected player is *present* passes straight through that bug, so assert cardinality.
    const out = await buildRow();
    expect(out.pulls[0].players).toHaveLength(1);
    expect(out.pulls[0].players[0].actorId).toBe(ACTOR);
    // The fixture's fight really does have a five-player roster, so the assertion above is not
    // vacuous: it is filtering four rows away.
    expect(report.fights.find((f) => f.id === FIGHT)!.friendlyPlayers).toHaveLength(5);
  });

  it('returns exactly the one run, with that player\'s casts and deaths', async () => {
    const out = await buildRow();
    expect(out.pulls).toHaveLength(1);
    expect(out.pulls[0].pullId).toBe(FIGHT);

    const mine = out.pulls[0].players.find((p) => p.actorId === ACTOR)!;
    expect(mine.uses.length).toBe(castEvents.filter((e) => e.fight === FIGHT && e.sourceID === ACTOR).length);
    expect(mine.uses.length).toBeGreaterThan(0);
    expect(mine.deaths?.length).toBe(deathEvents.filter((e) => e.fight === FIGHT && e.targetID === ACTOR).length);
    // Roles were not requested, so none are resolved: the board is single-spec and does not need them.
    expect(mine.role).toBeUndefined();
  });

  it('rejects fights that do not belong to the encounter, rather than silently building a subset', async () => {
    // [4, 999] previously built fight 4 while still sending BOTH ids upstream, so the response was
    // cached under a key that misdescribed it and the caller got fewer fights than it asked for.
    const meta = await getReportMeta(CODE, { hydratePlayerScope: false });
    const encounter = meta.encounters.find((e) => e.encounterID === DUNGEON)!;
    await expect(
      buildCooldowns(CODE, meta, encounter, { fightIDs: [FIGHT, 999], sourceActorId: ACTOR }),
    ).rejects.toThrow(/999/);
    await expect(
      buildCooldowns(CODE, meta, encounter, { fightIDs: [], sourceActorId: ACTOR }),
    ).rejects.toThrow();
  });

  it('keeps the run\'s keystone identity and segments, which the board renders as bands', async () => {
    const out = await buildRow();
    const pull = out.pulls[0];
    expect(pull.keystone?.level).toBe(23);
    expect(pull.keystone?.result).toBe('depleted');
    expect(pull.segments!.length).toBeGreaterThan(0);
    expect(pull.bossUses).toHaveLength(0); // includeEnemies: false
  });
});
