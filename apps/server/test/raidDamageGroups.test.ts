import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { Fight, WclEvent } from '@raid/core';
import fixture from './fixtures/raid/damage-cache.json';

// The real services, request client and SQLite cache on a raid night built from one sanitized pull,
// repeated. Only the network edge is replaced.

const { requestMock } = vi.hoisted(() => ({ requestMock: vi.fn() }));
vi.mock('graphql-request', () => ({ GraphQLClient: class { request = requestMock; } }));
vi.mock('../src/wcl/auth.js', () => ({ getAccessToken: vi.fn(async () => 'test-token') }));

const { clearCache } = await import('../src/cache/db.js');
const { getDamageMechanics, getDamageTimeline, groupPullsByCombat, groupPullsByHits } = await import('../src/services/damageTaken.js');
const { getReportSnapshot } = await import('../src/services/report.js');
const { runInRequest } = await import('../src/wcl/requestContext.js');

const { code: CODE, encounterID: ENCOUNTER } = fixture;
const SHATTERED_SKY = 1249797;
const SOURCE = fixture.report.fights.find((f) => f.id === 5)!;
const NIGHT_MS = 200_000;
const shift = (id: number) => (id - SOURCE.id) * NIGHT_MS;

let pullCount = 6;
let hitsPerPull = 8_500;
let upload = { revision: 1, segments: 1 };
let lastInProgress = false;
let breakHits: ((fightIDs: number[]) => unknown) | undefined;
const hitReads: number[][] = [];
const tableReads: number[][] = [];
let reading = 0;
let mostAtOnce = 0;

const pullIds = () => Array.from({ length: pullCount }, (_, i) => SOURCE.id + i);
const page = (data: unknown[]) => ({ reportData: { report: { events: { data, nextPageTimestamp: null } } } });
const eventsOf = (events: unknown[], ids: number[]) => ids.flatMap((id) => (events as WclEvent[])
  .filter((e) => e.fight === SOURCE.id)
  .map((e) => ({ ...e, fight: id, timestamp: e.timestamp + shift(id) })));

beforeEach(() => {
  clearCache();
  pullCount = 6;
  hitsPerPull = 8_500;
  upload = { revision: 1, segments: 1 };
  lastInProgress = false;
  breakHits = undefined;
  hitReads.length = tableReads.length = 0;
  reading = mostAtOnce = 0;
  requestMock.mockReset();
  requestMock.mockImplementation(async (query: string, v: { fightIDs: number[]; dataType?: string }) => {
    const op = /query\s+(\w+)/.exec(query)![1]!;
    if (op === 'Report') {
      const fights = pullIds().map((id) => ({
        ...SOURCE, id, startTime: SOURCE.startTime + shift(id), endTime: SOURCE.endTime + shift(id),
        inProgress: lastInProgress && id === pullIds().at(-1),
      }));
      return { reportData: { report: { ...fixture.report, ...upload, code: CODE, fights, endTime: fights.at(-1)!.endTime + upload.segments } } };
    }
    if (op === 'PlayerDetails') {
      return { reportData: { report: { playerDetails: { data: { playerDetails: fixture.playerDetails } } } } };
    }
    if (op === 'DamageAbilities') {
      tableReads.push(v.fightIDs);
      const entries = fixture.tables.scoped.map((r) => ({
        ...r, total: r.total * v.fightIDs.length,
        ...(r.guid === SHATTERED_SKY && { hitCount: 0, tickCount: hitsPerPull * v.fightIDs.length }),
      }));
      return { reportData: { report: { table: { data: { entries } } } } };
    }
    if (op === 'EnemyCasts') return page([]);
    if (op === 'Events') return page(v.dataType === 'Deaths' ? eventsOf(fixture.deaths, v.fightIDs) : []);
    expect(op).toBe('ReviewEvents');
    hitReads.push(v.fightIDs);
    mostAtOnce = Math.max(mostAtOnce, ++reading);
    await new Promise((resolve) => setTimeout(resolve, 1));
    reading--;
    return breakHits?.(v.fightIDs) ?? page(eventsOf(
      fixture.damageEvents.filter((e) => e.abilityGameID === SHATTERED_SKY), v.fightIDs,
    ));
  });
});

const load = (fresh = false, forPull?: number) => getDamageTimeline(CODE, ENCOUNTER, [SHATTERED_SKY], { fresh, forPull });
const reads = () => hitReads.splice(0).sort((a, b) => a[0]! - b[0]!);
const eachPull = () => pullIds().map((id) => [id]);
const uploadMore = async () => {
  upload = { revision: upload.revision + 1, segments: upload.segments + 1 };
  await getReportSnapshot(CODE, { fresh: true });
};

describe('grouping pulls by hit count', () => {
  // Real pull lengths (ms) and Coalesced Venom hits from a 27-pull night.
  const NIGHT = [
    [43, 2269], [63, 2290], [181, 10342], [146, 7583], [256, 9927], [23, 228], [23, 331], [149, 7159], [271, 10618],
    [146, 6380], [391, 9932], [353, 10297], [23, 291], [152, 6975], [145, 6588], [348, 10801], [104, 3757], [145, 6911],
    [77, 3600], [199, 10443], [260, 10047], [243, 10061], [108, 4431], [265, 10505], [243, 10824], [181, 10394], [297, 10456],
  ].map(([seconds, hits], i) => ({ pull: { id: i + 1, startTime: i * 500_000, endTime: i * 500_000 + seconds! * 1000 } as Fight, hits: hits! }));
  const groupsAfter = (n: number, share = 1) => {
    const night = NIGHT.slice(0, n);
    return groupPullsByHits(night.map((x) => x.pull), night.reduce((sum, x) => sum + x.hits * share, 0))
      .map((g) => g.map((f) => f.id));
  };

  it('keeps every pull once and in order', () => {
    for (const share of [0.01, 0.1, 0.4, 1]) expect(groupsAfter(27, share).flat()).toEqual(NIGHT.map((x) => x.pull.id));
  });

  it('leaves a light mechanic, or one without a hit count, in one range', () => {
    expect(groupsAfter(27, 0.04)).toHaveLength(1);
    expect(groupPullsByHits(NIGHT.map((x) => x.pull), 0)).toHaveLength(1);
  });

  it('changes only the last group when a pull lands', () => {
    // The first pulls of the night settle the hit rate.
    for (let n = 6; n < 27; n++) {
      const before = groupsAfter(n);
      expect(groupsAfter(n + 1).slice(0, before.length - 1)).toEqual(before.slice(0, -1));
    }
  });
});

describe('reading a heavy mechanic', () => {
  it('returns the same timeline as one range, from one read per group', async () => {
    const grouped = await load();
    expect(reads()).toEqual(eachPull());

    clearCache();
    hitsPerPull = 10;
    const single = await load();
    expect(reads()).toEqual([pullIds()]);
    expect(grouped).toEqual(single);
    expect(grouped.pulls.every((p) => p.players.some((player) => player.marks.length))).toBe(true);
  });

  it('reads no more than four groups at once and shares them between viewers', async () => {
    pullCount = 12;
    const [one, two] = await Promise.all([load(), load()]);
    expect(reads()).toEqual(eachPull());
    expect(mostAtOnce).toBe(4);
    expect(two).toEqual(one);
  });

  it('reads only the new pull when a live report grows', async () => {
    await load();
    reads();
    pullCount++;
    await uploadMore();
    const grown = await load();
    expect(reads()).toEqual([[11]]);
    expect(grown.pulls).toHaveLength(7);
  });

  it('never keeps an unfinished pull as finished', async () => {
    lastInProgress = true;
    await load();
    reads();
    await uploadMore();
    await load();
    expect(reads()).toEqual([[10]]);
    // It ends without a longer time window, then counts as finished.
    lastInProgress = false;
    await uploadMore();
    await load();
    expect(reads()).toEqual([[10]]);
    await uploadMore();
    await load();
    expect(reads()).toEqual([]);
  });

  it('rereads every group after a corrected upload', async () => {
    await load();
    reads();
    upload = { ...upload, revision: 2 };
    await getReportSnapshot(CODE, { fresh: true });
    await load();
    expect(reads()).toEqual(eachPull());
  });

  it('refreshes every group', async () => {
    const first = await load();
    reads();
    expect(await load(true)).toEqual(first);
    expect(reads()).toEqual(eachPull());
    await load();
    expect(reads()).toEqual([]);
  });

  it('keeps reading a mechanic stored as one range before grouping', async () => {
    hitsPerPull = 10;
    const stored = await load();
    expect(reads()).toEqual([pullIds()]);
    hitsPerPull = 8_500;
    await getDamageMechanics(CODE, ENCOUNTER, { fresh: true });
    expect(await load()).toEqual(stored);
    expect(reads()).toEqual([]);
  });
});

describe('reading only the pull on screen', () => {
  it.each([5, 7, 10])('reads the group of pull %i and names it as the only complete one', async (id) => {
    const one = await load(false, id);
    expect(reads()).toEqual([[id]]);
    expect(one.readyPullIds).toEqual([id]);

    const all = await load();
    expect(all.readyPullIds).toBeUndefined();
    // What was read is not read again, and matches the full answer.
    expect(reads()).toEqual(eachPull().filter(([other]) => other !== id));
    expect(one.pulls.find((p) => p.pullId === id)).toEqual(all.pulls.find((p) => p.pullId === id));
    for (const [i, pull] of one.pulls.entries()) {
      const { players, ...rest } = all.pulls[i]!;
      expect(pull).toMatchObject(rest);
      expect(pull.players.map((p) => p.deaths)).toEqual(players.map((p) => p.deaths));
      if (pull.pullId !== id) expect(pull.players.every((p) => p.marks.length === 0)).toBe(true);
    }
  });

  it('counts victims only once every pull is read', async () => {
    const victims = async (forPull?: number) =>
      (await load(false, forPull)).mechanics.find((m) => m.abilityId === SHATTERED_SKY)!.victimCount;
    expect(await victims(7)).toBeUndefined();
    expect(await victims()).toBeGreaterThan(0);
  });

  it('answers for every pull when they share one read', async () => {
    hitsPerPull = 10;
    const one = await load(false, 7);
    expect(reads()).toEqual([pullIds()]);
    expect(one).toEqual(await load());
    expect(one.readyPullIds).toBeUndefined();
  });

  it('shares one read between viewers on two pulls of a group', async () => {
    hitsPerPull = 4_000;
    const [one, two] = await Promise.all([load(false, 5), load(false, 6)]);
    expect(reads()).toEqual([[5, 6]]);
    expect(one.readyPullIds).toEqual([5, 6]);
    expect(two).toEqual(one);
  });

  it('reads nothing for a pull the report does not have', async () => {
    const none = await load(false, 99);
    expect(reads()).toEqual([]);
    expect(none.readyPullIds).toEqual([]);
  });

  it('refreshes only that pull', async () => {
    const all = await load();
    reads();
    expect((await load(true, 7)).pulls[2]).toEqual(all.pulls[2]);
    expect(reads()).toEqual([[7]]);
  });

  it('keeps an older pull stored while the report grows', async () => {
    await load(false, 7);
    pullCount++;
    await uploadMore();
    reads();
    expect((await load(false, 7)).pulls).toHaveLength(7);
    expect(reads()).toEqual([]);
    await load(false, 11);
    expect(reads()).toEqual([[11]]);
  });
});

describe('the ability totals', () => {
  const minutes = () => (SOURCE.endTime - SOURCE.startTime) / 60_000;

  it('sums tables of 25 minutes to the totals of one', async () => {
    pullCount = 30;
    const summed = await getDamageMechanics(CODE, ENCOUNTER);
    expect(tableReads.length).toBeGreaterThan(1);
    expect(tableReads.flat().sort((a, b) => a - b)).toEqual(pullIds());
    for (const ids of tableReads) expect(ids.length * minutes()).toBeLessThanOrEqual(25);
    const once = fixture.tables.scoped.find((r) => r.guid === SHATTERED_SKY)!;
    expect(summed.mechanics.find((m) => m.abilityId === SHATTERED_SKY)!.total).toBe(once.total * 30);
    expect(new Set(summed.mechanics.map((m) => m.abilityId)).size).toBe(summed.mechanics.length);
  });

  it('adds hits, and keeps a mechanic that only some pulls have', async () => {
    pullCount = 30;
    const original = requestMock.getMockImplementation()!;
    const row = { ...fixture.tables.scoped[0]!, guid: 77, name: 'Late Mechanic', total: 5 };
    requestMock.mockImplementation(async (query: string, v: { fightIDs: number[] }) => {
      const answer = await original(query, v);
      if (/query DamageAbilities/.test(query) && v.fightIDs.includes(34)) answer.reportData.report.table.data.entries.push(row);
      return answer;
    });
    const { mechanics } = await getDamageMechanics(CODE, ENCOUNTER);
    expect(mechanics.find((m) => m.abilityId === 77)).toMatchObject({ name: 'Late Mechanic', total: 5 });
  });

  it('reads only the last table again when a pull lands', async () => {
    pullCount = 30;
    await getDamageMechanics(CODE, ENCOUNTER);
    const last = Math.max(...tableReads.map((ids) => ids[0]!));
    tableReads.length = 0;
    pullCount++;
    await uploadMore();
    await getDamageMechanics(CODE, ENCOUNTER);
    expect(tableReads).toHaveLength(1);
    expect(tableReads[0]![0]).toBeGreaterThanOrEqual(last);
    expect(tableReads[0]!.at(-1)).toBe(pullIds().at(-1));
  });

  it('fails rather than showing totals with a table missing', async () => {
    pullCount = 30;
    const original = requestMock.getMockImplementation()!;
    requestMock.mockImplementation(async (query: string, v: { fightIDs: number[] }) => {
      if (/query DamageAbilities/.test(query) && v.fightIDs.includes(34)) throw new Error('socket hang up');
      return original(query, v);
    });
    await expect(getDamageMechanics(CODE, ENCOUNTER)).rejects.toThrow('socket hang up');
    requestMock.mockImplementation(original);
    tableReads.length = 0;
    await getDamageMechanics(CODE, ENCOUNTER);
    expect(tableReads).toHaveLength(1);
  });

  it('groups pulls by combat time, with a longer pull on its own', () => {
    const night = [5, 5, 30, 4].map((min, i) => ({ id: i, startTime: i * 1e7, endTime: i * 1e7 + min * 60_000 }) as Fight);
    expect(groupPullsByCombat(night, 20 * 60_000).map((g) => g.map((f) => f.id))).toEqual([[0, 1], [2], [3]]);
  });
});

describe('many viewers on stored groups', () => {
  it('parses the stored groups once for everyone who asks together', async () => {
    const alone = await load();
    const parse = vi.spyOn(JSON, 'parse');
    const hitPages = () => parse.mock.calls.filter(([text]) => String(text).includes('"maxHitPoints"')).length;
    await load();
    const once = hitPages();
    expect(once).toBe(6);
    parse.mockClear();
    const viewers = await Promise.all(Array.from({ length: 10 }, () => load()));
    expect(hitPages()).toBe(once);
    parse.mockRestore();
    for (const timeline of viewers) expect(timeline).toEqual(alone);
  });

  it('lets other requests run between groups', async () => {
    pullCount = 20;
    await load();
    let turns = 0;
    let done = false;
    const count = () => { turns++; if (!done) setImmediate(count); };
    setImmediate(count);
    await load();
    done = true;
    expect(turns).toBeGreaterThanOrEqual(5);
  });
});

describe('a group that fails', () => {
  it.each([
    ['a dropped connection', () => { throw new Error('socket hang up'); }],
    ['an incomplete page', () => ({ reportData: { report: { events: { data: [] } } } })],
  ])('fails the timeline on %s, and a retry reads only that group', async (_, broken) => {
    breakHits = (ids) => (ids.includes(7) ? broken() : undefined);
    await expect(load()).rejects.toThrow();
    // The other groups still finish and stay stored.
    await vi.waitFor(() => {
      expect(hitReads).toHaveLength(6);
      expect(reading).toBe(0);
    });
    reads();

    breakHits = undefined;
    const retried = await load();
    expect(reads()).toEqual([[7]]);

    clearCache();
    expect(retried).toEqual(await load());
  });

  it('stops after four failures during an outage', async () => {
    pullCount = 12;
    breakHits = () => { throw new Error('Warcraft Logs is down'); };
    await expect(load()).rejects.toThrow('Warcraft Logs is down');
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(reads()).toHaveLength(4);
  });
});

describe('viewers who leave during a shared read', () => {
  const viewer = () => {
    const leave = new AbortController();
    const timeline = runInRequest(leave.signal, () => load());
    return { leave, timeline, outcome: timeline.then(() => 'loaded', (err: Error) => err.message) };
  };
  const readingStarted = () => vi.waitFor(() => expect(hitReads.length).toBeGreaterThan(0), { interval: 1 });

  it('finishes for the viewers who stay when the first one leaves', async () => {
    pullCount = 20;
    const first = viewer();
    const second = viewer();
    await readingStarted();
    first.leave.abort();
    expect(await first.outcome).toBe('request aborted by caller');
    const timeline = await second.timeline;
    expect(reads()).toEqual(eachPull());
    expect(timeline).toEqual(await load());
  });

  it('stops reading once everyone has left, and the next viewer reads the rest', async () => {
    pullCount = 20;
    const viewers = [viewer(), viewer()];
    await readingStarted();
    for (const v of viewers) v.leave.abort();
    expect(await Promise.all(viewers.map((v) => v.outcome))).toEqual(Array(2).fill('request aborted by caller'));
    await new Promise((resolve) => setTimeout(resolve, 30));
    const before = reads();
    expect(before.length).toBeLessThan(20);
    expect((await load()).pulls).toHaveLength(20);
    expect([...before, ...reads()].sort((a, b) => a[0]! - b[0]!)).toEqual(eachPull());
  });
});
