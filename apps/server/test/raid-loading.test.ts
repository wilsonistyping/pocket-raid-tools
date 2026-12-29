import { Duplex } from 'node:stream';
import { brotliDecompressSync, createBrotliDecompress, createGunzip, gunzipSync, gzipSync } from 'node:zlib';
import { Hono } from 'hono';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { GraphQLError } from 'graphql';
import type { EncounterCooldownTimeline } from '@raid/core';
import { compressAnalysis } from '../src/timelineCompression.js';

// Exercise Hono, the WCL request guard and SQLite. Only the network is stubbed.
process.env.PRT_ACCESS_KEY = '';
const { request } = vi.hoisted(() => ({ request: vi.fn() }));
vi.mock('graphql-request', async (original) => ({
  ...await original<typeof import('graphql-request')>(),
  GraphQLClient: class { request = request; },
}));
vi.mock('../src/wcl/auth.js', () => ({ getAccessToken: async () => 'stub', verifyAuth: vi.fn() }));

const { app } = await import('../src/index.js');
const cache = await import('../src/cache/db.js');
const { clearCache, getCache, setCache, loadAbilityMap, upsertAbility } = cache;
const { REPORT_REVALIDATE_MS } = await import('../src/services/report.js');
const { cacheKey } = await import('../src/wcl/client.js');
const { configureUpstream } = await import('../src/wcl/upstream.js');
const { readEventStream } = await import('../src/services/eventPages.js');
const { REPORT_QUERY, EVENTS_QUERY, ENEMY_CASTS_QUERY, PLAYER_DETAILS_QUERY, RAID_EVENTS_QUERY, AFFIXES_QUERY } =
  await import('../src/wcl/queries.js');
const code = 'RAIDFIXTURE00';
const path = '/api/reports/' + code;
const encounter = path + '/encounters/3492/cooldowns?difficulty=5';
let ip = 0;
const get = (url: string, encoding?: string) => app.request(url, {
  headers: {
    'x-forwarded-for': '10.1.1.' + ++ip,
    ...(encoding && { 'Accept-Encoding': encoding, Origin: 'http://localhost:5173' }),
  },
});
async function json(url: string) {
  const res = await get(url);
  const body = await res.json();
  expect(res.status, JSON.stringify(body.error)).toBe(200);
  return body;
}

async function expectEncoding(url: string, accept: string, encoding: string | null) {
  const response = await get(url, accept);
  expect(response.status).toBe(200);
  expect(response.headers.get('content-type')).toContain('application/json');
  expect(response.headers.get('content-encoding')).toBe(encoding);
  const vary = response.headers.get('vary')!.toLowerCase().split(/, */);
  expect(vary).toEqual(expect.arrayContaining(['accept-encoding', 'origin']));
  if (encoding) expect(response.headers.has('content-length')).toBe(false);
  const bytes = Buffer.from(await response.arrayBuffer());
  const data = encoding === 'br' ? brotliDecompressSync(bytes) : encoding === 'gzip' ? gunzipSync(bytes) : bytes;
  const plain = await get(url);
  expect(plain.status).toBe(200);
  expect(plain.headers.has('content-encoding')).toBe(false);
  expect(data).toEqual(Buffer.from(await plain.arrayBuffer()));
}

function fight(id: number, encounterID = 3492) {
  return {
    id, encounterID, difficulty: 5, name: "Ula'tek", startTime: id * 10_000, endTime: id * 10_000 + 5000,
    friendlyPlayers: [7], kill: false, fightPercentage: 25, inProgress: false as boolean | null,
  };
}
let fights: ReturnType<typeof fight>[];
let revision: number;
let segments: number;
let castTime: number;
const keystone = { encounterID: 10658, name: 'Pit of Saron', difficulty: 10, keystoneLevel: 23, keystoneAffixes: [9] };
const affix = { id: 9, name: 'Tyrannical', icon: 'affix' };
type Vars = { fightIDs: number[]; start: number; dataType?: string };
const wrap = (report: unknown) => ({ reportData: { report } });
const page = (data: unknown[] = [], nextPageTimestamp: number | null = null) => ({ data, nextPageTimestamp });
function answer(query: string, vars: Vars) {
  if (query === AFFIXES_QUERY) return { gameData: { affixes: [{ ...affix, icon: 'affix.jpg' }] } };
  if (query === REPORT_QUERY) return wrap({
    code, title: 'Raid', startTime: 1000, endTime: 1000 + fights.at(-1)!.endTime, fights, revision, segments,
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
  const casts = vars.fightIDs.map((fight) => ({
    type: 'cast', fight, sourceID: 7, abilityGameID: 22812,
    timestamp: fights.find((f) => f.id === fight)!.startTime + castTime,
  }));
  if (query === RAID_EVENTS_QUERY) return wrap({ casts: page(casts), deaths: page(), boss: page() });
  if (query === EVENTS_QUERY) return wrap({ events: vars.dataType === 'Casts' ? page(casts) : page() });
  if (query === ENEMY_CASTS_QUERY) return wrap({ events: page() });
  throw new Error('Unexpected query ' + query.slice(0, 45));
}
const calls = (query: string) => request.mock.calls.filter(([q]) => q === query).map(([, vars]) => vars);
// Range counts below follow from the slots, so the live cap can change without touching them.
const SLOTS = 4;

beforeEach(() => {
  configureUpstream({ maxConcurrent: SLOTS });
  clearCache();
  fights = [fight(1, 0), fight(2)];
  revision = segments = 1;
  castTime = 1000;
  request.mockReset().mockImplementation(async (q, vars) => answer(q, vars));
});

// This stands in for the shared metadata poll after its TTL. Do not force the timeline.
async function upload(...extra: ReturnType<typeof fight>[]) {
  fights.push(...extra);
  revision++;
  segments++;
  await json(path + '?fresh=1&overview=1');
  request.mockClear();
}
const eventCalls = () => request.mock.calls
  .filter(([q]) => q === RAID_EVENTS_QUERY || q === EVENTS_QUERY || q === ENEMY_CASTS_QUERY)
  .map(([, vars]) => vars);
const offsets = (tl: EncounterCooldownTimeline) => tl.pulls.map((p) => p.players[0]?.uses[0]?.offsetMs);

// The priority pair, then an hour of older pulls as one 16-minute share for each slot.
const RANGES = 5;
/** Let every request that can start do so. */
const settle = () => new Promise((resolve) => setImmediate(resolve));

// Include a long break. Wall time and pull count both give different partitions from combat time.
function progression(minutes = [8, 6, 6, 8, 12, 10, 4, 6, 2, 2]) {
  let start = 20_000;
  fights = [fight(1, 0), ...minutes.map((duration, i) => {
    const f = { ...fight(i + 2), startTime: start, endTime: start + duration * 60_000 };
    start = f.endTime + (i === 0 ? 45 * 60_000 : 15_000);
    return f;
  })];
}

describe('raid analysis during streamed uploads', () => {
  const deaths = encounter.replace('/cooldowns', '/deaths');
  const damage = encounter.replace('/cooldowns', '/damage-taken');

  // The same raw events are available in both the combined and single-stream queries.
  // Give each pull a distinct timestamp to expose leaks and dropped ranges.
  function analysisAnswer(q: string, v: Vars) {
    if (q.includes('query DeathsTable')) return wrap({ table: { data: { entries: [] } } });
    if (q.includes('query DamageAbilities')) {
      return wrap({ table: { data: { entries: [{ guid: 1298367, name: "Mother's Wrath", total: castTime }] } } });
    }
    if (q.includes('query ReviewEvents')) return wrap({ events: page([{
      type: 'damage', timestamp: fights[1]!.startTime + castTime, amount: castTime,
      fight: 2, sourceID: 23, targetID: 7, abilityGameID: 1298367,
    }]) });
    if (q.includes('query TargetEvents')) return wrap({ events: page() });
    const result = answer(q, v);
    if (q !== RAID_EVENTS_QUERY && q !== ENEMY_CASTS_QUERY && q !== EVENTS_QUERY) return result;
    const times = v.fightIDs.map((fight) => ({
      fight, timestamp: fights.find((f) => f.id === fight)!.startTime + castTime + fight,
    }));
    const boss = page(times.map((e) => ({ ...e, type: 'cast', sourceID: 23, abilityGameID: 1298367 })));
    const markers = page(times.map((e) => ({ ...e, type: 'death', targetID: 7, killerID: 23, killingAbilityGameID: 1298367 })));
    if (q === RAID_EVENTS_QUERY) return wrap({ ...result.reportData.report, deaths: markers, boss });
    if (q === ENEMY_CASTS_QUERY) return wrap({ events: boss });
    if (v.dataType === 'Deaths') return wrap({ events: markers });
    return result;
  }

  const index = cacheKey('raid-events-v1', { code, encounterID: 3492, difficulty: 5 });

  it.each([
    ['deaths', 'first'], ['deaths', 'last'], ['damage', 'first'], ['damage', 'last'],
  ])('shares events with %s when cooldowns start %s and retry a slow affix lookup', async (view, order) => {
    Object.assign(fights[0]!, keystone);
    let release!: () => void;
    const paused = new Promise<void>((resolve) => { release = resolve; });
    request.mockImplementation(async (q, v) => {
      if (q !== AFFIXES_QUERY) return analysisAnswer(q, v);
      if (calls(q).length === 1) throw new Error('Affixes unavailable');
      await paused;
      return answer(q, v);
    });
    expect((await json(path + '?overview=1')).affixes).toBeUndefined();
    const cooldowns = () => json(encounter + '&includeReport=1');
    const analysis = async () => {
      if (view === 'deaths') return json(deaths);
      await json(damage.replace('?', '/mechanics?'));
      return json(damage + '&abilities=1298367');
    };
    const pending = order === 'first' ? [cooldowns(), analysis()] : [analysis(), cooldowns()];
    // Let every other ready request finish while the retry is still pending.
    await new Promise((resolve) => setImmediate(resolve));
    release();
    const results = await Promise.all(pending);
    expect(results[order === 'first' ? 0 : 1].report.affixes).toEqual([affix]);
    expect(calls(AFFIXES_QUERY)).toHaveLength(2);
    expect(calls(EVENTS_QUERY).map((v) => v.dataType).sort())
      .toEqual(view === 'deaths' ? ['Casts', 'CombatantInfo', 'Deaths'] : ['Casts', 'Deaths']);
    expect(calls(ENEMY_CASTS_QUERY)).toHaveLength(1);
    expect(request).toHaveBeenCalledTimes(10);
  });

  it.each([
    { view: 'damage', url: damage + '&abilities=1298367', events: ['Deaths'], boss: 1 },
    { view: 'deaths', url: deaths, events: ['Casts', 'CombatantInfo', 'Deaths'], boss: 0 },
  ])('reads the index once for standalone and cached $view', async ({ url, events, boss }) => {
    progression();
    request.mockImplementation(async (q, v) => analysisAnswer(q, v));
    const reads = vi.spyOn(cache, 'getCache');
    const analyze = async () => {
      reads.mockClear();
      request.mockClear();
      const result = await json(url);
      expect(reads.mock.calls.filter(([key]) => key === index)).toHaveLength(1);
      return result;
    };
    try {
      const standalone = await analyze();
      expect(calls(RAID_EVENTS_QUERY)).toHaveLength(0);
      expect(calls(EVENTS_QUERY).map((v) => v.dataType).sort()).toEqual(events);
      expect(calls(ENEMY_CASTS_QUERY)).toHaveLength(boss);
      await json(encounter);
      expect(await analyze()).toEqual(standalone);
      expect(request).not.toHaveBeenCalled();
    } finally {
      reads.mockRestore();
    }
  });

  it.each([deaths, damage + '&abilities=1298367'])('negotiates compression for %s', async (url) => {
    request.mockImplementation(async (q, v) => analysisAnswer(q, v));
    expect((await get(url, '*;q=0')).status).toBe(406);
    expect(request).not.toHaveBeenCalled();
    await expectEncoding(url, 'br, gzip', 'br');
    await expectEncoding(url, 'br;q=0, *;q=0.5', 'gzip');
    await expectEncoding(url, 'br;q=0, gzip;q=0', null);
  });

  it.each([deaths, damage])('leaves HEAD and validation errors uncompressed for %s', async (url) => {
    request.mockImplementation(async (q, v) => analysisAnswer(q, v));
    const head = await app.request(url, { method: 'HEAD', headers: { 'Accept-Encoding': 'br' } });
    expect(head.status).toBe(200);
    expect(head.body).toBeNull();
    expect(head.headers.has('content-encoding')).toBe(false);
    const error = await get(url.replace('/3492/', '/invalid/'), 'gzip');
    expect(error.status).toBe(400);
    expect(error.headers.has('content-encoding')).toBe(false);
  });

  it('leaves individual death details and the mechanic picker uncompressed', async () => {
    request.mockImplementation(async (q, v) => analysisAnswer(q, v));
    for (const url of [deaths.replace('?', '/2:7:1002?'), damage.replace('?', '/mechanics?')]) {
      const response = await get(url, 'br');
      expect(response.status).toBe(200);
      expect(response.headers.has('content-encoding')).toBe(false);
    }
  });

  it.each(['warm', 'loading'])('reuses the %s split cooldown ranges in both analysis views', async (state) => {
    progression();
    let release!: () => void;
    const paused = new Promise<void>((done) => { release = done; });
    request.mockImplementation(async (q, vars) => {
      if (state === 'loading' && q === RAID_EVENTS_QUERY) await paused;
      return analysisAnswer(q, vars);
    });
    const timeline = json(encounter);
    if (state === 'warm') await timeline;
    else await new Promise((resolve) => setImmediate(resolve));
    const analysis = Promise.all([json(deaths), json(damage)]);
    await new Promise((resolve) => setImmediate(resolve));
    release();
    const [cd, [list, hits]] = await Promise.all([timeline, analysis]);
    expect(cd.pulls).toHaveLength(10);
    expect(list.deaths).toHaveLength(10);
    for (const [i, pull] of hits.pulls.entries()) {
      expect(pull.bossUses).toHaveLength(1);
      expect(pull.bossUses).toEqual(cd.pulls[i].bossUses);
      expect(pull.players[0].deaths).toEqual([castTime + pull.pullId]);
      expect(list.deaths.some((d) => d.key === `${pull.pullId}:7:${castTime + pull.pullId}`)).toBe(true);
    }
    expect(calls(RAID_EVENTS_QUERY)).toHaveLength(RANGES);
    expect(calls(EVENTS_QUERY).map((v) => v.dataType)).toEqual(['CombatantInfo']);
    expect(calls(ENEMY_CASTS_QUERY)).toHaveLength(0);
  });

  it('retries a corrupt index after a failed repair and replays the recovered timeline', async () => {
    request.mockImplementation(async (q, v) => analysisAnswer(q, v));
    const original = await json(encounter);
    const expected = await json(damage);
    setCache(index, '{');
    request.mockImplementation(async (q, v) =>
      q === ENEMY_CASTS_QUERY ? wrap({ events: page([null]) }) : analysisAnswer(q, v));
    const log = vi.spyOn(console, 'error').mockImplementation(() => {});
    try {
      const failed = await get(damage);
      expect(failed.status).toBe(502);
      expect((await failed.json()).error).toMatch(/invalid event/);
      expect(getCache(index)).toBe('{');
    } finally {
      log.mockRestore();
    }
    request.mockReset().mockImplementation(async (q, v) => analysisAnswer(q, v));
    expect(await json(damage)).toEqual(expected);
    expect(eventCalls()).toHaveLength(3);
    request.mockClear();
    expect(await json(encounter)).toEqual(original);
    expect(await json(damage)).toEqual(expected);
    expect(request).not.toHaveBeenCalled();
  });

  it.each(['standalone', 'indexed'])('refreshes %s evidence on a corrected upload with unchanged fights', async (state) => {
    request.mockImplementation(async (q, v) => analysisAnswer(q, v));
    if (state === 'indexed') await json(encounter);
    const marks = damage + '&abilities=1298367';
    const detail = deaths.replace('?', '/2:7:1002?');
    const original = await json(marks);
    expect(original.pulls[0].players[0].marks[0].amount).toBe(1000);
    await json(detail);
    // A re-export corrects the hit and removes the old death. The report metadata poll
    // exposes a new revision with the same segments, report end and pull windows.
    revision++;
    castTime = 2300;
    await json(path + '?fresh=1&overview=1');
    request.mockClear();
    const updated = await json(marks);
    expect(updated.pulls[0].players[0].marks[0].amount).toBe(2300);
    expect(updated.mechanics[0].total).toBe(2300);
    expect(updated.pulls[0].players[0].deaths).toEqual([2302]);
    expect(updated.pulls[0].bossUses[0].offsetMs).toBe(2302);
    expect((await get(detail)).status).toBe(404);
    expect((await json(deaths)).deaths[0].offsetMs).toBe(2302);
    expect(request.mock.calls.filter(([q]) => q.includes('query DeathsTable'))).toHaveLength(1);
    expect(calls(EVENTS_QUERY).filter((v) => v.dataType === 'CombatantInfo')).toHaveLength(1);
    request.mockClear();
    expect(await json(marks)).toEqual(updated);
    await json(deaths);
    expect(request).not.toHaveBeenCalled();
  });

  it('rechecks the victim windows on re-export even if the same death key survives', async () => {
    request.mockImplementation(async (q, v) => {
      if (q.includes('query TargetEvents') && v.dataType === 'Buffs' && revision > 1) {
        return wrap({ events: page([{
          type: 'applybuff', fight: 2, sourceID: 7, targetID: 7, abilityGameID: 22812,
          timestamp: fights[1]!.startTime + 500,
        }]) });
      }
      return analysisAnswer(q, v);
    });
    const detail = deaths.replace('?', '/2:7:1002?');
    const first = await json(detail);
    expect(first.defenses.some((d) => d.state === 'active')).toBe(false);
    revision++;
    await json(path + '?fresh=1&overview=1');
    request.mockClear();
    const updated = await json(detail);
    expect(updated.defenses).toContainEqual(expect.objectContaining({ abilityId: 22812, state: 'active' }));
    expect(request.mock.calls.filter(([q]) => q.includes('query TargetEvents'))).toHaveLength(2);
    request.mockClear();
    expect(await json(detail)).toEqual(updated);
    expect(request).not.toHaveBeenCalled();
  });

  it('keeps finished death tables across appends and reloads the unfinished table', async () => {
    request.mockImplementation(async (q, v) => analysisAnswer(q, v));
    fights.push({ ...fight(3), inProgress: true });
    await json(deaths);
    fights[2]!.inProgress = false;
    await upload(fight(4));
    await json(deaths);
    const tables = request.mock.calls.filter(([q]) => q.includes('query DeathsTable'));
    expect(tables.map(([, v]) => v.fightIDs)).toEqual([[3], [4]]);
  });
});

describe('long raid encounters', () => {
  it('reads the latest two first and shares balanced, disjoint history across viewers', async () => {
    progression([14, 6, 6, 12, 5, 4, 3, 10, 7, 5, 2, 2]);
    let release!: () => void;
    const paused = new Promise<void>((resolve) => { release = resolve; });
    request.mockImplementation(async (q, v) => {
      if (q === RAID_EVENTS_QUERY) await paused;
      return answer(q, v);
    });
    const viewers = Promise.all([json(encounter), json(encounter)]);
    await settle();
    const first = eventCalls().map((v) => v.fightIDs);
    release();
    const [a, b] = await viewers;
    // The older ranges fill the other slots straight away. The rest wait for one to finish.
    expect(first).toEqual([[12, 13], [2, 3], [4, 5], [6, 7, 8]]);
    expect(eventCalls().map((v) => v.fightIDs)).toEqual([...first, [9, 10, 11]]);
    expect(calls(PLAYER_DETAILS_QUERY)).toHaveLength(2);
    for (const v of eventCalls()) {
      expect(v.start).toBe(fights.find((f) => f.id === v.fightIDs[0])!.startTime);
      expect(v.end).toBe(fights.find((f) => f.id === v.fightIDs.at(-1))!.endTime);
      expect(v.castFilter).toContain('22812');
    }
    expect(offsets(a)).toEqual(Array(12).fill(1000));
    expect(a).toEqual(b);
    request.mockClear();
    expect(await json(encounter)).toEqual(a);
    expect(request).not.toHaveBeenCalled();
    const next = fights.at(-1)!.endTime + 10_000;
    await upload({ ...fight(14), startTime: next, endTime: next + 5000 });
    const updated = await json(encounter);
    expect(eventCalls().map((v) => v.fightIDs)).toEqual([[14]]);
    request.mockClear();
    expect(await json(encounter + '&fresh=1')).toEqual(updated);
    expect(eventCalls().map((v) => v.fightIDs)).toEqual(Array(3).fill(fights.slice(1).map((f) => f.id)));
  });

  it('keeps a short encounter together even across a long break', async () => {
    progression([3, 5, 3, 4, 3, 4]);
    expect(offsets(await json(encounter))).toEqual(Array(6).fill(1000));
    expect(eventCalls().map((v) => v.fightIDs)).toEqual(Array(3).fill([2, 3, 4, 5, 6, 7]));
  });

  it('continues a range independently and publishes nothing when a later page fails', async () => {
    progression([10, 10, 10, 10, 2, 2]);
    request.mockImplementation(async (q, v) => {
      if (q === RAID_EVENTS_QUERY && v.fightIDs.includes(2)) {
        return wrap({ casts: page([], 20100), deaths: page(), boss: page() });
      }
      if (q === EVENTS_QUERY && v.start === 20100) throw new Error('connection lost');
      return answer(q, v);
    });
    const log = vi.spyOn(console, 'error').mockImplementation(() => {});
    try {
      expect((await get(encounter)).status).toBe(502);
    } finally {
      log.mockRestore();
    }
    expect(calls(EVENTS_QUERY)).toMatchObject([{ dataType: 'Casts', start: 20100, fightIDs: [2] }]);
    for (const vars of calls(RAID_EVENTS_QUERY)) expect(getCache(cacheKey(RAID_EVENTS_QUERY, vars))).toBeUndefined();
    request.mockReset().mockImplementation(async (q, v) => answer(q, v));
    expect(offsets(await json(encounter))).toEqual(Array(6).fill(1000));
    expect(calls(RAID_EVENTS_QUERY).map((v) => v.fightIDs)).toEqual([[6, 7], [2], [3], [4], [5]]);
  });

  it.each([[2, 11], [8, 17]])('keeps to %i slots, so a second viewer waits for one range and not the whole history', async (slots, ranges) => {
    configureUpstream({ maxConcurrent: slots });
    try {
      progression([...Array(20).fill(8), 2, 2]);
      const start = fights.at(-1)!.endTime + 1000;
      fights.push({ ...fight(50, 3429), startTime: start, endTime: start + 5000 });
      const waiting: (() => void)[] = [];
      const order: number[][] = [];
      request.mockImplementation(async (q, v) => {
        if (q === RAID_EVENTS_QUERY || q === EVENTS_QUERY || q === ENEMY_CASTS_QUERY) {
          order.push(v.fightIDs);
          await new Promise<void>((resolve) => waiting.push(resolve));
        }
        return answer(q, v);
      });
      const long = json(encounter);
      await settle();
      expect(order).toHaveLength(slots);
      expect(order[0]).toEqual([22, 23]);
      const other = json(path + '/encounters/3429/cooldowns?difficulty=5');
      await settle();
      while (!order.some(([id]) => id === 50)) {
        waiting.shift()!();
        await settle();
      }
      expect(order.length).toBeLessThanOrEqual(slots + 3);
      const drain = setInterval(() => waiting.splice(0).forEach((done) => done()), 1);
      await Promise.all([long, other]).finally(() => clearInterval(drain));
      expect(calls(RAID_EVENTS_QUERY)).toHaveLength(ranges);
    } finally {
      configureUpstream();
    }
  });
});

describe('progressive raid timeline', () => {
  const url = encounter + '&stream=1&includeReport=1';

  it.each(['before', 'after'])('shares an issued page with a viewer arriving %s the first viewer leaves', async (when) => {
    progression();
    Object.assign(fights[0]!, keystone);
    const controller = new AbortController();
    let release!: () => void;
    const paused = new Promise<void>((resolve) => { release = resolve; });
    request.mockImplementation(async (q, v) => {
      if (q === AFFIXES_QUERY || q === RAID_EVENTS_QUERY) await paused;
      return answer(q, v);
    });
    const first = app.request(url, { signal: controller.signal });
    await settle();
    expect(eventCalls()).toHaveLength(SLOTS - 1); // the affix read holds the other slot
    let follower = when === 'before' ? get(encounter) : undefined;
    await new Promise((resolve) => setImmediate(resolve));
    controller.abort();
    try {
      expect((await first).status).toBe(499);
      follower ??= get(encounter);
      await new Promise((resolve) => setImmediate(resolve));
    } finally {
      release();
    }
    const response = await follower;
    expect(response.status).toBe(200);
    expect(offsets(await response.json())).toEqual(Array(10).fill(1000));
    expect(calls(AFFIXES_QUERY)).toHaveLength(1);
    expect(eventCalls()).toHaveLength(RANGES);
    request.mockClear();
    expect(offsets(await json(encounter))).toEqual(Array(10).fill(1000));
    expect(request).not.toHaveBeenCalled();
  });

  it.each([false, true])('starts no more ranges after the last viewer leaves (preview shown: %s)', async (shown) => {
    progression();
    const controller = new AbortController();
    let release!: () => void;
    const paused = new Promise<void>((resolve) => { release = resolve; });
    request.mockImplementation(async (q, v) => {
      if (q === RAID_EVENTS_QUERY && !(shown && v.fightIDs.includes(11))) await paused;
      return answer(q, v);
    });
    const response = app.request(url, { signal: controller.signal });
    if (shown) await (await response).body!.getReader().read();
    else await settle();
    const sent = eventCalls().length;
    expect(sent).toBe(shown ? SLOTS + 1 : SLOTS);
    controller.abort();
    await response;
    release();
    await settle();
    expect(eventCalls()).toHaveLength(sent);
    request.mockImplementation(async (q, v) => answer(q, v));
    expect(offsets(await json(encounter))).toEqual(Array(10).fill(1000));
  });

  it('shows the preview first when an older range fails before it, and starts no more ranges', async () => {
    progression();
    let release!: () => void;
    const paused = new Promise<void>((resolve) => { release = resolve; });
    request.mockImplementation(async (q, v) => {
      if (q === RAID_EVENTS_QUERY && v.fightIDs.includes(2)) throw new Error('connection lost');
      if (q === RAID_EVENTS_QUERY) await paused;
      return answer(q, v);
    });
    const response = get(url);
    await settle();
    release();
    const frames = (await (await response).text()).trim().split('\n').map((line) => JSON.parse(line));
    expect(frames.map((f) => f.type)).toEqual(['preview', 'error']);
    expect(eventCalls()).toHaveLength(SLOTS);
  });

  it('stops paging when the last viewer leaves after the preview', async () => {
    progression();
    const controller = new AbortController();
    let release!: () => void;
    const paused = new Promise<void>((resolve) => { release = resolve; });
    request.mockImplementation(async (q, v) => {
      if (q === RAID_EVENTS_QUERY && v.fightIDs.includes(2)) {
        await paused;
        return wrap({ casts: page([], 20100), deaths: page(), boss: page() });
      }
      return answer(q, v);
    });
    const response = await app.request(url, { signal: controller.signal });
    const reader = response.body!.pipeThrough(new TextDecoderStream()).getReader();
    expect(JSON.parse((await reader.read()).value!).type).toBe('preview');
    controller.abort();
    release();
    await reader.cancel();
    await new Promise((resolve) => setImmediate(resolve));
    expect(calls(EVENTS_QUERY)).toEqual([]);
    for (const v of calls(RAID_EVENTS_QUERY)) expect(getCache(cacheKey(RAID_EVENTS_QUERY, v))).toBeUndefined();
  });

  it.each([
    ['deaths', { type: 'death', timestamp: 12, targetID: 7 }],
    ['casts', { type: 'cast', timestamp: 13, fight: 11, abilityGameID: 22812 }],
    ['boss', { type: 'cast', timestamp: 14, fight: 99, sourceID: 8, abilityGameID: 22 }],
  ] as const)('rejects unusable %s rows in a packed range before publishing or caching it', async (key, row) => {
    progression();
    request.mockImplementation(async (q, v) => {
      if (q === RAID_EVENTS_QUERY && v.fightIDs.includes(11)) {
        return wrap({ casts: page(), deaths: page(), boss: page(), [key]: page([row]) });
      }
      return answer(q, v);
    });
    const log = vi.spyOn(console, 'error').mockImplementation(() => {});
    try {
      expect((await get(url)).status).toBe(502);
    } finally {
      log.mockRestore();
    }
    for (const v of eventCalls()) expect(getCache(cacheKey(RAID_EVENTS_QUERY, v))).toBeUndefined();
    request.mockReset().mockImplementation(async (q, v) => answer(q, v));
    expect(offsets(await json(encounter))).toEqual(Array(10).fill(1000));
  });

  it('delivers real rows to early and late viewers before history finishes, then the exact complete timeline', async () => {
    progression();
    Object.assign(fights[0]!, keystone);
    let release!: () => void;
    const paused = new Promise<void>((resolve) => { release = resolve; });
    request.mockImplementation(async (q, v) => {
      if (q === RAID_EVENTS_QUERY && !v.fightIDs.includes(11)) await paused;
      return answer(q, v);
    });
    try {
      const response = await get(url);
      expect(response.headers.get('content-type')).toContain('application/x-ndjson');
      expect(response.headers.get('cache-control')).toContain('no-store');
      const first = response.body!.pipeThrough(new TextDecoderStream()).getReader();
      const { value } = await first.read();
      const { type, timeline: preview } = JSON.parse(value!);
      expect(type).toBe('preview');
      expect(preview.readyPullIds).toEqual([10, 11]);
      expect(preview.pulls[8]).toMatchObject({ pullId: 10, pullNumber: 9 });
      expect(preview.pulls[0].players[0]).toMatchObject({ spec: 'Balance', role: 'healer', uses: [] });
      expect(offsets(preview)).toEqual([...Array(8).fill(undefined), 1000, 1000]);
      const joined = await get(url);
      const second = joined.body!.pipeThrough(new TextDecoderStream()).getReader();
      expect((await second.read()).value).toBe(value);
      const legacy = json(encounter + '&includeReport=1');
      const different = json(url + '&pullId=4');
      await new Promise((resolve) => setImmediate(resolve));
      // No early rows may become cache hits before all groups succeed.
      for (const v of calls(RAID_EVENTS_QUERY)) expect(getCache(cacheKey(RAID_EVENTS_QUERY, v))).toBeUndefined();
      expect(eventCalls()).toHaveLength(SLOTS + 1);
      release();
      const frame = JSON.parse((await first.read()).value!);
      expect(frame.type).toBe('complete');
      expect(frame.timeline).toEqual(await legacy);
      expect(frame.timeline).toEqual(await different);
      expect(JSON.parse((await second.read()).value!)).toEqual(frame);
      expect((await first.read()).done).toBe(true);
      expect(frame.timeline.pulls.slice(-2)).toEqual(preview.pulls.slice(-2));
      const durations = (tl: EncounterCooldownTimeline) => tl.pulls.map((p) => p.durationMs);
      expect(durations(frame.timeline)).toEqual(durations(preview));
      expect(frame.timeline.report.actors[0].spec).toBe('Balance');
      expect(frame.timeline.report.affixes).toEqual([affix]);
      expect(eventCalls()).toHaveLength(RANGES);
      request.mockClear();
      expect(await json(url)).toEqual(frame.timeline);
      expect(request).not.toHaveBeenCalled();
    } finally {
      release();
    }
  });

  it.each(['identity', 'br', 'gzip'])('finishes shared reads after the %s preview client disconnects', async (encoding) => {
    progression();
    let release!: () => void;
    const paused = new Promise<void>((resolve) => { release = resolve; });
    request.mockImplementation(async (q, v) => {
      if (q === RAID_EVENTS_QUERY && !v.fightIDs.includes(11)) await paused;
      return answer(q, v);
    });
    try {
      const viewer = (await get(url, encoding)).body!.getReader();
      expect((await viewer.read()).done).toBe(false);
      const other = json(encounter);
      await viewer.cancel();
      release();
      const full = await other;
      expect(offsets(full)).toEqual(Array(10).fill(1000));
      expect(eventCalls()).toHaveLength(RANGES);
      request.mockClear();
      expect(await json(encounter)).toEqual(full);
      expect(request).not.toHaveBeenCalled();
    } finally {
      release();
    }
  });

  it.each([2, 5, 10, 11])('prioritizes linked fight %i once without changing pull order', async (id) => {
    progression();
    const res = await get(url + '&pullId=' + id);
    const [preview, full] = (await res.text()).trim().split('\n').map((s) => JSON.parse(s));
    expect(preview.timeline.readyPullIds).toContain(id);
    expect(preview.timeline.readyPullIds).toHaveLength(2);
    expect(eventCalls()[0].fightIDs).toContain(id);
    expect(eventCalls().flatMap((v) => v.fightIDs).sort((a, b) => a - b)).toEqual(fights.slice(1).map((f) => f.id));
    expect(full.timeline).toEqual(await json(encounter + '&fresh=1&includeReport=1'));
  });

  it('reports later failures in the stream without committing partial results', async () => {
    progression();
    request.mockImplementation(async (q, v) => {
      if (q === RAID_EVENTS_QUERY && v.fightIDs.includes(2)) throw new Error('internal exception');
      return answer(q, v);
    });
    const res = await get(url);
    const frames = (await res.text()).trim().split('\n').map((s) => JSON.parse(s));
    expect(frames.map((f) => f.type)).toEqual(['preview', 'error']);
    expect(frames[1].error).toContain('Refresh');
    expect(frames[1].error).not.toContain('internal exception');
    for (const v of calls(RAID_EVENTS_QUERY)) expect(getCache(cacheKey(RAID_EVENTS_QUERY, v))).toBeUndefined();
    request.mockReset().mockImplementation(async (q, v) => answer(q, v));
    expect(offsets(await json(encounter))).toEqual(Array(10).fill(1000));
    expect(eventCalls()).toHaveLength(RANGES);
  });

  it('keeps ordinary HTTP errors before a preview and a single JSON response for small, warm or forced reads', async () => {
    expect((await get(url)).headers.get('content-type')).toContain('application/json');
    progression();
    await upload();
    request.mockImplementation(async (q, v) => q === RAID_EVENTS_QUERY ? wrap(null) : answer(q, v));
    const log = vi.spyOn(console, 'error').mockImplementation(() => {});
    try {
      const failed = await get(url);
      expect(failed.status).toBe(502);
      expect(failed.headers.get('content-type')).toContain('application/json');
    } finally {
      log.mockRestore();
    }
    request.mockImplementation(async (q, v) => answer(q, v));
    const full = await json(url + '&fresh=1');
    expect(full.pulls).toHaveLength(10);
    expect(await json(url)).toEqual(full);
  });
});

describe('encounter compression', () => {
  it('keeps an already encoded response intact', async () => {
    const bytes = gzipSync('{}');
    const route = new Hono().get('/', compressAnalysis, (c) => c.body(bytes, 200, {
      'Content-Encoding': 'gzip', 'Content-Length': String(bytes.length),
    }));
    const response = await route.request('/', { headers: { 'Accept-Encoding': 'br, gzip' } });
    expect(response.headers.get('content-encoding')).toBe('gzip');
    expect(response.headers.get('content-length')).toBe(String(bytes.length));
    expect(Buffer.from(await response.arrayBuffer())).toEqual(bytes);
  });

  it.each([
    ['gzip, deflate, br', 'br'],
    ['BR', 'br'],
    ['gzip, br;q=0.3', 'gzip'],
    ['br;q=0, *;q=0.5', 'gzip'],
    ['gzip;q=0, br;q=0', null],
    ['identity, gzip;q=0.2', null],
    ['deflate', null],
  ])('negotiates %s without changing the timeline', async (accept, encoding) => {
    await expectEncoding(encounter, accept!, encoding);
  });

  it('skips upstream work if no encoding is acceptable and leaves unrelated routes alone', async () => {
    expect((await get(encounter, '*;q=0')).status).toBe(406);
    expect(request).not.toHaveBeenCalled();
    expect((await get(path + '?overview=1', 'br')).headers.has('content-encoding')).toBe(false);
  });

  it.each(['br', 'gzip'])('can decode the %s preview while all older pulls are paused', async (encoding) => {
    progression();
    let release!: () => void;
    const paused = new Promise<void>((resolve) => { release = resolve; });
    request.mockImplementation(async (q, v) => {
      if (q === RAID_EVENTS_QUERY && !v.fightIDs.includes(11)) await paused;
      return answer(q, v);
    });
    try {
      const response = await get(encounter + '&stream=1&includeReport=1', encoding);
      expect(response.headers.get('content-encoding')).toBe(encoding);
      const decoder = encoding === 'br' ? createBrotliDecompress() : createGunzip();
      const reader = response.body!.pipeThrough(Duplex.toWeb(decoder)).pipeThrough(new TextDecoderStream()).getReader();
      let data = '';
      while (!data.includes('\n')) {
        const { done, value } = await reader.read();
        if (done) throw new Error('Missing preview');
        data += value;
      }
      expect(JSON.parse(data).timeline.readyPullIds).toEqual([10, 11]);
      release();
      let rest = '';
      for (;;) {
        const { done, value } = await reader.read();
        if (done) break;
        rest += value;
      }
      expect(JSON.parse(rest)).toEqual({ type: 'complete', timeline: await json(encounter + '&includeReport=1') });
    } finally {
      release();
    }
  });
});

describe('raid event reuse', () => {
  it('keeps the initial bulk reads and fetches only new fights in a single shared request', async () => {
    fights.push(fight(3));
    await json(encounter);
    expect(eventCalls().map((v) => v.fightIDs)).toEqual([[2, 3], [2, 3], [2, 3]]);
    await upload(fight(4), fight(5));
    const [a, b] = await Promise.all([json(encounter), json(encounter)]);
    expect(a).toEqual(b);
    expect(eventCalls()).toMatchObject([{ fightIDs: [4, 5], start: 40000, end: 55000 }]);
    expect(calls(PLAYER_DETAILS_QUERY)).toHaveLength(2);
    expect(offsets(a)).toEqual([1000, 1000, 1000, 1000]);
    request.mockClear();
    expect(await json(encounter)).toEqual(a);
    expect(request).not.toHaveBeenCalled();
    expect(await json(encounter + '&fresh=1')).toEqual(a);
    expect(eventCalls().map((v) => v.fightIDs)).toEqual(Array(3).fill([2, 3, 4, 5]));
  });

  it.each([true, null])('replaces an unverified previous pull (%s) along with the new pull', async (flag) => {
    fights.push({ ...fight(3), inProgress: flag });
    await json(encounter);
    fights[2]!.inProgress = false;
    castTime = 1500;
    await upload(fight(4));
    const tl = await json(encounter);
    expect(eventCalls().map((v) => v.fightIDs)).toEqual([[3, 4]]);
    expect(offsets(tl)).toEqual([1000, 1500, 1500]);
  });

  it('refreshes both player scopes and the unfinished fight when its ID stays the same', async () => {
    fights.push({ ...fight(3), inProgress: true });
    await json(encounter);
    fights[2]!.endTime += 100;
    castTime = 2000;
    await upload();
    const tl = await json(encounter);
    expect(calls(PLAYER_DETAILS_QUERY)).toHaveLength(2);
    expect(eventCalls().map((v) => v.fightIDs)).toEqual([[3]]);
    expect(offsets(tl)).toEqual([1000, 2000]);
  });

  it('bypasses old pages after a re-export even when fight bounds are unchanged', async () => {
    fights.push(fight(3));
    await json(encounter);
    revision++;
    castTime = 2000;
    await json(path + '?overview=1&fresh=1');
    request.mockClear();
    const tl = await json(encounter);
    expect(offsets(tl)).toEqual([2000, 2000]);
    expect(eventCalls().map((v) => v.fightIDs)).toEqual(Array(3).fill([2, 3]));
  });

  it('rechecks a changed earlier fight and retains the matching ones, including an empty pull', async () => {
    fights.push(fight(3));
    request.mockImplementation(async (q, v) => q === EVENTS_QUERY ? wrap({ events: page() }) : answer(q, v));
    await json(encounter);
    fights[1]!.endTime += 100;
    await upload(fight(4));
    const tl = await json(encounter);
    expect(eventCalls().map((v) => v.fightIDs)).toEqual([[2, 4]]);
    expect(offsets(tl)).toEqual([1000, undefined, 1000]);
    request.mockClear();
    expect(await json(encounter)).toEqual(tl);
    expect(request).not.toHaveBeenCalled();
  });

  it('invalidates raw coverage if the server spell filter changes', async () => {
    const original = loadAbilityMap().get(22812)!;
    await json(encounter);
    const oldFilter = calls(EVENTS_QUERY)[0].filter;
    try {
      upsertAbility({ ...original, aliases: [...original.aliases ?? [], 99999999] });
      await upload(fight(3));
      await json(encounter);
      expect(calls(EVENTS_QUERY)[0].filter).not.toBe(oldFilter);
      expect(calls(EVENTS_QUERY)[0].fightIDs).toEqual([2, 3]);
    } finally {
      upsertAbility(original);
    }
  });

  it('refetches a batch when a shared raw page has since been replaced', async () => {
    await json(encounter);
    const rawKey = cacheKey(ENEMY_CASTS_QUERY, calls(ENEMY_CASTS_QUERY)[0]);
    expect(getCache(rawKey)).toBeDefined();
    setCache(rawKey, JSON.stringify(wrap({ events: page() })));
    request.mockClear();
    await json(encounter);
    expect(eventCalls()).toHaveLength(3);
  });

  it('does not let a late incremental read overwrite a newer full refresh', async () => {
    await json(encounter);
    await upload(fight(3));
    let resume!: () => void;
    const paused = new Promise<void>((resolve) => { resume = resolve; });
    request.mockImplementation(async (q, v) => {
      const captured = answer(q, v);
      if (q === RAID_EVENTS_QUERY) await paused;
      return captured;
    });
    const older = json(encounter);
    await new Promise((resolve) => setImmediate(resolve));
    expect(calls(RAID_EVENTS_QUERY)).toHaveLength(1);
    castTime = 2500;
    const latest = await json(encounter + '&fresh=1');
    resume();
    expect(offsets(await older)).toEqual([1000, 1000]);
    expect(offsets(latest)).toEqual([2500, 2500]);
    request.mockClear();
    expect(await json(encounter)).toEqual(latest);
    expect(request).not.toHaveBeenCalled();
  });
});

describe('complete event pages', () => {
  it('does not publish a partial update if an alias is missing, then retries just the new fight', async () => {
    await json(encounter);
    await upload(fight(3));
    request.mockImplementation(async (q, v) =>
      q === RAID_EVENTS_QUERY ? wrap({ casts: page(), boss: page() }) : answer(q, v));
    const log = vi.spyOn(console, 'error').mockImplementation(() => {});
    try {
      expect((await get(encounter)).status).toBe(502);
    } finally {
      log.mockRestore();
    }
    request.mockImplementation(async (q, v) => answer(q, v));
    expect(offsets(await json(encounter))).toEqual([1000, 1000]);
    expect(eventCalls().map((v) => v.fightIDs)).toEqual([[3], [3]]);
  });
  it('follows each unfinished stream at its own timestamp, including an empty first page', async () => {
    await json(encounter);
    await upload(fight(3));
    request.mockImplementation(async (q, v) => {
      if (q === RAID_EVENTS_QUERY) return wrap({ casts: page([], 30100), deaths: page(), boss: page([], 30200) });
      return answer(q, v);
    });
    const tl = await json(encounter);
    expect(offsets(tl)).toEqual([1000, 1000]);
    expect(calls(EVENTS_QUERY)).toMatchObject([{ dataType: 'Casts', start: 30100, fightIDs: [3] }]);
    expect(calls(ENEMY_CASTS_QUERY)).toMatchObject([{ start: 30200, fightIDs: [3] }]);
    request.mockClear();
    expect(await json(encounter)).toEqual(tl);
    expect(request).not.toHaveBeenCalled();
  });

  it('keeps the old timeline during a forced refresh and after a failed second page', async () => {
    const original = await json(encounter);
    const rawKey = cacheKey(EVENTS_QUERY, calls(EVENTS_QUERY)[0]);
    const originalPage = getCache(rawKey);
    let fail!: () => void;
    const blocked = new Promise<void>((resolve) => { fail = resolve; });
    request.mockImplementation(async (q, v) => {
      if (q === EVENTS_QUERY && v.dataType === 'Casts') {
        if (v.start === 20000) return wrap({ events: page([], 20500) });
        await blocked;
        throw new Error('failed continuation');
      }
      return answer(q, v);
    });
    const log = vi.spyOn(console, 'error').mockImplementation(() => {});
    try {
      const pending = get(encounter + '&fresh=1');
      await new Promise((resolve) => setImmediate(resolve));
      expect(calls(EVENTS_QUERY).some((v) => v.start === 20500)).toBe(true);
      expect(getCache(rawKey)).toBe(originalPage);
      expect(await json(encounter)).toEqual(original);
      fail();
      expect((await pending).status).toBe(502);
      request.mockClear();
      expect(getCache(rawKey)).toBe(originalPage);
      expect(await json(encounter)).toEqual(original);
      expect(request).not.toHaveBeenCalled();
    } finally {
      fail();
      log.mockRestore();
    }
  });

  it.each([undefined, 19999, 20000, 25001, Infinity])('rejects a nonterminal or invalid cursor %s', async (cursor) => {
    const range = { code, start: 20000, end: 25000, fightIDs: [2] };
    const read = vi.fn(async () => wrap({ events: { data: [], nextPageTimestamp: cursor } }));
    await expect(readEventStream(read, range, 'Casts', null)).rejects.toThrow('cursor');
    expect(read).toHaveBeenCalledTimes(1);
  });

  it('rejects an unterminated stream at the page limit', async () => {
    const range = { code, start: 20000, end: 25000, fightIDs: [2] };
    const read = vi.fn(async (_, v) => wrap({ events: page([], v.start + 1) }));
    await expect(readEventStream(read, range, 'Casts', null)).rejects.toThrow('200 pages');
    expect(read).toHaveBeenCalledTimes(200);
  });
});

describe('background report polls', () => {
  const reportKey = cacheKey(REPORT_QUERY, { code });

  it('reads only the report on an exact match and preserves ordinary, deferred and fresh loads', async () => {
    const full = await json(path);
    const poll = path + '?pollSnapshot=' + full.snapshot;
    const read = vi.spyOn(cache, 'getCache');
    try {
      const res = await get(poll);
      expect(res.status).toBe(204);
      expect(res.headers.get('cache-control')).toBe('private, no-store');
      expect((await res.arrayBuffer()).byteLength).toBe(0);
      expect(read.mock.calls.map(([key]) => key)).toEqual([reportKey]);
    } finally {
      read.mockRestore();
    }

    expect(await json(path)).toEqual(full);
    expect(await json(path + '?pollSnapshot=')).toEqual(full);
    expect(await json(poll + 'x')).toEqual(full);
    expect(await json(poll + '&overview=1')).toEqual({ ...full, playersDeferred: true, actors: [], abilities: [] });
    request.mockClear();
    expect(await json(poll + '&fresh=1')).toEqual(full);
    expect(calls(REPORT_QUERY)).toHaveLength(1);
    expect(calls(PLAYER_DETAILS_QUERY)).toHaveLength(1);
  });

  it('only skips overview JSON for an explicit overview match after revalidation', async () => {
    const url = path + '?overview=1';
    const overview = await json(url);
    const poll = url + '&pollOverviewSnapshot=' + overview.snapshot;
    expect(await json(url + '&pollOverviewSnapshot=')).toEqual(overview);
    expect(await json(poll + 'x')).toEqual(overview);
    const full = await json(path);
    expect(await json(path + '?pollOverviewSnapshot=' + overview.snapshot)).toEqual(full);

    request.mockClear();
    const clock = vi.spyOn(Date, 'now').mockReturnValue(Date.now() + REPORT_REVALIDATE_MS + 1);
    try {
      const res = await get(poll);
      expect(res.status).toBe(204);
      expect(res.headers.get('cache-control')).toBe('private, no-store');
      expect((await res.arrayBuffer()).byteLength).toBe(0);
      expect(calls(REPORT_QUERY)).toHaveLength(1);
      expect(await json(poll + '&fresh=1')).toEqual(overview);
      expect(calls(REPORT_QUERY)).toHaveLength(2);

      revision++;
      clock.mockReturnValue(Date.now() + REPORT_REVALIDATE_MS + 1);
      const corrected = await json(poll);
      expect(corrected).toEqual({ ...overview, revision, snapshot: expect.any(String) });
      expect(corrected.snapshot).not.toBe(overview.snapshot);
      expect(calls(PLAYER_DETAILS_QUERY)).toHaveLength(0);
    } finally {
      clock.mockRestore();
    }
  });

  it('returns the requested data for a legacy upload with no snapshot', async () => {
    const full = await json(path);
    const legacy = JSON.parse(getCache(reportKey)!);
    delete legacy.reportData.report.revision;
    setCache(reportKey, JSON.stringify(legacy));
    const result = await json(path + '?pollSnapshot=' + full.snapshot);
    expect(result.snapshot).toBeUndefined();
    expect(result.actors[0].spec).toBe('Balance');
    expect(await json(path)).toEqual(result);
    expect(await json(path + '?overview=1&pollOverviewSnapshot=' + full.snapshot))
      .toEqual({ ...result, playersDeferred: true, actors: [], abilities: [] });
  });

  it.each([
    '?pollSnapshot=', '?overview=1&pollOverviewSnapshot=',
  ])('rejects a broken cache hit and respects a private report even on a match for %s', async (query) => {
    const { ClientError } = await import('graphql-request');
    const full = await json(path);
    const broken = JSON.parse(getCache(reportKey)!);
    // The title is required but does not contribute to the fight fingerprint.
    delete broken.reportData.report.title;
    setCache(reportKey, JSON.stringify(broken));
    request.mockRejectedValueOnce(new ClientError({
      status: 200, errors: [new GraphQLError('You do not have permission to view this report.')],
      headers: new Headers(), body: '',
    }, { query: REPORT_QUERY }));
    expect((await get(path + query + full.snapshot)).status).toBe(403);
  });

  it('revalidates before comparing and hydrates a corrected upload with the same end time', async () => {
    const full = await json(path);
    const poll = path + '?pollSnapshot=' + full.snapshot;
    request.mockClear();
    const clock = vi.spyOn(Date, 'now').mockReturnValue(Date.now() + REPORT_REVALIDATE_MS + 1);
    try {
      expect((await get(poll)).status).toBe(204);
      expect(calls(REPORT_QUERY)).toHaveLength(1);
      expect(calls(PLAYER_DETAILS_QUERY)).toHaveLength(0);
      revision++;
      clock.mockReturnValue(Date.now() + REPORT_REVALIDATE_MS + 1);
      const corrected = await json(poll);
      expect(corrected.endTime).toBe(full.endTime);
      expect(corrected.snapshot).not.toBe(full.snapshot);
      expect(corrected.actors[0].spec).toBe('Balance');
      expect(calls(REPORT_QUERY)).toHaveLength(2);
      expect(calls(PLAYER_DETAILS_QUERY)).toHaveLength(1);
    } finally {
      clock.mockRestore();
    }
  });
});

describe('deferred players', () => {
  it('skips scope on Overview and its polls, then delivers the full report with the first timeline', async () => {
    const url = path + '?overview=1';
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
