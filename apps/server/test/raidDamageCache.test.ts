import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { WclEvent } from '@raid/core';
import fixture from './fixtures/raid/damage-cache.json';
import dungeonReport from './fixtures/wcl/report-query.json';

// The real wclRequest, SQLite cache and Damage taken services, on sanitized Midnight Falls captures
// (pulls 4 and 5). Only the network edge is replaced. The fake answers like WCL: it applies the
// ability and source/target scope in the filterExpression and strips per-hit resources unless the
// query asks for them, so a service that drops a clause or a flag gets different data back.

const { requestMock } = vi.hoisted(() => ({ requestMock: vi.fn() }));
vi.mock('graphql-request', () => ({ GraphQLClient: class { request = requestMock; } }));
vi.mock('../src/wcl/auth.js', () => ({ getAccessToken: vi.fn(async () => 'test-token'), verifyAuth: vi.fn() }));

const cache = await import('../src/cache/db.js');
const { clearCache } = cache;
const { app } = await import('../src/index.js');
const { getDamageMechanics, getDamageTimeline } = await import('../src/services/damageTaken.js');
const { getReportSnapshot } = await import('../src/services/report.js');

const CODE = fixture.code;
const ENCOUNTER = fixture.encounterID;
const HEAVENS_GLAIVES = 1254076;
const HEAVENS_GLAIVES_CAST = 1253915;
const SHATTERED_SKY = 1249797;
const DARK_RUNE = 1249594;
const FEL_ARMOR = 387846; // player self-damage, in the unscoped table and events only
const BLESSING_OF_DAWN = 210380;
const PLAYERS = new Set(fixture.report.masterData.actors.filter((a) => a.type === 'Player').map((a) => a.id));
const isMiss = (e: { amount?: number; absorbed?: number; overkill?: number }) =>
  !e.amount && !e.absorbed && !e.overkill;

type Call = { kind: string; query: string; vars: Record<string, any> };
const calls: Call[] = [];
/** Moves the whole-report Heaven's Glaives total, so a re-fetch is visible in the payload. */
let tableTotal = 0;
/** Replaces the table's own name for Heaven's Glaives; masterData still carries the current one. */
let tableName: string | undefined;
/** Replaces the captured report for tests with different fights or revisions. */
let reportOverride: Record<string, unknown> | undefined;
/** When set, enemy-cast responses wait for it, so a test can hold the boss query open. */
let holdCasts: Promise<void> | undefined;
/** The same for the selected mechanics' hits. */
let holdHits: Promise<void> | undefined;

const scopedFilter = (f: string) =>
  f.includes("target.type = 'player'") && f.includes("source.disposition = 'enemy'") && f.includes("source.name = 'Environment'");

function kindOf(query: string, vars: Record<string, any>): string {
  const op = /query\s+(\w+)/.exec(query)![1]!;
  if (op === 'Report' || op === 'PlayerDetails' || op === 'EnemyCasts') return op;
  if (/\btable\(/.test(query)) return 'DamageTable';
  if (op === 'Events' && vars.dataType === 'Deaths') return 'Deaths';
  // The marks query is whichever events query carries the ability scope and per-hit resources.
  if (/ability\.id in \(/.test(vars.filter ?? '') && /includeResources:\s*true/.test(query)) return 'DamageHits';
  return `unmocked ${op}`;
}

const page = (data: unknown[]) => ({ reportData: { report: { events: { data, nextPageTimestamp: null } } } });

function respond(kind: string, query: string, v: Record<string, any>): unknown {
  switch (kind) {
    case 'Report':
      return { reportData: { report: { ...(reportOverride ?? fixture.report), code: v.code } } };
    case 'PlayerDetails':
      return { reportData: { report: { playerDetails: { data: { playerDetails: fixture.playerDetails } } } } };
    case 'DamageTable': {
      // viewBy Ability, DamageTaken: one row per damage effect for the whole report.
      expect(query).toMatch(/dataType:\s*DamageTaken/);
      expect(query).toMatch(/viewBy:\s*Ability/);
      const rows = scopedFilter(v.filter ?? '') ? fixture.tables.scoped : fixture.tables.unscoped;
      const entries = rows.map((r) => (r.guid === HEAVENS_GLAIVES
        ? { ...r, total: tableTotal || r.total, name: tableName ?? r.name }
        : r));
      return { reportData: { report: { table: { data: { entries } } } } };
    }
    case 'EnemyCasts': {
      const ids = idsIn(v.filter);
      return page(fixture.casts.filter((e) => v.fightIDs.includes(e.fight) && (!ids || ids.has(e.abilityGameID))));
    }
    case 'Deaths':
      return page(fixture.deaths.filter((e) => v.fightIDs.includes(e.fight)));
    case 'DamageHits': {
      const ids = idsIn(v.filter);
      const withResources = /includeResources:\s*true/.test(query);
      const scoped = scopedFilter(v.filter);
      const data = (fixture.damageEvents as WclEvent[])
        .filter((e) => v.fightIDs.includes(e.fight) && e.timestamp >= v.start && e.timestamp <= v.end)
        .filter((e) => !ids || ids.has(e.abilityGameID!))
        // source.disposition = 'enemy' or Environment: a player is never the source
        .filter((e) => !scoped || !PLAYERS.has(e.sourceID!))
        .filter((e) => !scoped || PLAYERS.has(e.targetID!))
        .map((e) => {
          if (withResources) return e;
          const { resourceActor, hitPoints, maxHitPoints, ...rest } = e as WclEvent & Record<string, unknown>;
          return rest;
        });
      return page(data);
    }
    default:
      throw new Error(kind);
  }
}

function idsIn(filter: string | null | undefined): Set<number> | undefined {
  const m = /ability\.id in \(([^)]*)\)/.exec(filter ?? '');
  return m ? new Set(m[1]!.split(',').map((s) => Number(s.trim()))) : undefined;
}

beforeEach(() => {
  clearCache();
  calls.length = 0;
  tableTotal = 0;
  tableName = undefined;
  reportOverride = undefined;
  holdCasts = undefined;
  holdHits = undefined;
  requestMock.mockReset();
  requestMock.mockImplementation(async (query: string, vars: Record<string, any>) => {
    const kind = kindOf(query, vars);
    calls.push({ kind, query, vars });
    if (kind === 'EnemyCasts') await holdCasts;
    if (kind === 'DamageHits') await holdHits;
    return respond(kind, query, vars);
  });
});

/** Upstream calls since the last drain, by kind, sorted for stable comparison. */
function drain(): string[] {
  const out = calls.map((c) => c.kind).sort();
  calls.length = 0;
  return out;
}
const families = (names: string[]) => [...new Set(names)];
const callsOf = (kind: string) => calls.filter((c) => c.kind === kind);

const COLD_MECHANICS = ['DamageTable', 'Report'];
const NEW_FOR_TIMELINE = ['DamageHits', 'Deaths', 'EnemyCasts', 'PlayerDetails'];
const COLD_TIMELINE = [...COLD_MECHANICS, ...NEW_FOR_TIMELINE].sort();

const marksOf = (t: Awaited<ReturnType<typeof getDamageTimeline>>, pullId: number, actorId: number, abilityId: number) =>
  t.pulls.find((p) => p.pullId === pullId)!.players.find((p) => p.actorId === actorId)?.marks
    .filter((m) => m.abilityId === abilityId) ?? [];
const allMarks = (t: Awaited<ReturnType<typeof getDamageTimeline>>) =>
  t.pulls.flatMap((p) => p.players.flatMap((pl) => pl.marks));
const rawHits = (abilityId: number) =>
  (fixture.damageEvents as WclEvent[]).filter((e) => e.abilityGameID === abilityId && !isMiss(e));

describe('mechanic discovery', () => {
  it('reads the encounter-wide ability table under the enemy and Environment to player scope', async () => {
    const { mechanics } = await getDamageMechanics(CODE, ENCOUNTER);
    expect(drain()).toEqual(COLD_MECHANICS);

    // One Report, one table: the whole encounter, every pull, in a single viewBy Ability request.
    const report = fixture.report;
    const [table] = [...requestMock.mock.calls].filter(([q]) => /\btable\(/.test(q)).map(([, v]) => v);
    expect(table).toMatchObject({
      code: CODE,
      fightIDs: [4, 5],
      start: Math.min(...report.fights.map((f) => f.startTime)),
      end: Math.max(...report.fights.map((f) => f.endTime)),
    });
    expect(table.filter).toContain("target.type = 'player'");
    expect(table.filter).toContain("source.disposition = 'enemy'");
    expect(table.filter).toContain("source.name = 'Environment'");

    const ids = mechanics.map((m) => m.abilityId);
    // Player self-damage lives only in the unscoped table.
    expect(ids).not.toContain(FEL_ARMOR);
    expect(ids).not.toContain(BLESSING_OF_DAWN);
    // A row of zero damage (Melee, Chi Wave, Eclipsed) is not a mechanic.
    expect(mechanics.every((m) => m.total > 0)).toBe(true);
    // Environment sources (Radiance, Abyssal Pool) stay in.
    expect(mechanics.map((m) => m.name)).toEqual(expect.arrayContaining(['Radiance', 'Abyssal Pool']));
    expect(ids[0]).toBe(SHATTERED_SKY);
    expect([...mechanics].sort((a, b) => b.total - a.total || a.abilityId - b.abilityId)).toEqual(mechanics);
    expect(new Set(ids).size).toBe(ids.length);
  });

  it('flags the cast’s damage effect by name and carries no head-count the table cannot know', async () => {
    const { mechanics } = await getDamageMechanics(CODE, ENCOUNTER);
    const byId = new Map(mechanics.map((m) => [m.abilityId, m]));
    // The cast is 1253915; the table row is the 1254076 damage effect with the same name.
    expect(byId.has(HEAVENS_GLAIVES_CAST)).toBe(false);
    expect(byId.get(HEAVENS_GLAIVES)).toMatchObject({ name: "Heaven's Glaives", marquee: true });
    expect(byId.get(DARK_RUNE)?.marquee).toBe(true);
    // The table lists only each ability's top targets, so only events can say how many were hit.
    expect(mechanics.every((m) => m.victimCount === undefined)).toBe(true);
  });

  it('names and icons mechanics from current masterData, not from the table', async () => {
    tableName = "Heaven's Glaive (old table name)";
    const { mechanics } = await getDamageMechanics(CODE, ENCOUNTER);
    expect(mechanics.find((m) => m.abilityId === HEAVENS_GLAIVES)).toMatchObject({
      name: "Heaven's Glaives",
      icon: 'inv_glaive_1h_darknaaru_d_01',
    });
  });

  it('rejects an unknown encounter before spending points on players or damage', async () => {
    await expect(getDamageMechanics(CODE, 999999)).rejects.toThrow(`Encounter 999999 not found in report ${CODE}`);
    expect(drain()).toEqual(['Report']);
  });

  it('scopes the picker to the requested difficulty, defaulting to the highest', async () => {
    const [first, second] = fixture.report.fights;
    reportOverride = { ...fixture.report, fights: [{ ...first, difficulty: 4 }, second] };
    await getDamageMechanics(CODE, ENCOUNTER);
    await getDamageMechanics(CODE, ENCOUNTER, { difficulty: 4 });
    expect(callsOf('DamageTable').map((c) => c.vars.fightIDs)).toEqual([[5], [4]]);
    expect(drain()).toEqual(['DamageTable', 'DamageTable', 'Report']);
    await expect(getDamageMechanics(CODE, ENCOUNTER, { difficulty: 3 }))
      .rejects.toThrow(`Encounter ${ENCOUNTER} not found in report ${CODE}`);
    expect(drain()).toEqual([]);
  });
});

describe('marks for a selected mechanic', () => {
  it('plots each Heaven’s Glaives impact from the events, with the victim’s own max HP', async () => {
    const timeline = await getDamageTimeline(CODE, ENCOUNTER, [HEAVENS_GLAIVES]);
    expect(drain()).toEqual(COLD_TIMELINE);

    const glaives = marksOf(timeline, 5, 15, HEAVENS_GLAIVES);
    expect(glaives.map((m) => [m.offsetMs, m.hitCount])).toEqual([[56299, 1], [56343, 1], [56513, 1], [56626, 1]]);
    expect(glaives.map((m) => m.hpPctMax)).toEqual([0.2474, 0.2566, 0.2566, 0.1984]);
    expect(glaives.map((m) => m.deathOffsetMs)).toEqual([undefined, undefined, undefined, 56643]);
    expect(glaives[0]).toMatchObject({ sourceId: 63, abilityName: "Heaven's Glaives", icon: 'inv_glaive_1h_darknaaru_d_01' });
    expect(allMarks(timeline).every((m) => m.abilityId === HEAVENS_GLAIVES)).toBe(true);

    // Nothing is invented for a pull or player the events never touched.
    expect(timeline.pulls.find((p) => p.pullId === 4)!.players.flatMap((p) => p.marks)).toEqual([]);
    expect(allMarks(timeline)).toHaveLength(4);
    const hits = rawHits(HEAVENS_GLAIVES);
    expect(allMarks(timeline).reduce((s, m) => s + m.amount, 0)).toBe(hits.reduce((s, e) => s + (e.amount ?? 0), 0));
  });

  it('asks WCL for exactly the selected ids, scoped, with per-hit resources', async () => {
    await getDamageTimeline(CODE, ENCOUNTER, [HEAVENS_GLAIVES]);
    const [hits] = callsOf('DamageHits');
    expect(callsOf('DamageHits')).toHaveLength(1);
    expect(hits!.query).toMatch(/includeResources:\s*true/);
    expect(hits!.vars.fightIDs).toEqual([4, 5]);
    expect(hits!.vars.filter).toContain("target.type = 'player'");
    expect(hits!.vars.filter).toContain("source.disposition = 'enemy'");
    expect(hits!.vars.filter).toContain("source.name = 'Environment'");
    expect(idsIn(hits!.vars.filter)).toEqual(new Set([HEAVENS_GLAIVES]));
  });

  it('takes the head-count of a selected mechanic from events only, and leaves the rest unknown', async () => {
    const timeline = await getDamageTimeline(CODE, ENCOUNTER, [HEAVENS_GLAIVES, SHATTERED_SKY]);
    const count = (id: number) => timeline.mechanics.find((m) => m.abilityId === id)?.victimCount;
    expect(count(HEAVENS_GLAIVES)).toBe(1);
    // Three victims on pull 5 plus two on pull 4: the table's top-five cap could not say this.
    expect(count(SHATTERED_SKY)).toBe(5);
    expect(count(DARK_RUNE)).toBeUndefined();
    expect(timeline.mechanics.filter((m) => m.victimCount != null).map((m) => m.abilityId).sort())
      .toEqual([HEAVENS_GLAIVES, SHATTERED_SKY].sort());
  });

  it('conserves every real hit of a selected sustained mechanic', async () => {
    const timeline = await getDamageTimeline(CODE, ENCOUNTER, [SHATTERED_SKY]);
    const hits = rawHits(SHATTERED_SKY);
    const marks = allMarks(timeline);
    expect(marks.reduce((s, m) => s + m.hitCount, 0)).toBe(hits.length);
    expect(marks.reduce((s, m) => s + m.amount, 0)).toBe(hits.reduce((s, e) => s + (e.amount ?? 0), 0));
    expect(marks.length).toBeLessThan(hits.length / 5);
  });

  it('drops ids the table does not list, and skips the hits query when nothing is left', async () => {
    const partial = await getDamageTimeline(CODE, ENCOUNTER, [HEAVENS_GLAIVES, FEL_ARMOR, BLESSING_OF_DAWN, 999999]);
    expect(idsIn(callsOf('DamageHits')[0]!.vars.filter)).toEqual(new Set([HEAVENS_GLAIVES]));
    expect(allMarks(partial).every((m) => m.abilityId === HEAVENS_GLAIVES)).toBe(true);
    drain();

    const none = await getDamageTimeline(CODE, ENCOUNTER, [FEL_ARMOR, 999999]);
    expect(drain()).toEqual([]);
    expect(allMarks(none)).toEqual([]);
    expect(none.mechanics.length).toBeGreaterThan(0);
  });

  it('reads the boss row and deaths from the same pulls', async () => {
    const timeline = await getDamageTimeline(CODE, ENCOUNTER, [HEAVENS_GLAIVES]);
    const casts = (pullId: number) => timeline.pulls.find((p) => p.pullId === pullId)!.bossUses
      .filter((u) => u.abilityId === HEAVENS_GLAIVES_CAST).map((u) => [u.abilityName, u.offsetMs]);
    expect(casts(4)).toEqual([["Heaven's Glaives", 29010]]);
    expect(casts(5)).toEqual([["Heaven's Glaives", 28996], ["Heaven's Glaives", 90997]]);
    const pull5 = timeline.pulls.find((p) => p.pullId === 5)!;
    expect(pull5.players.find((p) => p.actorId === 15)).toMatchObject({ role: 'dps', deaths: [56643, 89589] });
  });
});

describe('query reuse', () => {
  it('reuses the picker table and loads player details only for the timeline', async () => {
    const picker = await getDamageMechanics(CODE, ENCOUNTER);
    expect(drain()).toEqual(COLD_MECHANICS);
    const timeline = await getDamageTimeline(CODE, ENCOUNTER, [HEAVENS_GLAIVES]);
    expect(drain()).toEqual(NEW_FOR_TIMELINE);
    expect(timeline.mechanics.map(({ victimCount, ...m }) => m)).toEqual(picker.mechanics);
    expect(timeline.pulls.find((p) => p.pullId === 5)!.players.find((p) => p.actorId === 15))
      .toMatchObject({ role: 'dps', spec: 'Demonology' });
    await getDamageMechanics(CODE, ENCOUNTER);
    expect(drain()).toEqual([]);
  });

  it('reloads the picker table after a corrected report with unchanged pull IDs and times', async () => {
    reportOverride = { ...fixture.report, revision: 1, segments: 1 };
    await getDamageMechanics(CODE, ENCOUNTER);
    reportOverride = { ...reportOverride, revision: 2 };
    await getReportSnapshot(CODE, { fresh: true });
    drain();

    tableTotal = 42;
    const picker = await getDamageMechanics(CODE, ENCOUNTER);
    expect(drain()).toEqual(['DamageTable']);
    expect(picker.mechanics.find((m) => m.abilityId === HEAVENS_GLAIVES)?.total).toBe(42);
  });

  it('serves repeat reads from SQLite with no upstream call and identical payloads', async () => {
    const mechanics = await getDamageMechanics(CODE, ENCOUNTER);
    const timeline = await getDamageTimeline(CODE, ENCOUNTER, [HEAVENS_GLAIVES, SHATTERED_SKY]);
    drain();

    expect(await getDamageMechanics(CODE, ENCOUNTER)).toEqual(mechanics);
    expect(await getDamageTimeline(CODE, ENCOUNTER, [HEAVENS_GLAIVES, SHATTERED_SKY])).toEqual(timeline);
    expect(drain()).toEqual([]);
  });

  it('treats an equivalent selection as the same request', async () => {
    const first = await getDamageTimeline(CODE, ENCOUNTER, [HEAVENS_GLAIVES, SHATTERED_SKY]);
    drain();

    // Reordered, repeated, and padded with ids the table never lists.
    const same = await getDamageTimeline(CODE, ENCOUNTER, [FEL_ARMOR, SHATTERED_SKY, HEAVENS_GLAIVES, SHATTERED_SKY, 999999]);
    expect(drain()).toEqual([]);
    expect(same).toEqual(first);
  });

  it('writes the ids in one canonical ascending order', async () => {
    await getDamageTimeline(CODE, ENCOUNTER, [HEAVENS_GLAIVES, DARK_RUNE, SHATTERED_SKY]);
    const filter = callsOf('DamageHits')[0]!.vars.filter as string;
    expect(filter).toMatch(new RegExp(`ability\\.id in \\(${DARK_RUNE}, ${SHATTERED_SKY}, ${HEAVENS_GLAIVES}\\)`));
  });

  it('a different selection costs only its own hits query', async () => {
    await getDamageTimeline(CODE, ENCOUNTER, [HEAVENS_GLAIVES]);
    drain();

    const next = await getDamageTimeline(CODE, ENCOUNTER, [SHATTERED_SKY]);
    expect(drain()).toEqual(['DamageHits']);
    expect(allMarks(next).every((m) => m.abilityId === SHATTERED_SKY)).toBe(true);

    // The first selection is still cached: switching back is free.
    await getDamageTimeline(CODE, ENCOUNTER, [HEAVENS_GLAIVES]);
    expect(drain()).toEqual([]);
  });

  it('starts the hits query on the table response, without waiting for the boss query', async () => {
    let release!: () => void;
    holdCasts = new Promise((resolve) => { release = resolve; });
    const pending = getDamageTimeline(CODE, ENCOUNTER, [HEAVENS_GLAIVES]);
    for (let i = 0; i < 50 && !callsOf('DamageHits').length; i++) await new Promise((r) => setTimeout(r, 0));
    const startedWhileBossPending = callsOf('DamageHits').length;
    release();
    const timeline = await pending;
    expect(callsOf('EnemyCasts').length).toBeGreaterThan(0);
    expect(startedWhileBossPending).toBe(1);
    expect(marksOf(timeline, 5, 15, HEAVENS_GLAIVES)).toHaveLength(4);
  });

  it('opens with no selection at the cost of the table and boss row, never a hits query', async () => {
    const empty = await getDamageTimeline(CODE, ENCOUNTER, []);
    expect(families(drain())).not.toContain('DamageHits');
    expect(allMarks(empty)).toEqual([]);
    expect(empty.mechanics.length).toBeGreaterThan(0);
  });
});

describe('fresh=1 bypass', () => {
  it('re-requests every query a fresh timeline uses, then writes through for plain reads', async () => {
    await getDamageTimeline(CODE, ENCOUNTER, [HEAVENS_GLAIVES]);
    drain();

    tableTotal = 123_456_789;
    const fresh = await getDamageTimeline(CODE, ENCOUNTER, [HEAVENS_GLAIVES], { fresh: true });
    expect(families(drain())).toEqual(COLD_TIMELINE);
    expect(fresh.mechanics.find((m) => m.abilityId === HEAVENS_GLAIVES)?.total).toBe(123_456_789);

    const plain = await getDamageTimeline(CODE, ENCOUNTER, [HEAVENS_GLAIVES]);
    expect(drain()).toEqual([]);
    expect(plain).toEqual(fresh);
    expect((await getDamageMechanics(CODE, ENCOUNTER)).mechanics.find((m) => m.abilityId === HEAVENS_GLAIVES)?.total)
      .toBe(123_456_789);
    expect(drain()).toEqual([]);
  });

  it('a fresh picker re-requests its table and the report, then repairs them', async () => {
    await getDamageMechanics(CODE, ENCOUNTER);
    drain();

    tableTotal = 42;
    const fresh = await getDamageMechanics(CODE, ENCOUNTER, { fresh: true });
    expect(drain()).toEqual(COLD_MECHANICS);
    expect(fresh.mechanics.find((m) => m.abilityId === HEAVENS_GLAIVES)?.total).toBe(42);

    await getDamageMechanics(CODE, ENCOUNTER);
    expect(drain()).toEqual([]);
  });

  it('does not bypass the cache for the same request without the flag', async () => {
    await getDamageTimeline(CODE, ENCOUNTER, [HEAVENS_GLAIVES]);
    drain();
    tableTotal = 777; // upstream changed, but nobody asked for fresh
    const stale = await getDamageTimeline(CODE, ENCOUNTER, [HEAVENS_GLAIVES]);
    expect(drain()).toEqual([]);
    expect(stale.mechanics.find((m) => m.abilityId === HEAVENS_GLAIVES)?.total).not.toBe(777);
  });
});

describe('dungeon groups', () => {
  // The real two-run keystone capture. A dungeon group has no Boss row, so neither endpoint may reach
  // for the raid boss discovery, which is an unfiltered enemy-cast query over every pull.
  const first = dungeonReport.fights.find((f) => (f.keystoneLevel ?? 0) > 0)!;
  const DUNGEON = first.encounterID;
  beforeEach(() => {
    reportOverride = {
      ...dungeonReport,
      fights: dungeonReport.fights.filter((f) => f.encounterID === DUNGEON).map((f) => ({ ...f, keystoneAffixes: [] })),
    };
  });

  it('opens the dungeon picker with only the report and damage table', async () => {
    const { mechanics } = await getDamageMechanics(CODE, DUNGEON);
    expect(mechanics.length).toBeGreaterThan(0);
    expect(drain()).toEqual(COLD_MECHANICS);
  });

  it('plots a selection with an empty boss row and no enemy-cast request', async () => {
    const t = await getDamageTimeline(CODE, DUNGEON, [HEAVENS_GLAIVES]);
    expect(callsOf('DamageHits')).toHaveLength(1);
    expect(callsOf('EnemyCasts')).toEqual([]);
    expect(t.pulls.length).toBeGreaterThan(1);
    expect(t.pulls.every((p) => p.bossUses.length === 0)).toBe(true);
  });
});

describe('building a cold mechanic in turns', () => {
  const url = (id: number) => `http://localhost/api/reports/${CODE}/encounters/${ENCOUNTER}/damage-taken?abilities=${id}`;
  const open = async (id: number, init?: RequestInit) => {
    const response = await app.request(new Request(url(id), init));
    return { status: response.status, body: await response.text() };
  };
  const settle = () => new Promise((resolve) => setTimeout(resolve, 60));

  it('answers simultaneous first views and the stored view alike, reading each page from WCL once', async () => {
    const [a, b, c] = await Promise.all([open(SHATTERED_SKY), open(SHATTERED_SKY), open(HEAVENS_GLAIVES)]);
    expect(callsOf('DamageHits')).toHaveLength(2);
    expect(JSON.parse(a.body)).toEqual(await getDamageTimeline(CODE, ENCOUNTER, [SHATTERED_SKY]).then((t) => JSON.parse(JSON.stringify(t))));
    expect(b).toEqual(a);
    drain();
    expect(await open(SHATTERED_SKY)).toEqual(a);
    expect(await open(HEAVENS_GLAIVES)).toEqual(c);
    expect(drain()).toEqual([]);
  });

  it('serves a stored mechanic while another still waits on WCL, even if that caller leaves', async () => {
    const stored = await open(SHATTERED_SKY);
    let answer!: () => void;
    holdHits = new Promise((resolve) => { answer = resolve; });
    const caller = new AbortController();
    const waiting = open(HEAVENS_GLAIVES);
    const leaving = open(HEAVENS_GLAIVES, { signal: caller.signal });
    await settle();
    expect(await open(SHATTERED_SKY)).toEqual(stored);
    caller.abort();
    expect((await leaving).status).toBe(499);
    expect(await open(SHATTERED_SKY)).toEqual(stored);
    answer();
    expect((await waiting).status).toBe(200);
  });

  it('keeps hits the cache could not store instead of paying for them twice', async () => {
    const setCache = cache.setCache;
    const full = vi.spyOn(cache, 'setCache').mockImplementation((key, value, version) => {
      if (!value.includes('"maxHitPoints"')) setCache(key, value, version);
    });
    try {
      const unstored = await open(HEAVENS_GLAIVES);
      expect(callsOf('DamageHits')).toHaveLength(1);
      full.mockRestore();
      expect(await open(HEAVENS_GLAIVES)).toEqual(unstored);
      expect(callsOf('DamageHits')).toHaveLength(2);
    } finally {
      full.mockRestore();
    }
  });
});
