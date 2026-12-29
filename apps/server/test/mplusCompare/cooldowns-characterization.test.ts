import { describe, it, expect, beforeEach, vi } from 'vitest';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

/**
 * CHARACTERIZATION of the CURRENT cooldown/metadata path, written BEFORE the step-3 refactor
 * (docs/SPEC-MPLUS-COMPARE.md §5, §7).
 *
 * These tests do not say what the code *should* do. They pin what it *does* today so the metadata
 * split and the scoped builder cannot silently change the built raid and single-run keystone views.
 * They must pass identically before and after.
 *
 * Two things are pinned deliberately, and both are cache-key contracts rather than opinions:
 *  - The exact (query, variables) sent upstream. Variables ARE the cache key, so a change that
 *    merely reorders them silently orphans every cached response and re-spends the quota.
 *  - The full output projection. Asserting a pull count alone would let roles, uses, deaths,
 *    keystone data or segments break while the test stayed green.
 *
 * A future intentional optimisation (e.g. collapsing the two playerDetails calls) should update
 * these deliberately; that is the point of pinning them.
 */

vi.mock('../../src/wcl/client.js', () => ({
  wclRequest: vi.fn(),
}));

// Enemy portraits come from GitHub and are outside the WCL contract under test.
vi.mock('../../src/services/mdt.js', async (original) => ({
  ...(await original<typeof import('../../src/services/mdt.js')>()),
  getDungeonDisplayIds: async () => undefined,
}));

const { wclRequest } = await import('../../src/wcl/client.js');
const { getEncounterCooldowns } = await import('../../src/services/cooldowns.js');
const { REPORT_QUERY, PLAYER_DETAILS_QUERY, AFFIXES_QUERY, EVENTS_QUERY, ENEMY_CASTS_QUERY } =
  await import('../../src/wcl/queries.js');

const fixtures = fileURLToPath(new URL('../fixtures/wcl/', import.meta.url));
const load = <T>(n: string): T => JSON.parse(readFileSync(`${fixtures}${n}.json`, 'utf8')) as T;

const report = load<{ fights: Array<{ id: number; startTime: number; endTime: number }> }>('report-query');
const castEvents = load<Array<{ sourceID: number; fight: number }>>('casts-fight-scoped');
const deathEvents = load<Array<{ targetID: number; fight: number }>>('deaths-fight-unscoped');

const CODE = 'FIXTURECODE00';
const DUNGEON = 10658; // Pit of Saron; the fixture holds TWO runs of it (fights 4 and 2)

// The report lists fights [4, 2]; chronologically they are [2, 4]. Both orders appear upstream.
const REPORT_ORDER = [4, 2];
const CHRONO_ORDER = [2, 4];
const WINDOW = { start: 128542, end: 1940282 }; // min(startTime) .. max(endTime) across both runs

/**
 * playerDetails matching THIS report's roster (actors 1-5 of fights 2/4).
 *
 * The captured playerDetails fixture cannot be used here: it is a real capture from fight 14 of the
 * source report, whose tank is actor 91, while fights 2/4 have the Monk at actor 3. Feeding it in
 * would leave actor 3 role-less and let includeRoles break unnoticed. The capture is genuine
 * evidence for the hero-spec bug (see fixtures.test.ts); it is simply the wrong roster for this
 * encounter, and editing it to fit would be fabricating a capture.
 */
const rosterPlayerDetails = {
  data: {
    playerDetails: {
      tanks: [{ id: 3, name: 'Cindershard10', icon: 'Monk-Brewmaster', specs: [{ spec: 'Brewmaster', count: 1 }] }],
      healers: [{ id: 1, name: 'Aeliniel8', icon: 'Shaman-Restoration', specs: [{ spec: 'Restoration', count: 1 }] }],
      dps: [
        { id: 5, name: '보오롱11', icon: 'Rogue-Subtlety', specs: [{ spec: 'Subtlety', count: 1 }] },
        { id: 2, name: 'Bramblewick9', icon: 'Warrior-Arms', specs: [{ spec: 'Arms', count: 1 }] },
        { id: 4, name: 'Aeliniel', icon: 'DemonHunter-Havoc', specs: [{ spec: 'Havoc', count: 1 }] },
      ],
    },
  },
};

const mock = vi.mocked(wclRequest);

function familyOf(query: string): string {
  if (query === REPORT_QUERY) return 'REPORT_QUERY';
  if (query === PLAYER_DETAILS_QUERY) return 'PLAYER_DETAILS_QUERY';
  if (query === AFFIXES_QUERY) return 'AFFIXES_QUERY';
  if (query === EVENTS_QUERY) return 'EVENTS_QUERY';
  if (query === ENEMY_CASTS_QUERY) return 'ENEMY_CASTS_QUERY';
  return 'UNKNOWN';
}
type Call = { family: string; variables: Record<string, unknown> };
const issued = (): Call[] =>
  mock.mock.calls.map(([q, v]) => ({ family: familyOf(q as string), variables: (v ?? {}) as Record<string, unknown> }));
const of = (family: string) => issued().filter((c) => c.family === family);

beforeEach(() => {
  mock.mockReset();
  mock.mockImplementation(async (query: string, variables: Record<string, unknown>) => {
    switch (familyOf(query)) {
      case 'REPORT_QUERY':
        return { reportData: { report } };
      case 'PLAYER_DETAILS_QUERY':
        return { reportData: { report: { playerDetails: rosterPlayerDetails } } };
      case 'AFFIXES_QUERY':
        return {
          gameData: {
            affixes: [
              { id: 9, name: 'Tyrannical', icon: 'a.jpg' },
              { id: 10, name: 'Fortified', icon: 'b.jpg' },
              { id: 147, name: "Xal'atath's Guile", icon: 'c.jpg' },
            ],
          },
        };
      case 'EVENTS_QUERY':
        return {
          reportData: {
            report: {
              events: { data: variables.dataType === 'Deaths' ? deathEvents : castEvents, nextPageTimestamp: null },
            },
          },
        };
      case 'ENEMY_CASTS_QUERY':
        return { reportData: { report: { events: { data: [], nextPageTimestamp: null } } } };
      default:
        throw new Error(`unstubbed query family: ${query.slice(0, 60)}`);
    }
  });
});

describe('getEncounterCooldowns: upstream query contract', () => {
  it('issues exactly the expected query families, with playerDetails TWICE', async () => {
    await getEncounterCooldowns(CODE, DUNGEON);
    const families = issued().map((c) => c.family);
    expect(families).not.toContain('UNKNOWN');
    expect(of('REPORT_QUERY')).toHaveLength(1);
    expect(of('AFFIXES_QUERY')).toHaveLength(1);
    expect(of('ENEMY_CASTS_QUERY')).toHaveLength(1); // dungeon path
    expect(of('EVENTS_QUERY')).toHaveLength(2); // Casts + Deaths
    // Two playerDetails calls: getReportMeta's scope hydration and getRoleMap.
    expect(of('PLAYER_DETAILS_QUERY')).toHaveLength(2);
  });

  it('sends the two playerDetails calls with DIFFERENT fight orders, so they are two cache keys', async () => {
    await getEncounterCooldowns(CODE, DUNGEON);
    const pd = of('PLAYER_DETAILS_QUERY');
    // Hydration (report.ts:186): every fight in the report, in REPORT order.
    expect(pd[0].variables).toEqual({ code: CODE, fightIDs: REPORT_ORDER });
    // getRoleMap (cooldowns.ts:295): the encounter's fights, in CHRONOLOGICAL order.
    expect(pd[1].variables).toEqual({ code: CODE, fightIDs: CHRONO_ORDER });
    // Same data, two keys, purely because the order differs. Pinned as-is: preserving cache keys is
    // an explicit step-3 contract. Collapsing them is a separate, deliberate optimisation.
    expect(pd[0].variables).not.toEqual(pd[1].variables);
  });

  it('pins the FULL cast cache key: every run, ability-id filtered, never actor-scoped', async () => {
    await getEncounterCooldowns(CODE, DUNGEON);
    const casts = of('EVENTS_QUERY').find((c) => c.variables.dataType === 'Casts')!;
    expect(casts.variables.code).toBe(CODE);
    expect(casts.variables.fightIDs).toEqual(CHRONO_ORDER); // BOTH runs, not one fight
    expect(casts.variables.start).toBe(WINDOW.start);
    expect(casts.variables.end).toBe(WINDOW.end);
    expect(casts.variables.dataType).toBe('Casts');
    expect(String(casts.variables.filter)).toMatch(/^ability\.id in \(\d+/);
    expect(casts.variables).not.toHaveProperty('sourceID'); // all five players, never one
    expect(Object.keys(casts.variables).sort()).toEqual(['code', 'dataType', 'end', 'fightIDs', 'filter', 'start']);
  });

  it('pins the FULL death cache key: every run, unfiltered, never actor-scoped', async () => {
    await getEncounterCooldowns(CODE, DUNGEON);
    const deaths = of('EVENTS_QUERY').find((c) => c.variables.dataType === 'Deaths')!;
    expect(deaths.variables).toEqual({
      code: CODE,
      fightIDs: CHRONO_ORDER,
      start: WINDOW.start,
      end: WINDOW.end,
      dataType: 'Deaths',
      filter: null, // deaths are fetched unfiltered and attributed locally by targetID
    });
    expect(deaths.variables).not.toHaveProperty('sourceID');
  });

  it('pins the FULL enemy-cast cache key: source-scoped by NPC gameID', async () => {
    await getEncounterCooldowns(CODE, DUNGEON);
    const enemy = of('ENEMY_CASTS_QUERY')[0];
    expect(enemy.variables.code).toBe(CODE);
    expect(enemy.variables.fightIDs).toEqual(CHRONO_ORDER);
    expect(enemy.variables.start).toBe(WINDOW.start);
    expect(enemy.variables.end).toBe(WINDOW.end);
    expect(String(enemy.variables.filter)).toMatch(/^source\.id in \(/); // dungeon: by NPC, not ability
    expect(Object.keys(enemy.variables).sort()).toEqual(['code', 'end', 'fightIDs', 'filter', 'start']);
  });
});

describe('getEncounterCooldowns: output contract', () => {
  it('returns both runs, each with the full five-player roster and resolved roles', async () => {
    const out = await getEncounterCooldowns(CODE, DUNGEON);
    expect(out.pulls).toHaveLength(2);
    expect(out.pulls.map((p) => p.pullId)).toEqual(CHRONO_ORDER);

    for (const pull of out.pulls) {
      expect(pull.players).toHaveLength(5); // exactly five, not "more than one"
      // Roles must resolve for EVERY player, including the tank. Feeding a roster-mismatched
      // playerDetails here would leave actor 3 role-less and this assertion would catch it.
      const projection = pull.players
        .map((p) => ({ actorId: p.actorId, role: p.role, spec: p.spec }))
        .sort((a, b) => a.actorId - b.actorId);
      expect(projection).toEqual([
        { actorId: 1, role: 'healer', spec: 'Restoration' },
        { actorId: 2, role: 'dps', spec: 'Arms' },
        { actorId: 3, role: 'tank', spec: 'Brewmaster' },
        { actorId: 4, role: 'dps', spec: 'Havoc' },
        { actorId: 5, role: 'dps', spec: 'Subtlety' },
      ]);
    }
  });

  it.each(['legacy', 'versioned'])('pins keystone metadata and segments for both runs in a %s report', async (kind) => {
    if (kind === 'versioned') {
      mock.mockResolvedValueOnce({ reportData: { report: { ...report, revision: 1, segments: 1 } } });
    }
    const out = await getEncounterCooldowns(CODE, DUNGEON, { includeReport: true });
    const projection = out.pulls.map((p) => ({
      pullId: p.pullId,
      level: p.keystone?.level,
      result: p.keystone?.result,
      affixes: p.keystone?.affixes.map((a) => a.name),
      segments: p.segments?.length,
      bossSegments: p.segments?.filter((s) => s.boss).length,
    }));
    const affixes = ['Tyrannical', 'Fortified', "Xal'atath's Guile"];
    expect(out.report?.affixes?.map((a) => a.name)).toEqual(affixes);
    expect(projection).toEqual([
      // Run 2 is a short abandoned run: 2 trash segments, no boss reached.
      { pullId: 2, level: 23, result: 'depleted', affixes, segments: 2, bossSegments: 0 },
      // Run 4 got 2 bosses down across 12 segments before depleting.
      { pullId: 4, level: 23, result: 'depleted', affixes, segments: 12, bossSegments: 2 },
    ]);
  });

  it('attributes casts and deaths to the right player and the right run', async () => {
    const out = await getEncounterCooldowns(CODE, DUNGEON);
    const byPull = new Map(out.pulls.map((p) => [p.pullId, p]));

    // The cast fixture is sourceID-scoped to actor 1 and lives entirely in fight 4.
    const castsInFight4 = castEvents.filter((e) => e.fight === 4).length;
    expect(castsInFight4).toBeGreaterThan(0);
    const p4 = byPull.get(4)!;
    expect(p4.players.find((p) => p.actorId === 1)!.uses.length).toBe(castsInFight4);
    for (const p of p4.players.filter((p) => p.actorId !== 1)) expect(p.uses).toHaveLength(0);
    for (const p of byPull.get(2)!.players) expect(p.uses).toHaveLength(0); // no fixture casts in run 2

    // Deaths are attributed by targetID, per run.
    for (const [pullId, pull] of byPull) {
      for (const player of pull.players) {
        const expected = deathEvents.filter((d) => d.fight === pullId && d.targetID === player.actorId).length;
        expect(player.deaths?.length ?? 0).toBe(expected);
      }
    }
  });
});
