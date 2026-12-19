import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { beforeEach, describe, expect, it, vi } from 'vitest';

// Exercise Hono, the WCL request guard and SQLite. Only the network is stubbed.
process.env.CACHE_DB_PATH = join(mkdtempSync(join(tmpdir(), 'prt-raid-')), 'test.sqlite');
process.env.PRT_ACCESS_KEY = '';
const { request } = vi.hoisted(() => ({ request: vi.fn() }));
vi.mock('graphql-request', async (original) => ({
  ...await original<typeof import('graphql-request')>(),
  GraphQLClient: class { request = request; },
}));
vi.mock('../src/wcl/auth.js', () => ({ getAccessToken: async () => 'stub', verifyAuth: vi.fn() }));

const { app } = await import('../src/index.js');
const { clearCache } = await import('../src/cache/db.js');
const { REPORT_QUERY, EVENTS_QUERY, ENEMY_CASTS_QUERY, PLAYER_DETAILS_QUERY } =
  await import('../src/wcl/queries.js');
const code = 'RAIDFIXTURE00';
const path = '/api/reports/' + code;
const encounter = path + '/encounters/3492/cooldowns?difficulty=5';
let ip = 0;
const get = (url: string) => app.request(url, { headers: { 'x-forwarded-for': '10.1.1.' + ++ip } });
async function json(url: string) {
  const res = await get(url);
  const body = await res.json();
  expect(res.status, JSON.stringify(body.error)).toBe(200);
  return body;
}

function fight(id: number, encounterID = 3492) {
  return {
    id, encounterID, difficulty: 5, name: "Ula'tek", startTime: id * 10_000, endTime: id * 10_000 + 5000,
    friendlyPlayers: [7], kill: false, fightPercentage: 25, inProgress: false,
  };
}
let fights: ReturnType<typeof fight>[];
const wrap = (report: unknown) => ({ reportData: { report } });
function answer(query: string, vars: { fightIDs: number[] }) {
  if (query === REPORT_QUERY) return wrap({
    code, title: 'Raid', startTime: 1000, endTime: 1000 + fights.at(-1)!.endTime, fights,
    masterData: {
      actors: [{ id: 7, type: 'Player', name: 'Seven', subType: 'Druid' }],
      abilities: [{ gameID: 22812, name: 'Barkskin', icon: 'bark.jpg' }],
    },
  });
  if (query === PLAYER_DETAILS_QUERY) {
    // A role swap. Report-wide spec and encounter role deliberately come from different buckets.
    const all = vars.fightIDs.includes(1);
    const player = { id: 7, specs: [{ spec: all ? 'Balance' : 'Restoration', count: 1 }] };
    return wrap({ playerDetails: { data: { playerDetails: all ? { dps: [player] } : { healers: [player] } } } });
  }
  if (query === EVENTS_QUERY || query === ENEMY_CASTS_QUERY) {
    return wrap({ events: { data: [], nextPageTimestamp: null } });
  }
  throw new Error('Unexpected query ' + query.slice(0, 45));
}
const calls = (query: string) => request.mock.calls.filter(([q]) => q === query).map(([, vars]) => vars);
beforeEach(() => {
  clearCache();
  fights = [fight(1, 0), fight(2)];
  request.mockReset().mockImplementation(async (q, vars) => answer(q, vars));
});

describe('deferred players', () => {
  it('skips scope on Overview and its polls, then delivers the full report with the first timeline', async () => {
    const url = path + '?revalidate=1&overview=1';
    const overview = await json(url);
    expect(calls(PLAYER_DETAILS_QUERY)).toEqual([]);
    expect(overview).toMatchObject({ playersDeferred: true, actors: [], abilities: [] });
    expect(overview.encounters[0].pulls[0].id).toBe(2);
    expect(await json(url)).toEqual(overview);
    expect(request).toHaveBeenCalledTimes(1);

    const { report, ...timeline } = await json(encounter + '&includeReport=1');
    expect(report.actors[0].spec).toBe('Balance');
    expect(report.abilities[0].icon).toBe('bark');
    expect(timeline.pulls[0].players[0]).toMatchObject({ role: 'healer', spec: 'Balance' });
    expect(calls(PLAYER_DETAILS_QUERY).map((v) => v.fightIDs)).toEqual(expect.arrayContaining([[1, 2], [2]]));
    expect(calls(PLAYER_DETAILS_QUERY)).toHaveLength(2);

    request.mockClear();
    expect(await json(path)).toEqual(report);
    expect(await json(encounter)).toEqual(timeline);
    expect(request).not.toHaveBeenCalled();
  });

  it('starts events before report-wide scope finishes, including a forced load', async () => {
    let release!: () => void;
    const wait = new Promise<void>((resolve) => { release = resolve; });
    request.mockImplementation(async (query, vars) => {
      if (query === PLAYER_DETAILS_QUERY && vars.fightIDs.includes(1)) await wait;
      return answer(query, vars);
    });
    const pending = json(encounter + '&fresh=1&includeReport=1');
    await new Promise((resolve) => setImmediate(resolve));
    const started = calls(EVENTS_QUERY).map((v) => v.dataType);
    release();
    const result = await pending;
    expect(started).toEqual(expect.arrayContaining(['Casts', 'Deaths']));
    expect(calls(REPORT_QUERY)).toHaveLength(1);
    expect(result.report.actors[0].spec).toBe('Balance');
  });

  it('shares a single player query when the report and encounter have the same fight list', async () => {
    fights = [fight(2)];
    const result = await json(encounter + '&fresh=1&includeReport=1');
    expect(calls(PLAYER_DETAILS_QUERY)).toHaveLength(1);
    expect(result.pulls[0].players[0]).toMatchObject({ role: 'healer', spec: 'Restoration' });
  });
});
