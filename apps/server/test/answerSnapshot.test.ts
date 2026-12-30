import { beforeEach, describe, expect, it, vi } from 'vitest';
import fatalHits from './fixtures/raid/fatal-hits.json';

// Every answer about an encounter names the report snapshot it is final for, and browsers keep it that long.
const { request } = vi.hoisted(() => ({ request: vi.fn() }));
vi.mock('graphql-request', () => ({
  GraphQLClient: class { request = request; },
  ClientError: class ClientError extends Error {},
}));
vi.mock('../src/wcl/auth.js', () => ({ getAccessToken: async () => 'test', verifyAuth: vi.fn() }));
const { app } = await import('../src/index.js');
const { clearCache } = await import('../src/cache/db.js');

const [{ fight, actors, entry, marker }] = fatalHits;
const CODE = 'QxhvCpGFWrPL64Rg';
const DEATH = `${fight.id}:${entry.id}:${marker.timestamp - fight.startTime}`;
const TAILS = ['cooldowns', 'deaths', `deaths/${encodeURIComponent(DEATH)}`, 'damage-taken/mechanics', 'damage-taken?abilities=1'];

const trash = { ...fight, id: 900, encounterID: 0, name: 'Trash' };
let pull: Record<string, unknown>;
let upload: { revision: number; segments: number; endTime: number };
let players: Record<string, unknown[]>;
let failing: (op: string, vars: Record<string, any>) => boolean;

request.mockImplementation(async (query: string, vars: Record<string, any>) => {
  const op = /query\s+(\w+)/.exec(query)![1]!;
  if (failing(op, vars)) throw new Error('Warcraft Logs is busy');
  const page = (data: unknown[]) => ({ data, nextPageTimestamp: null });
  const report = {
    Report: {
      code: CODE, title: 'Sanitized', startTime: 0, zone: null, guild: null, ...upload,
      masterData: { actors, abilities: [] }, phases: [], fights: [pull, trash],
    },
    PlayerDetails: { playerDetails: { data: { playerDetails: players } } },
    RaidEvents: { casts: page([]), deaths: page([marker]), boss: page([]) },
    Events: { events: page(vars.dataType === 'Deaths' ? [marker] : []) },
    EnemyCasts: { events: page([]) },
    TargetEvents: { events: page([]) },
    DeathsTable: { table: { data: { entries: [entry] } } },
    DamageAbilities: { table: { data: { entries: [] } } },
  }[op];
  if (!report) throw new Error(`unmocked operation ${op}`);
  return { reportData: { report } };
});

let viewers = 0;
const get = async (path: string) => {
  // A new address each time, so the rate limit stays out of the way.
  const headers = { 'x-forwarded-for': `10.0.0.${++viewers}` };
  const res = await app.request(`http://localhost/api/reports/${CODE}${path}`, { headers });
  expect(res.status).toBe(200);
  return res.json();
};
const named = async () => {
  const names: Record<string, string | undefined> = {};
  for (const tail of TAILS) names[tail] = (await get(`/encounters/${fight.encounterID}/${tail}`)).snapshot;
  return names;
};
const all = (snapshot?: string) => Object.fromEntries(TAILS.map((tail) => [tail, snapshot]));
const current = async () => (await get('?overview=1&fresh=1')).snapshot as string;

beforeEach(() => {
  clearCache();
  pull = { ...fight, inProgress: false, bossPercentage: 50, friendlyPlayers: [entry.id] };
  upload = { revision: 1, segments: 1, endTime: 8_000_000 };
  players = {};
  failing = () => false;
});

describe('the snapshot an encounter answer is final for', () => {
  it('is the one the report itself carries, on every view', async () => {
    const snapshot = await current();
    expect(snapshot).toMatch(/^[0-9a-f]{64}$/);
    expect(await named()).toEqual(all(snapshot));
  });

  it.each([
    ['a correction that only moves the revision', () => { upload.revision++; }],
    ['a new segment', () => { upload.segments++; }],
    ['a longer report', () => { upload.endTime++; }],
    ['a pull that changed', () => { pull.fightPercentage = 1; }],
  ])('changes with %s', async (_, change) => {
    const before = await current();
    change();
    const after = await current();
    expect(after).not.toBe(before);
    expect(await named()).toEqual(all(after));
  });

  it.each([true, null])('is left out while a pull has inProgress %s', async (inProgress) => {
    pull.inProgress = inProgress;
    await current();
    expect(await named()).toEqual(all(undefined));
  });

  it.each([
    ['this boss', (fights: number[]) => fights.length === 1],
    ['the whole report', (fights: number[]) => fights.length === 2],
  ])('is left out while the players of %s are missing, and back once they load', async (_, scope) => {
    const snapshot = await current();
    failing = (op, vars) => op === 'PlayerDetails' && scope(vars.fightIDs);
    // The mechanic picker reads no players.
    expect(await named()).toEqual({ ...all(undefined), 'damage-taken/mechanics': snapshot });
    failing = () => false;
    expect(await named()).toEqual(all(snapshot));
  });

  it('is left out while a player came back broken', async () => {
    await current();
    players = { dps: [{ id: entry.id, name: 'Player', icon: 5 }] };
    expect((await named()).cooldowns).toBeUndefined();
  });

  it('is left out of deaths while builds are missing', async () => {
    const snapshot = await current();
    failing = (op, vars) => vars.dataType === 'CombatantInfo';
    const names = await named();
    expect(Object.entries(names).filter(([, name]) => !name).map(([tail]) => tail)).toEqual(TAILS.slice(1, 3));
    expect(names.cooldowns).toBe(snapshot);
  });
});
