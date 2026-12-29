import { beforeEach, describe, expect, it, vi } from 'vitest';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import fatalHits from './fixtures/raid/fatal-hits.json';

// A raid death marker without its pull or victim cannot be placed, so the timeline would drop that
// death, and cached, every later read would too. db.ts opens CACHE_DB_PATH at import, so it is set
// first.
process.env.CACHE_DB_PATH = join(mkdtempSync(join(tmpdir(), 'prt-raid-markers-')), 'test.sqlite');

const { requestMock } = vi.hoisted(() => ({ requestMock: vi.fn() }));
vi.mock('graphql-request', () => ({ GraphQLClient: class { request = requestMock; } }));
vi.mock('../src/wcl/auth.js', () => ({ getAccessToken: vi.fn(async () => 'test-token'), verifyAuth: vi.fn() }));

const { clearCache } = await import('../src/cache/db.js');
const { cachedAgeMs } = await import('../src/wcl/client.js');
const { EVENTS_QUERY } = await import('../src/wcl/queries.js');
const { getEncounterCooldowns, fetchEvents } = await import('../src/services/cooldowns.js');

// Coiled Altar pulls 37 and 39, one death each.
const CODE = 'MARKERSCODE00001';
const [p37, p39] = [fatalHits[0]!, fatalHits[1]!];
const ENCOUNTER = p37.fight.encounterID;
const FIGHT_IDS = [37, 39];
const START = Math.min(p37.fight.startTime, p39.fight.startTime);
const END = Math.max(p37.fight.endTime, p39.fight.endTime);
const report = { reportData: { report: {
  code: CODE, title: 'Sanitized', startTime: 0, endTime: 8_000_000, zone: null, guild: null,
  masterData: { actors: [...p37.actors, ...p39.actors], abilities: [] }, phases: [],
  fights: [p37, p39].map(({ fight }) => ({
    ...fight, bossPercentage: fight.fightPercentage, friendlyPlayers: fight.id === 37 ? [138] : [9],
  })),
} } };
const page = (data: unknown[]) => ({ reportData: { report: { events: { data, nextPageTimestamp: null } } } });
const deathsCached = () => cachedAgeMs(EVENTS_QUERY, {
  code: CODE, start: START, end: END, fightIDs: FIGHT_IDS, dataType: 'Deaths', filter: null,
}) != null;
const { fight: _fight, ...noPull } = p37.marker;
const { targetID: _target, ...noVictim } = p37.marker;

const calls: string[] = [];
let deaths: unknown = page([p37.marker, p39.marker]);
let hold: Promise<unknown> | undefined;

beforeEach(() => {
  clearCache();
  calls.length = 0;
  deaths = page([p37.marker, p39.marker]);
  hold = undefined;
  requestMock.mockReset();
  requestMock.mockImplementation(async (query: string, vars: Record<string, unknown>) => {
    const op = /query\s+(\w+)/.exec(query)![1]!;
    const label = vars.dataType ? `${op}:${vars.dataType}` : op;
    calls.push(label);
    if (op === 'Report') return report;
    if (op === 'PlayerDetails') return { reportData: { report: { playerDetails: { data: { playerDetails: {} } } } } };
    if (label === 'Events:Deaths') return hold ?? deaths;
    return page([]);
  });
});

function drain(): string[] {
  const out = calls.slice().sort();
  calls.length = 0;
  return out;
}

const cooldowns = () => getEncounterCooldowns(CODE, ENCOUNTER);
const deathCount = async () =>
  (await cooldowns()).pulls.map((p) => p.players.flatMap((a) => a.deaths ?? []).length);

describe('raid death markers', () => {
  it.each([
    ['without its pull', noPull],
    ['without its victim', noVictim],
  ])('%s fail the read uncached, and a plain retry pays only for the Deaths page', async (_, marker) => {
    const good = await deathCount();
    expect(good).toEqual([1, 1]);
    clearCache();
    drain();

    deaths = page([marker, p39.marker]);
    await expect(cooldowns()).rejects.toThrow('Warcraft Logs returned an invalid event');
    expect(drain().filter((l) => l === 'Events:Deaths')).toEqual(['Events:Deaths']);
    expect(deathsCached()).toBe(false);

    deaths = page([p37.marker, p39.marker]);
    expect(await deathCount()).toEqual(good);
    expect(drain()).toEqual(['Events:Deaths']);
    expect(deathsCached()).toBe(true);
    await cooldowns();
    expect(drain()).toEqual([]);
  });

  it('cached by a lenient reader on a shared flight, fail the raid reader, whose retry refetches only that page', async () => {
    let release!: (value: unknown) => void;
    hold = new Promise((resolve) => { release = resolve; });
    const lenient = fetchEvents(CODE, FIGHT_IDS, START, END, 'Deaths', null, false);
    const strict = cooldowns();
    // The raid read joins the Deaths flight in the same step that starts its Boss row.
    await vi.waitFor(() => expect(calls).toContain('EnemyCasts'));
    release(page([noPull, p39.marker]));
    await expect(lenient).resolves.toHaveLength(2);
    await expect(strict).rejects.toThrow('Warcraft Logs returned an invalid event');
    expect(drain().filter((l) => l === 'Events:Deaths')).toEqual(['Events:Deaths']);

    hold = undefined;
    expect(await deathCount()).toEqual([1, 1]);
    expect(drain()).toEqual(['Events:Deaths']);
    await cooldowns();
    expect(drain()).toEqual([]);
  });
});
