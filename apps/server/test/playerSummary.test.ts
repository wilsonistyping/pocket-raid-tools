import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import raid from './fixtures/raid/damage-cache.json';
import keystones from './fixtures/wcl/report-query.json';

const request = vi.hoisted(() => vi.fn());
vi.mock('graphql-request', () => ({
  GraphQLClient: class { request = request; },
  ClientError: class extends Error {},
}));
vi.mock('../src/wcl/auth.js', () => ({ getAccessToken: async () => 'test-token', verifyAuth: vi.fn() }));

const db = await import('../src/cache/db.js');
const { app } = await import('../src/index.js');
const { cacheKey } = await import('../src/wcl/client.js');
const { PLAYER_DETAILS_QUERY, REPORT_QUERY } = await import('../src/wcl/queries.js');

// Same Midnight Falls capture as damage-cache.json, trimmed to one player's helm and stats.
const combatant = {
  type: 'combatantinfo', timestamp: 1018919, fight: 4, sourceID: 4, specID: 257,
  intellect: 2642, stamina: 25928,
  gear: [{ id: 250051, itemLevel: 289, icon: 'inv_helm_cloth_raidpriestmidnight_d_01.jpg', quality: 4 }],
};
const withLookups = {
  ...combatant,
  talentTree: [{ id: 10, nodeID: 1, rank: 1 }],
  gear: [{ ...combatant.gear[0]!, permanentEnchant: 42 }],
};
const node = (id: number) => ({ id, posX: 0, posY: 0, entries: [{ id: id * 10, name: `Talent ${id}` }] });
const talentData = [{ specId: combatant.specID, classNodes: [node(1)], specNodes: [node(2)] }];
const path = (id: number) => `/api/reports/${raid.code}/players/${id}/summary`;
const report = (data: unknown) => ({ reportData: { report: data } });
const events = (data: unknown[]) => report({ events: { data, nextPageTimestamp: null } });
const calls: string[] = [];
const fetchDataset = vi.fn();
type Snapshot = Omit<typeof combatant, 'gear'> & { gear?: { id: number }[] };
let snapshots: Snapshot[] = [combatant];

beforeEach(() => {
  db.clearCache();
  calls.length = 0;
  snapshots = [combatant];
  vi.stubGlobal('fetch', fetchDataset.mockReset());
  request.mockImplementation(async (query: string, v: { dataType?: string; fightIDs?: number[] }) => {
    const op = /query\s+(\w+)/.exec(query)![1]!;
    calls.push([v.dataType ?? op, v.fightIDs].filter(Boolean).join(' '));
    switch (op) {
      case 'Report':
        return report({ ...raid.report, code: raid.code });
      case 'Affixes':
        return { gameData: { affixes: [{ id: 9, name: 'Tyrannical' }] } };
      case 'PlayerDetails':
        return report({ playerDetails: { data: { playerDetails: raid.playerDetails } } });
      case 'Events':
        if (v.dataType === 'CombatantInfo') return events(snapshots.filter((e) => v.fightIDs?.includes(e.fight)));
        return events(v.dataType === 'Deaths' ? raid.deaths.filter((e) => v.fightIDs?.includes(e.fight)) : []);
      case 'EnemyCasts':
        return events(raid.casts.filter((e) => v.fightIDs?.includes(e.fight)));
      case 'DeathsTable':
      case 'DamageTakenTable':
        return report({ table: { data: { entries: [] } } });
      default:
        throw new Error(`Unexpected query ${op}`);
    }
  });
});
afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

it.each([
  { id: 4, query: '' },
  { id: 25, query: '?loadout=0' },
])('returns the same player fields without encounter analysis for player $id', async ({ id, query }) => {
  const abilities = vi.spyOn(db, 'loadAbilityMap');
  const projected = await app.request(path(id) + '?loadout=1');
  expect(projected.status).toBe(200);
  expect(calls).toEqual(['Report', 'PlayerDetails 4,5', 'CombatantInfo 4,5']);
  expect(abilities).not.toHaveBeenCalled();
  expect(fetchDataset).not.toHaveBeenCalled();

  const full = await app.request(path(id) + query);
  expect(full.status).toBe(200);
  const { totals, encounters, ...player } = await full.json();
  expect(totals.pullsAttended).toBe(1);
  expect(encounters).toHaveLength(1);
  expect(await projected.json()).toEqual(player);
  if (id === 4) {
    expect(player).toMatchObject({
      role: 'healer', spec: 'Holy', class: 'Priest',
      loadout: { pullNumber: 1, stats: { primary: 2642 }, gear: [{ id: 250051, itemLevel: 289 }] },
    });
  } else {
    expect(player).not.toHaveProperty('loadout');
  }
});

describe.each([
  { mode: 'full summary', query: '' },
  { mode: 'loadout only', query: '?loadout=1' },
])('$mode gear', ({ query }) => {
  const first = raid.report.fights[0]!;
  const middle = { ...raid.report.fights[1]!, encounterID: 3181, name: 'Crown of the Cosmos', friendlyPlayers: [4] };
  const last = {
    ...first, id: 6, startTime: middle.endTime + 1000, endTime: middle.endTime + 31_000, phaseTransitions: [],
  };
  const revisit = [first, middle, last];
  const satOut = [first, middle, { ...last, friendlyPlayers: [25] }];
  const gearAt = (pull: { id: number; startTime: number }, itemLevel: number) => ({
    ...combatant, fight: pull.id, timestamp: pull.startTime, gear: [{ ...combatant.gear[0]!, itemLevel }],
  });
  const b = gearAt(middle, 282);
  const a2 = gearAt(last, 283);
  const firstGear = { encounterID: first.encounterID, pullNumber: 1, avgItemLevel: 289 };
  const middleGear = { encounterID: middle.encounterID, pullNumber: 1, avgItemLevel: 282 };
  const lastGear = { encounterID: first.encounterID, pullNumber: 2, avgItemLevel: 283 };

  it('keeps the newest stats and talents when no attended pull has gear', async () => {
    const { code } = raid;
    db.setCache(cacheKey(REPORT_QUERY, { code }), JSON.stringify(report({ ...raid.report, code, fights: revisit })));
    snapshots = [
      { ...withLookups, gear: [] },
      { ...b, gear: [{ id: 0 }] },
      { ...withLookups, fight: last.id, timestamp: last.startTime, intellect: 2742, gear: undefined },
    ];
    fetchDataset.mockImplementation(async () => Response.json(talentData));

    const response = await app.request(path(4) + query);
    expect(response.status).toBe(200);
    const { loadout } = await response.json();
    expect(loadout).toMatchObject({
      encounterID: first.encounterID, pullNumber: 2, gear: [], stats: { primary: 2742 },
      talents: { classTree: { nodes: [{ rank: 1 }] } },
    });
  });

  it.each([
    { night: 'A → B → A', pulls: revisit, info: [a2, b, withLookups], expected: lastGear, reads: ['4,6'] },
    {
      night: 'partial update on the same pull', pulls: revisit,
      info: [b, a2, { ...a2, timestamp: a2.timestamp + 1, gear: [] }], expected: lastGear, reads: ['4,6'],
    },
    { night: 'A → B', pulls: [first, middle], info: [combatant, b], expected: middleGear, reads: ['5'] },
    { night: 'missing return event', pulls: revisit, info: [withLookups, b], expected: middleGear, reads: ['4,6', '5'] },
    {
      night: 'empty return gear', pulls: revisit, info: [combatant, b, { ...a2, gear: [] }],
      expected: middleGear, reads: ['4,6', '5'],
    },
    { night: 'sat out the return', pulls: satOut, info: [combatant, b, a2], expected: middleGear, reads: ['5'] },
    {
      night: 'only the first pull has my gear', pulls: revisit, info: [combatant, { ...a2, sourceID: 25 }],
      expected: firstGear, reads: ['4,6', '5'],
    },
  ])('uses the latest attended snapshot for $night', async ({ pulls, info, expected, reads }) => {
    const { code } = raid;
    db.setCache(cacheKey(REPORT_QUERY, { code }), JSON.stringify(report({ ...raid.report, code, fights: pulls })));
    snapshots = info;

    const response = await app.request(path(4) + query);
    expect(response.status).toBe(200);
    const { loadout } = await response.json();
    expect(loadout).toMatchObject({ ...expected, gear: [{ itemLevel: expected.avgItemLevel }] });
    expect(fetchDataset).not.toHaveBeenCalled();
    // Full summaries also read each raid encounter's combatant info for death analysis.
    const expectedReads = query ? reads : [pulls.length === 3 ? '4,6' : '4', '5'];
    expect(calls.filter((c) => c.startsWith('CombatantInfo')).sort())
      .toEqual(expectedReads.map((ids) => `CombatantInfo ${ids}`).sort());
  });
});

it('skips affixes for a loadout but fetches them before the full summary starts encounter reads', async () => {
  const { code } = raid;
  const run = keystones.fights.find((f) => f.id === 2)!;
  const fights = [run, ...raid.report.fights];
  db.setCache(cacheKey(REPORT_QUERY, { code }), JSON.stringify(report({ ...raid.report, code, fights })));

  const loadout = await (await app.request(path(4) + '?loadout=1')).json();
  expect(loadout).toMatchObject({ role: 'healer', spec: 'Holy', loadout: { pullNumber: 1 } });
  expect(calls).toEqual(['PlayerDetails 2,4,5', 'CombatantInfo 4,5']);

  calls.length = 0;
  const { totals, encounters, ...player } = await (await app.request(path(4))).json();
  expect(calls[0]).toBe('Affixes');
  expect(player).toEqual(loadout);
  expect(encounters).toHaveLength(2);
  expect(totals.pullsAttended).toBe(2);
});

it.each(['neither', 'talents.json', 'enchantments.json'])(
  'starts both loadout lookups together and keeps available data when %s fails',
  async (unavailable) => {
    // Clear the loaders' in-process copies as well as the test database between cases.
    vi.resetModules();
    const { app: coldApp } = await import('../src/index.js');
    snapshots = [withLookups];
    const datasets = new Map<string, unknown>([
      ['talents.json', talentData],
      ['enchantments.json', [{ id: 42, displayName: 'Test enchant' }]],
    ]);
    let release!: () => void;
    const held = new Promise<void>((resolve) => { release = resolve; });
    const started: string[] = [];
    fetchDataset.mockImplementation(async (url: string) => {
      const file = url.split('/').at(-1)!;
      started.push(file);
      await held;
      return file === unavailable ? Response.error() : Response.json(datasets.get(file));
    });

    const pending = coldApp.request(path(4) + '?loadout=1');
    await new Promise<void>((resolve) => setImmediate(resolve));
    const beforeRelease = started.slice();
    release();
    const response = await pending;
    expect(beforeRelease.sort()).toEqual(['enchantments.json', 'talents.json']);
    expect(fetchDataset).toHaveBeenCalledTimes(2);
    expect(response.status).toBe(200);
    const player = await response.json();
    expect(player).toMatchObject({
      role: 'healer', spec: 'Holy', loadout: { stats: { primary: 2642 }, gear: [{ id: 250051, enchantId: 42 }] },
    });
    expect(player.loadout.talents?.classTree.nodes[0].rank).toBe(unavailable === 'talents.json' ? undefined : 1);
    expect(player.loadout.gear[0].enchantName).toBe(unavailable === 'enchantments.json' ? undefined : 'Test enchant');
  },
);

it('keeps report spec and boss-only role separate and searches attended difficulties newest first', async () => {
  const { code } = raid;
  const [early, late] = raid.report.fights;
  const trash = { id: 1, encounterID: 0, name: 'Trash', startTime: 142695, endTime: 281813 };
  const fights = [trash, early, { ...late, difficulty: 4, friendlyPlayers: [4] }];
  db.setCache(cacheKey(REPORT_QUERY, { code }), JSON.stringify(report({ ...raid.report, code, revision: 1, fights })));
  // Only the unversioned boss role lookup may use its cached empty result.
  const empty = JSON.stringify(report({ playerDetails: { data: { playerDetails: {} } } }));
  for (const fightIDs of [[1, 4, 5], [4, 5]]) db.setCache(cacheKey(PLAYER_DETAILS_QUERY, { code, fightIDs }), empty);

  const response = await app.request(path(4) + '?loadout=1');
  expect(response.status).toBe(200);
  const player = await response.json();
  expect(player).toMatchObject({ spec: 'Holy', loadout: { pullNumber: 1, stats: { primary: 2642 } } });
  expect(player).not.toHaveProperty('role');
  expect(calls).toEqual(['PlayerDetails 1,4,5', 'CombatantInfo 5', 'CombatantInfo 4']);
});

it.each([-1, 999])('keeps the same response for a non-player or missing id %i', async (id) => {
  const projected = await app.request(path(id) + '?loadout=1');
  const full = await app.request(path(id));
  expect([projected.status, full.status]).toEqual([404, 404]);
  expect(await projected.json()).toEqual(await full.json());
  expect(calls).toEqual(['Report', 'PlayerDetails 4,5']);
});
