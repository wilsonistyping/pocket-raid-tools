import { beforeEach, describe, expect, it, vi } from 'vitest';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { WclEvent } from '@raid/core';
import fatalHits from './fixtures/raid/fatal-hits.json';
import damage from './fixtures/raid/damage-cache.json';
import keystones from './fixtures/wcl/report-query.json';

// WCL sometimes answers 200 with `report: null`, a table of null, a page without its events list or
// cursor, or a cursor that does not advance. Raid reads must fail on those without caching them, so
// a plain retry recovers and pays only for what failed. Real wclRequest, SQLite cache and services;
// only the network edge is replaced. db.ts opens CACHE_DB_PATH at import, so it is set first.
process.env.CACHE_DB_PATH = join(mkdtempSync(join(tmpdir(), 'prt-raid-recovery-')), 'test.sqlite');

const { requestMock } = vi.hoisted(() => ({ requestMock: vi.fn() }));
vi.mock('graphql-request', () => ({
  GraphQLClient: class { request = requestMock; },
  ClientError: class extends Error {},
}));
vi.mock('../src/wcl/auth.js', () => ({ getAccessToken: vi.fn(async () => 'test-token'), verifyAuth: vi.fn() }));

const { clearCache, loadAbilityMap } = await import('../src/cache/db.js');
const { wclRequest } = await import('../src/wcl/client.js');
const { PLAYER_DETAILS_QUERY, REPORT_QUERY, REVIEW_EVENTS_QUERY } = await import('../src/wcl/queries.js');
const { getReportMeta } = await import('../src/services/report.js');
const { getEncounterCooldowns, fetchEvents, trackedCastFilter } = await import('../src/services/cooldowns.js');
const { getEncounterDeaths, getDeathDetail } = await import('../src/services/deaths.js');
const { getDamageMechanics, getDamageTimeline } = await import('../src/services/damageTaken.js');
const { app } = await import('../src/index.js');

// Coiled Altar pulls 37 and 39, one captured death each.
const CODE = 'RECOVERYCODE0001';
const [p37, p39] = [fatalHits[0]!, fatalHits[1]!];
const ENCOUNTER = p37.fight.encounterID;
const KEY_37 = `37:${p37.entry.id}:${p37.marker.timestamp - p37.fight.startTime}`;
const TABLES: Record<number, typeof p37.entry> = { 37: p37.entry, 39: p39.entry as typeof p37.entry };
const MARKERS: Record<number, typeof p37.marker> = { 37: p37.marker, 39: p39.marker as typeof p37.marker };
const FIGHT_IDS = [37, 39];
const START = Math.min(p37.fight.startTime, p39.fight.startTime);
const END = Math.max(p37.fight.endTime, p39.fight.endTime);
const deathReport = {
  title: 'Sanitized', startTime: 0, endTime: 8_000_000, zone: null, guild: null, phases: [],
  fights: [p37, p39].map(({ fight }) => ({
    ...fight, bossPercentage: fight.fightPercentage, friendlyPlayers: fight.id === 37 ? [138] : [9],
  })),
  masterData: {
    actors: [...p37.actors, ...p39.actors],
    abilities: [p37, p39].flatMap((p) => p.entry.events.map((e) => ({
      gameID: e.ability.guid, name: e.ability.name, icon: e.ability.abilityIcon,
    }))),
  },
};

// Midnight Falls pulls 4 and 5, for Damage taken.
const HEAVENS_GLAIVES = 1254076;

const page = (data: unknown[], next: number | null = null) =>
  ({ reportData: { report: { events: { data, nextPageTimestamp: next } } } });
const NO_REPORT = { reportData: { report: null } };
const NO_TABLE = { reportData: { report: { table: null } } };
const table = (...entries: unknown[]) => ({ reportData: { report: { table: { data: { entries } } } } });
const NO_EVENTS_LIST = { reportData: { report: { events: { data: null, nextPageTimestamp: null } } } };
const NO_CURSOR = { reportData: { report: { events: { data: [] } } } };
const STALLED = (c: Call) => page([], c.vars.start as number);

type Call = { label: string; vars: Record<string, any> };
const calls: Call[] = [];
/** Return a response to send in place of the real one, or undefined to answer normally. */
type Fault = (c: Call) => unknown;
const none: Fault = () => undefined;
let fault: Fault = none;
const on = (label: string, response: unknown | Fault): Fault => (c) =>
  c.label === label ? (typeof response === 'function' ? (response as Fault)(c) : response) : undefined;

function respondDeathWorld(op: string, v: Record<string, any>): unknown {
  switch (op) {
    case 'Report':
      return { reportData: { report: { code: v.code, ...deathReport } } };
    case 'PlayerDetails':
      return { reportData: { report: { playerDetails: { data: { playerDetails: {} } } } } };
    case 'Events':
      return page(v.dataType === 'Deaths' ? v.fightIDs.map((id: number) => MARKERS[id]!) : []);
    case 'EnemyCasts':
      return page([]);
    case 'DeathsTable':
      return { reportData: { report: { table: { data: { entries: [TABLES[v.fightIDs[0]]!] } } } } };
    case 'TargetEvents': {
      if (v.dataType === 'Buffs') return page([]);
      const entry = Object.values(TABLES).find((t) => t.id === v.sourceID)!;
      return page(entry.events.map(({ ability, ...e }) => ({ ...e, abilityGameID: ability.guid })));
    }
    default:
      throw new Error(`unmocked operation ${op}`);
  }
}

function respondDamageWorld(op: string, v: Record<string, any>): unknown {
  const inFights = (e: { fight?: number }) => v.fightIDs.includes(e.fight);
  const ids = /ability\.id in \(([^)]*)\)/.exec(v.filter ?? '')?.[1]?.split(',').map((s) => Number(s.trim()));
  const inIds = (e: { abilityGameID?: number }) => !ids || ids.includes(e.abilityGameID!);
  switch (op) {
    case 'Report':
      return { reportData: { report: { code: v.code, ...damage.report } } };
    case 'PlayerDetails':
      return { reportData: { report: { playerDetails: { data: { playerDetails: damage.playerDetails } } } } };
    case 'DamageAbilities':
      return { reportData: { report: { table: { data: { entries: damage.tables.scoped } } } } };
    case 'EnemyCasts':
      return page(damage.casts.filter((e) => inFights(e) && inIds(e)));
    case 'Events':
      return page(v.dataType === 'Deaths' ? damage.deaths.filter(inFights) : []);
    case 'ReviewEvents':
      return page((damage.damageEvents as WclEvent[]).filter((e) => inFights(e) && inIds(e)));
    default:
      throw new Error(`unmocked operation ${op}`);
  }
}

beforeEach(() => {
  clearCache();
  calls.length = 0;
  fault = none;
  requestMock.mockReset();
  requestMock.mockImplementation(async (query: string, vars: Record<string, any>) => {
    const op = /query\s+(\w+)/.exec(query)![1]!;
    const call: Call = { label: vars.dataType ? `${op}:${vars.dataType}` : op, vars };
    calls.push(call);
    const replaced = fault(call);
    if (replaced !== undefined) return replaced;
    return vars.code === damage.code ? respondDamageWorld(op, vars) : respondDeathWorld(op, vars);
  });
});

/** Upstream calls since the last drain, by label, sorted. */
function drain(): string[] {
  const out = calls.map((c) => c.label).sort();
  calls.length = 0;
  return out;
}
const count = (labels: string[], label: string) => labels.filter((l) => l === label).length;

/** Run `read` once on a healthy upstream for the expected payload, then start cold again. */
async function baseline<T>(read: () => Promise<T>): Promise<T> {
  const good = await read();
  clearCache();
  drain();
  return good;
}

describe('raid report metadata', () => {
  it('repairs an old null report on the shared report route and reuses it in Deaths', async () => {
    fault = on('Report', NO_REPORT);
    await wclRequest(REPORT_QUERY, { code: CODE });
    drain();
    fault = none;
    const result = await app.request(`http://localhost/api/reports/${CODE}`);
    expect(result.status).toBe(200);
    expect(drain()).toEqual(['PlayerDetails', 'Report']);
    expect((await getEncounterDeaths(CODE, ENCOUNTER)).deaths).toHaveLength(2);
    expect(drain()).not.toContain('Report');
  });

  it('keeps the last good snapshot when a fresh report is inaccessible', async () => {
    const good = await getReportMeta(CODE);
    drain();
    fault = on('Report', NO_REPORT);
    await expect(getEncounterCooldowns(CODE, ENCOUNTER, { fresh: true }))
      .rejects.toThrow(`Report not found or not accessible: ${CODE}`);
    expect(drain()).toEqual(['Report']);
    fault = none;
    expect(await getReportMeta(CODE)).toEqual(good);
    expect(drain()).toEqual([]);
  });

  it.each([
    ['missing fights', { fights: null }],
    ['null fight', { fights: [null] }],
    ['missing roster', { masterData: null }],
    ['null actor', { masterData: { actors: [null] } }],
    ['null ability', { masterData: { actors: [], abilities: [null] } }],
  ])('retries a malformed report with %s', async (_, change) => {
    fault = on('Report', { reportData: { report: { ...damage.report, ...change } } });
    await expect(getDamageMechanics(damage.code, damage.encounterID)).rejects.toThrow(/incomplete report/);
    expect(drain()).toEqual(['Report']);
    fault = none;
    expect((await getDamageMechanics(damage.code, damage.encounterID)).mechanics.length).toBeGreaterThan(0);
    expect(count(drain(), 'Report')).toBe(1);
  });
});

describe('reports with both raid pulls and a keystone run', () => {
  const run = keystones.fights.find((f) => f.id === 2)!;
  const affix = { id: 9, name: 'Tyrannical', icon: 'affix' };
  beforeEach(() => {
    fault = ({ label, vars }) => {
      if (label === 'Affixes') return { gameData: { affixes: [{ ...affix, icon: 'affix.jpg' }] } };
      if (label !== 'Report') return;
      const raid = vars.code === damage.code ? damage.report : deathReport;
      return { reportData: { report: {
        ...raid, code: vars.code, revision: 1, segments: 1, fights: [run, ...raid.fights],
      } } };
    };
  });

  it('skips affixes for damage and deaths while keeping report and encounter player scopes', async () => {
    await getDamageMechanics(damage.code, damage.encounterID);
    expect(drain()).toEqual(['DamageAbilities', 'Report']);
    await getDamageTimeline(damage.code, damage.encounterID, [HEAVENS_GLAIVES]);
    await getEncounterDeaths(CODE, ENCOUNTER);
    await getDeathDetail(CODE, ENCOUNTER, KEY_37);
    expect(calls.filter((c) => c.label === 'PlayerDetails').map((c) => c.vars.fightIDs))
      .toEqual([[run.id, 4, 5], [4, 5], [run.id, 37, 39], [37, 39]]);
    expect(drain()).not.toContain('Affixes');
    // The full report can reuse the same snapshot and player details.
    expect((await getReportMeta(CODE)).affixes).toEqual([affix]);
    expect(drain()).toEqual(['Affixes']);
  });

  it('keeps affix names and icons on the overview, full report and embedded cooldown report', async () => {
    const overview = await (await app.request(`/api/reports/${CODE}?overview=1`)).json();
    expect(overview.affixes).toEqual([affix]);
    expect(drain()).toEqual(['Affixes', 'Report']);
    const report = await (await app.request(`/api/reports/${CODE}`)).json();
    expect(report.affixes).toEqual([affix]);
    expect(report.snapshot).toEqual(expect.any(String));
    expect(report.snapshot).toEqual(overview.snapshot);
    const cooldowns = await getEncounterCooldowns(CODE, ENCOUNTER, { includeReport: true });
    expect(cooldowns.report).toEqual(report);
  });
});

describe('optional raid player details', () => {
  const timeline = (fresh = false) => getDamageTimeline(damage.code, damage.encounterID, [HEAVENS_GLAIVES], { fresh });
  const player = (result: Awaited<ReturnType<typeof timeline>>) =>
    result.pulls.find((p) => p.pullId === 5)!.players.find((p) => p.actorId === 15)!;

  it('uses one fresh playerDetails response when raid and report have the exact same fights', async () => {
    for (const read of [
      () => timeline(true),
      () => getEncounterDeaths(CODE, ENCOUNTER, { fresh: true }),
      () => getEncounterCooldowns(CODE, ENCOUNTER, { fresh: true }),
    ]) {
      await read();
      expect(count(drain(), 'PlayerDetails')).toBe(1);
    }
  });

  it.each([
    ['null report', NO_REPORT],
    ['null details', { reportData: { report: { playerDetails: null } } }],
    ['null player', { reportData: { report: { playerDetails: { data: { playerDetails: { dps: [null] } } } } } }],
  ])('keeps marks on a %s and retries only the player data', async (_, bad) => {
    const good = await baseline(() => timeline());
    expect(player(good).role).toBe('dps');
    fault = on('PlayerDetails', bad);
    const partial = await timeline();
    expect(player(partial).role).toBeUndefined();
    expect(player(partial).marks).toEqual(player(good).marks);
    expect(count(drain(), 'PlayerDetails')).toBe(1);
    fault = none;
    expect(await timeline()).toEqual(good);
    expect(drain()).toEqual(['PlayerDetails']);
    await timeline();
    expect(drain()).toEqual([]);
  });

  it('repairs a previously cached null role response and preserves it through a failed refresh', async () => {
    const good = await timeline();
    const vars = calls.find((c) => c.label === 'PlayerDetails')!.vars;
    fault = on('PlayerDetails', NO_REPORT);
    await wclRequest(PLAYER_DETAILS_QUERY, vars, { refresh: true });
    drain();
    fault = none;
    expect(await timeline()).toEqual(good);
    expect(drain()).toEqual(['PlayerDetails']);
    fault = on('PlayerDetails', NO_REPORT);
    expect(player(await timeline(true)).role).toBeUndefined();
    drain();
    fault = none;
    expect(await timeline()).toEqual(good);
    expect(drain()).toEqual([]);
  });

  it('repairs the encounter roles independently of report-wide specs when fight lists differ', async () => {
    const report = { ...damage.report, fights: [...damage.report.fights, p37.fight] };
    const changedReport = on('Report', { reportData: { report: { code: damage.code, ...report } } });
    fault = (c) => c.label === 'PlayerDetails' && c.vars.fightIDs.length === 2 ? NO_REPORT : changedReport(c);
    expect(player(await timeline()).role).toBeUndefined();
    expect(calls.filter((c) => c.label === 'PlayerDetails').map((c) => c.vars.fightIDs))
      .toEqual([[4, 5, 37], [4, 5]]);
    drain();
    fault = none;
    expect(player(await timeline()).role).toBe('dps');
    expect(calls.map((c) => [c.label, c.vars.fightIDs])).toEqual([['PlayerDetails', [4, 5]]]);
  });
});

describe('cooldown timeline', () => {
  const cooldowns = (fresh = false) => getEncounterCooldowns(CODE, ENCOUNTER, { fresh });

  it.each([
    ['a Casts page with no report', 'Events:Casts', NO_REPORT, /incomplete events page/],
    ['a Deaths page with no events list', 'Events:Deaths', NO_EVENTS_LIST, /incomplete events page/],
    ['a null death event', 'Events:Deaths', page([null]), /invalid event/],
    ['a cast without a timestamp', 'Events:Casts', page([{ type: 'cast' }]), /invalid event/],
    ['a Boss row page with no report', 'EnemyCasts', NO_REPORT, /incomplete events page/],
    ['a Casts page without its cursor', 'Events:Casts', NO_CURSOR, /incomplete events page/],
    ['a Deaths page whose cursor stands still', 'Events:Deaths', STALLED, /stopped advancing/],
    ['a Boss row page whose cursor stands still', 'EnemyCasts', STALLED, /stopped advancing/],
  ])('%s fails the read once, and a plain retry pays only for that page', async (_, label, bad, message) => {
    const good = await baseline(() => cooldowns());

    fault = on(label, bad);
    await expect(cooldowns()).rejects.toThrow(message);
    expect(count(drain(), label)).toBe(1);

    fault = none;
    expect(await cooldowns()).toEqual(good);
    expect(drain()).toEqual([label]);
    await cooldowns();
    expect(drain()).toEqual([]);
  });

  it('a stalled cursor on a fresh read costs one call, not a page loop', async () => {
    fault = on('Events:Casts', STALLED);
    await expect(cooldowns(true)).rejects.toThrow(/stopped advancing/);
    expect(count(drain(), 'Events:Casts')).toBe(1);
  });

  it('a stream that breaks on its second page keeps the first and retries only the second', async () => {
    const mid = START + 1000;
    const split: Fault = (c) => (c.label === 'Events:Casts' && c.vars.start < mid ? page([], mid) : undefined);
    fault = (c) => split(c) ?? on('Events:Casts', NO_REPORT)(c);
    await expect(cooldowns()).rejects.toThrow(/incomplete events page/);
    drain();

    fault = split;
    await cooldowns();
    expect(calls.map((c) => [c.label, c.vars.start])).toEqual([['Events:Casts', mid]]);
    drain();
    await cooldowns();
    expect(drain()).toEqual([]);
  });

  it('callers sharing a bad flight fail on one upstream call, and the next caller fetches anew', async () => {
    fault = on('Events:Casts', NO_REPORT);
    const settled = await Promise.allSettled([cooldowns(), cooldowns()]);
    expect(settled.map((r) => r.status)).toEqual(['rejected', 'rejected']);
    expect(count(drain(), 'Events:Casts')).toBe(1);

    fault = none;
    await cooldowns();
    expect(drain()).toEqual(['Events:Casts']);
  });

  it('a failed fresh refresh leaves the cached pages intact', async () => {
    const before = await cooldowns();
    drain();

    fault = (c) => on('Events:Casts', NO_REPORT)(c) ?? on('EnemyCasts', STALLED)(c);
    await expect(cooldowns(true)).rejects.toThrow();
    drain();

    fault = none;
    expect(await cooldowns()).toEqual(before);
    expect(drain()).toEqual([]);
  });

  it('refetches a bad page a lenient reader cached, once', async () => {
    const before = await cooldowns();
    drain();
    // The lenient default (dungeon, Compare, summaries) still swallows a bad page and caches it.
    fault = on('Events:Casts', NO_REPORT);
    const filter = trackedCastFilter(loadAbilityMap());
    expect(await fetchEvents(CODE, FIGHT_IDS, START, END, 'Casts', filter, true)).toEqual([]);
    drain();

    fault = none;
    expect(await cooldowns()).toEqual(before);
    expect(drain()).toEqual(['Events:Casts']);
    await cooldowns();
    expect(drain()).toEqual([]);
  });

  it('answers a plain HTTP retry once WCL recovers', async () => {
    const url = `http://localhost/api/reports/${CODE}/encounters/${ENCOUNTER}/cooldowns`;
    fault = on('EnemyCasts', NO_REPORT);
    const failed = await app.request(url);
    expect(failed.status).toBe(502);
    expect(((await failed.json()) as { error: string }).error).toMatch(/incomplete events page/);

    fault = none;
    expect((await app.request(url)).status).toBe(200);
  });
});

describe('deaths', () => {
  const list = (fresh = false) => getEncounterDeaths(CODE, ENCOUNTER, { fresh });

  it.each([
    ['null table', NO_TABLE],
    ['null death', table(null)],
    ['missing timestamp', table({ ...p39.entry, timestamp: null })],
    ['null embedded event', table({ ...p39.entry, events: [null] })],
    ['null damage source', table({ ...p39.entry, damage: { sources: [null] } })],
  ])('a %s fails the list, and a retry pays only for that pull', async (_, bad) => {
    const good = await baseline(() => list());

    fault = (c) => (c.label === 'DeathsTable' && c.vars.fightIDs[0] === 39 ? bad : undefined);
    await expect(list()).rejects.toThrow(/death table for fight 39/);
    drain();

    fault = none;
    expect(await list()).toEqual(good);
    expect(drain()).toEqual(['DeathsTable']);
    await list();
    expect(drain()).toEqual([]);
  });

  it.each([
    ['damage page with no report', 'TargetEvents:DamageTaken', NO_REPORT, /incomplete events page/],
    ['buff page has a null event', 'TargetEvents:Buffs', page([null]), /invalid event/],
    ['buff page whose cursor stands still', 'TargetEvents:Buffs', STALLED, /stopped advancing/],
  ])('a detail whose %s fails once, and a retry pays only for that page', async (_, label, bad, message) => {
    const good = await baseline(() => getDeathDetail(CODE, ENCOUNTER, KEY_37));
    await list();
    drain();

    fault = on(label, bad);
    await expect(getDeathDetail(CODE, ENCOUNTER, KEY_37)).rejects.toThrow(message);
    expect(count(drain(), label)).toBe(1);

    fault = none;
    expect(await getDeathDetail(CODE, ENCOUNTER, KEY_37)).toEqual(good);
    expect(drain()).toEqual([label]);
  });

  it('a bad build-data page drops only that evidence, and the next read retries it alone', async () => {
    fault = on('Events:CombatantInfo', NO_REPORT);
    expect((await list()).deaths).toHaveLength(2);
    drain();

    fault = none;
    await list();
    expect(drain()).toEqual(['Events:CombatantInfo']);
    await list();
    expect(drain()).toEqual([]);
  });

  it('a failed fresh refresh leaves the cached tables and casts intact', async () => {
    const before = await list();
    drain();

    fault = (c) => on('DeathsTable', NO_TABLE)(c) ?? on('Events:Casts', NO_REPORT)(c);
    await expect(list(true)).rejects.toThrow();
    drain();

    fault = none;
    expect(await list()).toEqual(before);
    expect(drain()).toEqual([]);
  });
});

describe('damage taken', () => {
  const mechanics = (fresh = false) => getDamageMechanics(damage.code, damage.encounterID, { fresh });
  const timeline = () => getDamageTimeline(damage.code, damage.encounterID, [HEAVENS_GLAIVES]);

  it.each([
    ['null ability table', NO_TABLE],
    ['null mechanic', table(null)],
    ['missing total', table({ guid: HEAVENS_GLAIVES })],
  ])('a %s fails the picker, and a retry pays only for the table', async (_, bad) => {
    const good = await baseline(() => mechanics());

    fault = on('DamageAbilities', bad);
    await expect(mechanics()).rejects.toThrow(/damage ability table/);
    drain();

    fault = none;
    expect(await mechanics()).toEqual(good);
    expect(drain()).toEqual(['DamageAbilities']);
    await mechanics();
    expect(drain()).toEqual([]);
  });

  it('a damage-hit page with no report fails the marks, and a retry pays only for that page', async () => {
    const good = await baseline(timeline);

    fault = on('ReviewEvents', NO_REPORT);
    await expect(timeline()).rejects.toThrow(/incomplete events page/);
    drain();

    fault = none;
    expect(await timeline()).toEqual(good);
    expect(drain()).toEqual(['ReviewEvents']);
    await timeline();
    expect(drain()).toEqual([]);
  });

  it('keeps raw pages and joins ticks across a failed continuation on retry', async () => {
    const sky = 1249797;
    const read = () => getDamageTimeline(damage.code, damage.encounterID, [sky, HEAVENS_GLAIVES]);
    const earlier = damage.damageEvents.find((e) => e.fight === 4 && e.abilityGameID === sky)!;
    const [a, b, c, lethal] = damage.damageEvents.filter((e) => e.abilityGameID === HEAVENS_GLAIVES);
    // Vary the captured volley to force a tick across the page break and a second source instance.
    const first = page([earlier, { ...a, sourceInstance: 1 }], a!.timestamp + 1);
    const original = structuredClone(first);
    const last = page([
      { ...b, sourceInstance: 1, tick: true },
      { ...c, sourceInstance: 2, tick: true, resourceActor: 1 },
      lethal,
    ]);
    let broken = true;
    fault = on('ReviewEvents', ({ vars }: Call) => {
      if (vars.start <= a!.timestamp) return first;
      if (vars.start < b!.timestamp) return page([], b!.timestamp);
      return broken ? page([null]) : last;
    });

    await expect(read()).rejects.toThrow(/invalid event/);
    const firstVars = calls.find((c) => c.label === 'ReviewEvents')!.vars;
    expect(first).toEqual(original);
    expect(await wclRequest(REVIEW_EVENTS_QUERY, firstVars)).toEqual(original);
    drain();

    broken = false;
    const result = await read();
    expect(calls.map((c) => [c.label, c.vars.start])).toEqual([['ReviewEvents', b!.timestamp]]);
    expect(result.pulls[0]!.players.flatMap((p) => p.marks)).toMatchObject([{ amount: earlier.amount }]);
    expect(result.pulls[1]!.players.flatMap((p) => p.marks)).toMatchObject([
      { hitCount: 2, durationMs: 44, amount: 274369, unmitigatedAmount: 337068, absorbed: 36058, hpPctMax: 0.504 },
      { hitCount: 1, amount: 139692, hpPctMax: undefined },
      { hitCount: 1, overkill: 31679, deathOffsetMs: 56643 },
    ]);
    drain();
    expect(await read()).toEqual(result);
    expect(drain()).toEqual([]);
  });

  it('a failed fresh refresh leaves the cached table intact', async () => {
    const before = await mechanics();
    drain();

    fault = on('DamageAbilities', NO_TABLE);
    await expect(mechanics(true)).rejects.toThrow('Missing damage ability table');
    drain();

    fault = none;
    expect(await mechanics()).toEqual(before);
    expect(drain()).toEqual([]);
  });
});
