import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import fatalHits from './fixtures/raid/fatal-hits.json';

// The real app, wclRequest and SQLite cache; only the network edge is replaced. ClientError stays
// real, because telling "private" from "rate limited" is what is under test.

const { requestMock } = vi.hoisted(() => ({ requestMock: vi.fn() }));
vi.mock('graphql-request', async (original) => ({
  ...(await original<typeof import('graphql-request')>()),
  GraphQLClient: class { request = requestMock; },
}));
vi.mock('../src/wcl/auth.js', () => ({ getAccessToken: vi.fn(async () => 'test-token'), verifyAuth: vi.fn() }));

const { ClientError } = await import('graphql-request');
const { app } = await import('../src/index.js');
const { clearCache } = await import('../src/cache/db.js');
const { configureUpstream } = await import('../src/wcl/upstream.js');

const [{ fight, actors, entry, marker }] = fatalHits as [(typeof fatalHits)[0]];
const REPORT = '/api/reports/ACCESSFIXTURE';
const ENCOUNTER = `${REPORT}/encounters/${fight.encounterID}`;
const ROUTES = [
  `${ENCOUNTER}/cooldowns`,
  `${ENCOUNTER}/deaths`,
  `${ENCOUNTER}/deaths/${encodeURIComponent(`${fight.id}:${entry.id}:${marker.timestamp - fight.startTime}`)}`,
  `${ENCOUNTER}/damage-taken/mechanics`,
  `${ENCOUNTER}/damage-taken?abilities=1254076`,
  `${ENCOUNTER}/damage-taken?abilities=1254076&forPull=${fight.id}`,
  `${REPORT}/players/${entry.id}/summary`,
  '/api/mplus/own-run?code=ACCESSFIXTURE',
];
const MINUTE = 60_000;

const wclError = (message: string, status = 200) =>
  new ClientError({ errors: [{ message }], status, headers: new Headers(), body: '' } as never, { query: '' });
const PRIVATE = () => wclError('You do not have permission to view this report.');

/** Set to make every later upstream call fail the way Warcraft Logs would. */
let upstream: (() => Error) | undefined;

function respond(query: string, v: { code?: string; dataType?: string }): unknown {
  if (upstream) throw upstream();
  const report = (body: unknown) => ({ reportData: { report: body } });
  switch (/query\s+(\w+)/.exec(query)![1]) {
    case 'Report':
      return report({
        code: v.code, title: 'Sanitized', startTime: 0, endTime: 8_000_000, zone: null, guild: null,
        masterData: { actors, abilities: [] }, phases: [],
        fights: [{ ...fight, bossPercentage: fight.fightPercentage, friendlyPlayers: [entry.id] }],
      });
    case 'ReportAccess':
      return report({ code: v.code });
    case 'PlayerDetails':
      return report({ playerDetails: { data: { playerDetails: {} } } });
    case 'DeathsTable':
      return report({ table: { data: { entries: [entry] } } });
    default:
      return report({
        events: { data: v.dataType === 'Deaths' ? [marker] : [], nextPageTimestamp: null },
        table: { data: { entries: [] } },
      });
  }
}

const get = (path: string) => app.request(path);
const wait = (ms: number) => vi.setSystemTime(Date.now() + ms);

/** Open the page once so every response behind it is stored. */
async function store(path: string) {
  expect((await get(path)).status).toBe(200);
  requestMock.mockClear();
}

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date'] });
  configureUpstream(); // Reset the points budget when the clock jumps back between tests.
  clearCache();
  upstream = undefined;
  requestMock.mockReset();
  requestMock.mockImplementation(async (query: string, variables: object) => respond(query, variables));
});
afterEach(() => vi.useRealTimers());

describe('a stored report that can no longer be read on Warcraft Logs', () => {
  it('rechecks access immediately after ten minutes, even when the cached report was just read', async () => {
    await store(ROUTES[0]!);
    upstream = PRIVATE;
    wait(10 * MINUTE);
    expect((await get(ROUTES[0]!)).status).toBe(200);
    expect(requestMock).not.toHaveBeenCalled();
    wait(1);
    expect((await get(ROUTES[0]!)).status).toBe(403);
    expect(requestMock).toHaveBeenCalledTimes(1);
  });

  it('blocks a private report after a cached read during an outage', async () => {
    await store(ROUTES[0]!);
    wait(25 * 60 * MINUTE); // A read after 24 hours updates the eviction timestamp.
    upstream = () => new Error('fetch failed');
    expect((await get(ROUTES[0]!)).status).toBe(200);

    upstream = PRIVATE;
    expect((await get(ROUTES[0]!)).status).toBe(403);
  });

  it.each(ROUTES)('stops serving %s once it is private', async (path) => {
    await store(path);
    upstream = PRIVATE;
    wait(11 * MINUTE);
    expect((await get(path)).status).toBe(403);
    // Refusals are never remembered as access.
    expect((await get(path)).status).toBe(403);
  });

  it('answers 404 for a deleted report', async () => {
    await store(ROUTES[0]!);
    upstream = () => wclError('This report does not exist.');
    wait(11 * MINUTE);
    expect((await get(ROUTES[0]!)).status).toBe(404);
  });

  it('stops serving the report itself', async () => {
    await store(REPORT);
    upstream = PRIVATE;
    wait(11 * MINUTE);
    expect((await get(REPORT)).status).toBe(403);
  });

  it('serves it again once it is public again', async () => {
    await store(ROUTES[0]!);
    upstream = PRIVATE;
    wait(11 * MINUTE);
    expect((await get(ROUTES[0]!)).status).toBe(403);
    upstream = undefined;
    expect((await get(ROUTES[0]!)).status).toBe(200);
  });
});

describe('a stored report that is still public', () => {
  it('asks Warcraft Logs once per ten minutes, and nothing in between', async () => {
    await store(ROUTES[0]!);
    wait(9 * MINUTE);
    expect((await get(ROUTES[0]!)).status).toBe(200);
    expect(requestMock).toHaveBeenCalledTimes(0);

    wait(2 * MINUTE);
    expect((await get(ROUTES[0]!)).status).toBe(200);
    expect((await get(ROUTES[0]!)).status).toBe(200);
    expect(requestMock).toHaveBeenCalledTimes(1);
  });

  it.each([
    ['the hourly quota is spent', () => wclError('Too many requests', 429)],
    ['Warcraft Logs is down', () => new Error('fetch failed')],
  ])('keeps serving it when %s', async (_, error) => {
    await store(ROUTES[0]!);
    upstream = error;
    wait(11 * MINUTE);
    expect((await get(ROUTES[0]!)).status).toBe(200);
  });
});

describe('a phone catching up after it was locked or offline', () => {
  const upstreamReads = () => requestMock.mock.calls.length;
  const check = (query = '') => get(`${REPORT}?pollSnapshot=old${query}`);

  it('gets a copy at most 20 seconds old, while ordinary polls keep sharing one for a minute', async () => {
    await store(REPORT);
    wait(20_000);
    await check('&catchUp=1');
    expect(upstreamReads()).toBe(0);
    wait(1);
    await check();
    expect(upstreamReads()).toBe(0);
    await check('&catchUp=1');
    expect(upstreamReads()).toBeGreaterThan(0);
  });

  it('gets the same when the browser dropped the page and opens it again', async () => {
    await store(REPORT);
    wait(20_001);
    await get(`${REPORT}?overview=1`);
    expect(upstreamReads()).toBeGreaterThan(0);
  });

  it('shares one read between phones unlocked together', async () => {
    await store(REPORT);
    wait(21_000);
    await Promise.all(Array.from({ length: 10 }, () => get(`${REPORT}?pollSnapshot=old&catchUp=1`)));
    expect(requestMock.mock.calls.filter(([query]) => /query Report\b/.test(query))).toHaveLength(1);
  });

  it('is refused once the report is private, and does not extend the ten minutes for stored sections', async () => {
    await store(ROUTES[0]!);
    upstream = PRIVATE;
    for (let i = 0; i < 20; i++) {
      wait(30_000);
      expect((await app.request(`${REPORT}?pollSnapshot=old&catchUp=1`, { headers: { 'x-forwarded-for': `10.0.0.${i}` } })).status).toBe(403);
    }
    wait(1);
    expect((await get(ROUTES[0]!)).status).toBe(403);
  });
});
