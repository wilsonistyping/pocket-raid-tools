import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { brotliDecompressSync, gunzipSync } from 'node:zlib';
import fatalHits from './fixtures/raid/fatal-hits.json';

// The real app, wclRequest, services and SQLite cache. The network edge is replaced, and the two
// core builders are wrapped so a test can count builds and act in the middle of one.

const { requestMock, hooks } = vi.hoisted(() => ({
  requestMock: vi.fn(),
  hooks: { builds: 0, during: undefined as (() => void) | undefined },
}));
vi.mock('graphql-request', async (original) => ({
  ...(await original<typeof import('graphql-request')>()),
  GraphQLClient: class { request = requestMock; },
}));
vi.mock('../src/wcl/auth.js', () => ({ getAccessToken: vi.fn(async () => 'test-token'), verifyAuth: vi.fn() }));
vi.mock('@raid/core', async (original) => {
  const core = await original<typeof import('@raid/core')>();
  const counted = <A extends unknown[], R>(build: (...args: A) => R) => (...args: A) => {
    hooks.builds++;
    hooks.during?.();
    return build(...args);
  };
  return {
    ...core,
    buildDeathListWithEvidence: counted(core.buildDeathListWithEvidence),
    buildEncounterCooldownTimeline: counted(core.buildEncounterCooldownTimeline),
  };
});

const { app } = await import('../src/index.js');
const { clearCache } = await import('../src/cache/db.js');
const { builtResponseStats } = await import('../src/builtResponses.js');
const { configureUpstream } = await import('../src/wcl/upstream.js');

const [{ fight, actors, entry, marker }] = fatalHits as [(typeof fatalHits)[0]];
const REPORT = '/api/reports/BUILTFIXTURE';
const DEATHS = `${REPORT}/encounters/${fight.encounterID}/deaths`;
const COOLDOWNS = `${REPORT}/encounters/${fight.encounterID}/cooldowns`;
const HOUR = 60 * 60_000;

/** What Warcraft Logs currently holds. */
let live: { pulls: number; blow: string; deathAt: number; failing?: string };
/** Holds every answer to one operation until released. */
let held: { op: string; until: Promise<void> } | undefined;

async function respond(query: string, v: { code?: string; dataType?: string }): Promise<unknown> {
  const op = /query\s+(\w+)/.exec(query)![1]!;
  const { pulls, blow, deathAt, failing } = live;
  if (op === held?.op) await held.until;
  if (op === failing) throw new Error('upstream down');
  const report = (body: unknown) => ({ reportData: { report: body } });
  switch (op) {
    case 'Report':
      return report({
        code: v.code, title: 'Sanitized', startTime: 0, endTime: 8_000_000 + pulls, revision: pulls, segments: pulls, zone: null, guild: null,
        masterData: { actors, abilities: [] }, phases: [],
        fights: Array.from({ length: pulls }, (_, i) => ({
          ...fight, id: fight.id + i, inProgress: false, bossPercentage: fight.fightPercentage, friendlyPlayers: [entry.id],
        })),
      });
    case 'ReportAccess':
      return report({ code: v.code });
    case 'PlayerDetails':
      return report({ playerDetails: { data: { playerDetails: { healers: [{ id: entry.id }] } } } });
    case 'DeathsTable':
      return report({ table: { data: { entries: [{ ...entry, killingBlow: { ...entry.killingBlow, name: blow } }] } } });
    default:
      return report({
        events: {
          data: v.dataType === 'Deaths' ? [{ ...marker, timestamp: deathAt }] : [], nextPageTimestamp: null,
        },
        table: { data: { entries: [] } },
      });
  }
}

// A new address each time, so the per-IP rate limit stays out of the way.
let address = 0;
const get = async (path: string, init: RequestInit = {}) =>
  app.request(path, { ...init, headers: { ...init.headers, 'x-forwarded-for': `10.0.0.${address++}` } });
const br = { headers: { 'Accept-Encoding': 'br' } };
const json = async (path: string) => (await get(path)).json();
function hold(op: string) {
  let release!: () => void;
  held = { op, until: new Promise((resolve) => { release = resolve; }) };
  return () => { held = undefined; release(); };
}
const settled = () => new Promise((resolve) => setTimeout(resolve, 20));

/** Store every row, then build once from them, so the next request finds a kept answer. */
async function warm(path: string) {
  await (await get(path)).text();
  await (await get(path)).text();
  hooks.builds = 0;
  requestMock.mockClear();
}
/** Store every row and keep nothing. */
async function stored(path: string) {
  await (await get(path)).text();
  hooks.builds = 0;
}

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date'] });
  configureUpstream();
  clearCache();
  live = { pulls: 1, blow: 'Before', deathAt: marker.timestamp };
  held = undefined;
  hooks.during = undefined;
  requestMock.mockReset();
  requestMock.mockImplementation(respond);
});
afterEach(() => vi.useRealTimers());

describe('a kept answer', () => {
  it('is the same response, byte for byte, without a build', async () => {
    await stored(DEATHS);
    const built = await get(DEATHS, br);
    const kept = await get(DEATHS, br);
    expect(hooks.builds).toBe(1);
    expect([...kept.headers]).toEqual([...built.headers]);
    expect(kept.headers.get('Content-Encoding')).toBe('br');
    const body = Buffer.from(await kept.arrayBuffer());
    expect(body.equals(Buffer.from(await built.arrayBuffer()))).toBe(true);
    expect(JSON.parse(brotliDecompressSync(body).toString()).deaths).toHaveLength(1);
  });

  it('goes only to requests with the same encoding and parameters', async () => {
    await warm(DEATHS);
    await get(DEATHS, br);
    const gzip = await get(DEATHS, { headers: { 'Accept-Encoding': 'gzip' } });
    expect(JSON.parse(gunzipSync(Buffer.from(await gzip.arrayBuffer())).toString()).deaths).toHaveLength(1);
    await get(`${DEATHS}?difficulty=${fight.difficulty}`);
    expect(hooks.builds).toBe(3);
  });

  it('serves every linked pull of a stored timeline', async () => {
    await warm(`${COOLDOWNS}?stream=1&pullId=1`);
    await get(`${COOLDOWNS}?stream=1&pullId=2`);
    expect(hooks.builds).toBe(0);
  });

  it('is rebuilt after an hour', async () => {
    await warm(DEATHS);
    vi.setSystemTime(Date.now() + HOUR);
    await get(DEATHS);
    expect(hooks.builds).toBe(1);
  });

  it('survives a recheck that finds the same report', async () => {
    await warm(DEATHS);
    vi.setSystemTime(Date.now() + 2 * 60_000);
    await get(REPORT);
    expect(requestMock).toHaveBeenCalled();
    await get(DEATHS);
    expect(hooks.builds).toBe(0);
  });

  it('gives way to newer ones before memory passes 16 MB', async () => {
    await stored(DEATHS);
    const path = (i: number) => `${DEATHS}?pad=${i}${'x'.repeat(200_000)}`;
    for (let i = 0; i < 100; i++) await get(path(i));
    expect(builtResponseStats().bytes).toBeLessThanOrEqual(16 * 1024 * 1024);
    hooks.builds = 0;
    await get(path(99));
    expect(hooks.builds).toBe(0);
    await get(path(0));
    expect(hooks.builds).toBe(1);
  });
});

describe('changed data', () => {
  const blow = async () => (await json(DEATHS)).deaths[0].killingBlow.abilityName;

  it('replaces the answer when fresh=1 rewrites events of an unchanged report', async () => {
    await warm(DEATHS);
    live.blow = 'After';
    expect(await blow()).toBe('Before');
    await get(`${DEATHS}?fresh=1`);
    expect(await blow()).toBe('After');
    expect(await blow()).toBe('After');
  });

  it('replaces the answer when the refresh lands after its viewer left', async () => {
    await warm(DEATHS);
    live.blow = 'After';
    const release = hold('DeathsTable');
    const viewer = new AbortController();
    const refresh = get(`${DEATHS}?fresh=1`, { signal: viewer.signal });
    await settled();
    viewer.abort();
    expect((await refresh).status).toBe(499);
    expect(await blow()).toBe('Before');
    release();
    await settled();
    expect(await blow()).toBe('After');
  });

  it('replaces the timeline when fresh=1 rewrites its shared event pages', async () => {
    const deaths = async () => (await json(COOLDOWNS)).pulls[0].players.flatMap((p: { deaths?: number[] }) => p.deaths ?? [])[0];
    await warm(COOLDOWNS);
    const before = await deaths();
    live.deathAt -= 1000;
    expect(await deaths()).toBe(before);
    await (await get(`${COOLDOWNS}?fresh=1`)).text();
    expect(await deaths()).toBe(before - 1000);
  });

  it('never keeps or shares an answer built while the report grew', async () => {
    await stored(DEATHS);
    vi.setSystemTime(Date.now() + 2 * 60_000);
    live.pulls = 2;
    const release = hold('Report');
    const poll = get(REPORT);
    await settled();
    // The new report is written after this build has read the old one, before it finishes.
    hooks.during = () => { hooks.during = undefined; release(); };
    const viewers = [get(DEATHS, br), get(DEATHS, br)];
    await Promise.all([poll, ...viewers]);
    const second = brotliDecompressSync(Buffer.from(await (await viewers[1]!).arrayBuffer()));
    expect(JSON.parse(second.toString()).latestPullId).toBe(fight.id + 1);
    expect((await json(DEATHS)).latestPullId).toBe(fight.id + 1);
  });

  it('never keeps an answer that hides an upstream failure', async () => {
    live.failing = 'PlayerDetails';
    const role = async () => (await json(DEATHS)).deaths[0].role;
    expect(await role()).toBeUndefined();
    expect(await role()).toBeUndefined();
    live.failing = undefined;
    expect(await role()).toBe('healer');
  });
});

describe('identical requests at the same moment', () => {
  const together = (path: string, n = 5) => Promise.all(Array.from({ length: n }, () => get(path)));

  it('share one build', async () => {
    await stored(DEATHS);
    const answers = await together(DEATHS);
    expect(hooks.builds).toBe(1);
    const bodies = await Promise.all(answers.map((r) => r.text()));
    expect(new Set(bodies).size).toBe(1);
    expect(JSON.parse(bodies[0]!).deaths).toHaveLength(1);
  });

  it('do not share the first viewer’s failure', async () => {
    await stored(DEATHS);
    hooks.during = () => { hooks.during = undefined; throw new Error('first build broke'); };
    vi.spyOn(console, 'error').mockImplementationOnce(() => {});
    expect((await together(DEATHS)).map((r) => r.status)).toEqual([502, 200, 200, 200, 200]);
    expect((await get(DEATHS)).status).toBe(200);
  });

  it('are built again after a failure', async () => {
    await stored(DEATHS);
    hooks.during = () => { hooks.during = undefined; throw new Error('one build broke'); };
    vi.spyOn(console, 'error').mockImplementationOnce(() => {});
    expect((await get(DEATHS)).status).toBe(502);
    expect((await json(DEATHS)).deaths).toHaveLength(1);
  });

  it('keep the build when the first viewer leaves', async () => {
    await stored(COOLDOWNS);
    const viewer = new AbortController();
    hooks.during = () => viewer.abort();
    const first = get(COOLDOWNS, { signal: viewer.signal });
    const rest = together(COOLDOWNS, 3);
    await first;
    expect((await rest).map((r) => r.status)).toEqual([200, 200, 200]);
    expect(hooks.builds).toBe(1);
  });

  it('wait on Warcraft Logs separately, so one leaving stops only itself', async () => {
    const release = hold('Report');
    const viewer = new AbortController();
    const first = get(DEATHS, { signal: viewer.signal });
    const second = get(DEATHS);
    await settled();
    viewer.abort();
    expect((await first).status).toBe(499);
    release();
    expect((await second).status).toBe(200);
  });
});
