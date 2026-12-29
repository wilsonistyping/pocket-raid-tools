import { beforeEach, describe, expect, it, vi } from 'vitest';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import details from './fixtures/wcl/playerDetails-combatantInfo.json';
import fatalHits from './fixtures/raid/fatal-hits.json';
import keystoneReport from './fixtures/wcl/report-query.json';

// A report whose fights come back without `encounterID` groups every pull under an unknown
// encounter, so the boss reads as absent. Cached, that answer would stick. db.ts opens
// CACHE_DB_PATH at import, so it is set first.
process.env.CACHE_DB_PATH = join(mkdtempSync(join(tmpdir(), 'prt-raid-encounter-')), 'test.sqlite');

const { requestMock } = vi.hoisted(() => ({ requestMock: vi.fn() }));
vi.mock('graphql-request', () => ({ GraphQLClient: class { request = requestMock; } }));
vi.mock('../src/wcl/auth.js', () => ({ getAccessToken: vi.fn(async () => 'test-token'), verifyAuth: vi.fn() }));

const { clearCache } = await import('../src/cache/db.js');
const { cachedAgeMs, wclRequest } = await import('../src/wcl/client.js');
const { REPORT_QUERY, PLAYER_DETAILS_QUERY } = await import('../src/wcl/queries.js');
const { getReportMeta, getEncounterMeta } = await import('../src/services/report.js');
const { getEncounterCooldowns } = await import('../src/services/cooldowns.js');

// Coiled Altar pulls 37 and 39.
const CODE = 'ENCOUNTERCODE001';
const ENCOUNTER = fatalHits[0]!.fight.encounterID;
const pulls = [fatalHits[0]!, fatalHits[1]!].map(({ fight }) => ({
  ...fight, bossPercentage: fight.fightPercentage, friendlyPlayers: fight.id === 37 ? [138] : [9],
}));
const trash = { id: 38, name: 'Trash', encounterID: 0, startTime: pulls[0]!.endTime + 1, endTime: pulls[0]!.endTime + 9000, difficulty: null };
const raidReport = (fights: unknown[]) => ({ reportData: { report: {
  code: CODE, title: 'Sanitized', startTime: 0, endTime: 8_000_000, zone: null, guild: null,
  masterData: { actors: [...fatalHits[0]!.actors, ...fatalHits[1]!.actors], abilities: [] }, phases: [], fights,
} } });
const NO_ENCOUNTER = raidReport(pulls.map(({ encounterID: _, ...f }) => f));
const page = (data: unknown[]) => ({ reportData: { report: { events: { data, nextPageTimestamp: null } } } });

const calls: string[] = [];
let playerDetails: unknown;
let report: unknown = raidReport(pulls);
let hold: Promise<unknown> | undefined;

beforeEach(() => {
  clearCache();
  calls.length = 0;
  report = raidReport(pulls);
  hold = undefined;
  playerDetails = {};
  requestMock.mockReset();
  requestMock.mockImplementation(async (query: string) => {
    const op = /query\s+(\w+)/.exec(query)![1]!;
    calls.push(op);
    if (op === 'Report') return hold ?? report;
    if (op === 'PlayerDetails') return { reportData: { report: { playerDetails: { data: { playerDetails } } } } };
    if (op === 'Affixes') return { gameData: { affixes: [] } };
    return page([]);
  });
});

function drain(): string[] {
  const out = calls.slice().sort();
  calls.length = 0;
  return out;
}

const cooldowns = (fresh = false) => getEncounterCooldowns(CODE, ENCOUNTER, { fresh });

describe('raid player enrichment', () => {
  const players = details.data.playerDetails;
  const tank = players.tanks[0]!;
  const read = (fresh = false) => getEncounterMeta(CODE, ENCOUNTER, { fresh });
  const vars = { code: CODE, fightIDs: pulls.map((p) => p.id) };

  it.each([
    ['non-string icon', { icon: 43 }],
    ['non-string icon and absent specs', { icon: 43, specs: undefined }],
    ['invalid talent name', { combatantInfo: { talents: [{ name: 43 }] } }],
    ['invalid spec name', { specs: [{ spec: 43 }] }],
  ])('keeps all five roles despite %s without persisting the bad data', async (_, patch) => {
    playerDetails = players;
    const good = await read();
    expect(good.roles?.size).toBe(5);
    expect(good.roles?.get(tank.id)).toBe('tank');
    drain();

    playerDetails = { ...players, tanks: [{ ...tank, ...patch }] };
    expect((await read(true)).roles).toEqual(good.roles);
    expect(drain()).toEqual(['PlayerDetails', 'Report']);
    expect((await read()).roles).toEqual(good.roles);
    expect(drain()).toEqual([]);
    expect(await wclRequest(PLAYER_DETAILS_QUERY, vars)).toEqual({
      reportData: { report: { playerDetails: details } },
    });

    await wclRequest(PLAYER_DETAILS_QUERY, vars, { refresh: true });
    drain();
    playerDetails = players;
    expect((await read()).roles).toEqual(good.roles);
    expect(drain()).toEqual(['PlayerDetails']);
    await read();
    expect(drain()).toEqual([]);
  });

  it('uses roles on a cold read with a bad icon, then retries just the player query', async () => {
    playerDetails = { ...players, tanks: [{ ...tank, icon: 43 }] };
    expect((await read()).roles?.size).toBe(5);
    expect(cachedAgeMs(PLAYER_DETAILS_QUERY, vars)).toBeUndefined();
    drain();
    playerDetails = players;
    expect((await read()).roles?.size).toBe(5);
    expect(drain()).toEqual(['PlayerDetails']);
  });

  it('caches missing icons, nullable icons and absent talents', async () => {
    playerDetails = { ...players, tanks: [{ id: tank.id, icon: null }], healers: [{ id: players.healers[0]!.id }] };
    expect((await read()).roles?.size).toBe(5);
    drain();
    expect((await read()).roles?.size).toBe(5);
    expect(drain()).toEqual([]);
  });
});

describe('raid report fields', () => {
  const { ability } = fatalHits[0]!.entry.events[0]!;
  const abilityRow = { gameID: ability.guid, name: ability.name, icon: ability.abilityIcon };
  const actors = raidReport(pulls).reportData.report.masterData.actors;
  const actor = (patch: object) => ({ masterData: { actors: [{ ...actors[0], ...patch }, ...actors.slice(1)] } });
  const fight = (patch: object) => ({ fights: [{ ...pulls[0], ...patch }, pulls[1]] });

  it.each([
    ['missing code', { code: undefined }],
    ['other report', { code: keystoneReport.code }],
    ['invalid title', { title: {} }],
    ['missing report time', { startTime: undefined }],
    ['missing actor type', actor({ type: undefined })],
    ['blank actor type', actor({ type: ' ' })],
    ['invalid actor name', actor({ name: {} })],
    ['invalid actor icon', actor({ icon: 43 })],
    ['invalid ability icon', { masterData: { actors, abilities: [{ ...abilityRow, icon: 43 }] } }],
    ['invalid difficulty', fight({ difficulty: '3' })],
    ['attendance object', fight({ friendlyPlayers: {} })],
    ['non-numeric attendee', fight({ friendlyPlayers: ['138'] })],
    ['invalid phase time', fight({ phaseTransitions: [{ ...pulls[0]!.phaseTransitions[0], startTime: null }] })],
  ])('protects and repairs the report cache after %s', async (_, patch) => {
    const good = await getReportMeta(CODE);
    drain();
    report = { reportData: { report: { ...raidReport(pulls).reportData.report, ...patch } } };
    await expect(getReportMeta(CODE, { fresh: true })).rejects.toThrow(/incomplete report/);
    expect(drain()).toEqual(['Report']);
    expect(await getReportMeta(CODE)).toEqual(good);
    expect(drain()).toEqual([]);

    await wclRequest(REPORT_QUERY, { code: CODE }, { refresh: true });
    drain();
    report = raidReport(pulls);
    expect(await getReportMeta(CODE)).toEqual(good);
    expect(drain()).toEqual(['Report']);
    await getReportMeta(CODE);
    expect(drain()).toEqual([]);
  });

  it('accepts empty uploads, missing attendance and nullable icons', async () => {
    report = raidReport([]);
    expect((await getReportMeta(CODE)).encounters).toEqual([]);
    report = { reportData: { report: {
      ...raidReport([fatalHits[0]!.fight, { ...pulls[1], friendlyPlayers: null }]).reportData.report,
      masterData: { actors: actors.map((a) => ({ ...a, icon: null })), abilities: [{ ...abilityRow, icon: null }] },
    } } };
    expect((await getReportMeta(CODE, { fresh: true })).encounters[0]!.pulls).toHaveLength(2);
  });
});

describe('report fights without an encounter id', () => {
  it('fail the read without caching it, and a plain retry recovers', async () => {
    const good = await cooldowns();
    clearCache();
    drain();

    report = NO_ENCOUNTER;
    await expect(cooldowns()).rejects.toThrow('Warcraft Logs returned an incomplete report');
    expect(drain()).toEqual(['Report']);
    expect(cachedAgeMs(REPORT_QUERY, { code: CODE })).toBeUndefined();

    report = raidReport(pulls);
    expect(await cooldowns()).toEqual(good);
    expect(drain().filter((op) => op === 'Report')).toEqual(['Report']);
    await cooldowns();
    expect(drain()).toEqual([]);
  });

  it('cached by a lenient reader on a shared flight, fail the raid reader, whose retry refetches only the report', async () => {
    const good = await cooldowns();
    drain();

    let release!: (value: unknown) => void;
    hold = new Promise((resolve) => { release = resolve; });
    // A Compare-style read takes no validator; the raid read joins its flight.
    const lenient = getReportMeta(CODE, { fresh: true, hydratePlayerScope: false });
    const strict = cooldowns(true);
    release(NO_ENCOUNTER);
    await expect(lenient).resolves.toBeDefined();
    await expect(strict).rejects.toThrow('Warcraft Logs returned an incomplete report');
    expect(drain()).toEqual(['Report']);

    hold = undefined;
    expect(await cooldowns()).toEqual(good);
    expect(drain()).toEqual(['Report']);
    await cooldowns();
    expect(drain()).toEqual([]);
  });

  it.each([
    ['a raid night with trash between pulls', () => raidReport([pulls[0], trash, pulls[1]])],
    ['a keystone report', () => ({ reportData: { report: { ...keystoneReport, code: CODE } } })],
  ])('still accepts %s', async (_, build) => {
    report = build();
    await getReportMeta(CODE);
    drain();
    await getReportMeta(CODE);
    expect(drain()).toEqual([]);
  });
});
