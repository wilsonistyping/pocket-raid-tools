import { describe, it, expect, beforeEach, vi } from 'vitest';
import { readFileSync, mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

/**
 * Season discovery and ranking scanning (docs/SPEC-MPLUS-COMPARE.md §3, §5).
 *
 * The contracts that matter here are the ones that fail QUIETLY if wrong: picking the wrong season,
 * caching a mutable leaderboard forever, and spending points on a page the board cannot afford.
 */

process.env.CACHE_DB_PATH = join(mkdtempSync(join(tmpdir(), 'prt-season-')), 'test.sqlite');

vi.mock('../../src/wcl/client.js', () => ({
  wclRequest: vi.fn(),
  isCached: vi.fn(() => false),
}));

const { wclRequest } = await import('../../src/wcl/client.js');
const { getSeason, resolveSelection } = await import('../../src/services/mplusSeason.js');
const { scanRankings, fetchRankingPage } = await import('../../src/services/mplusRankings.js');
const { getRankings } = await import('../../src/services/mplusCompare.js');
const { MPLUS_SEASON_QUERY, MPLUS_CLASSES_QUERY, DUNGEON_RANKINGS_QUERY, REPORT_QUERY, PLAYER_DETAILS_QUERY, ZONE_ACTIVITY_QUERY } = await import(
  '../../src/wcl/queries.js'
);

const fixtures = fileURLToPath(new URL('../fixtures/wcl/', import.meta.url));
const load = <T>(n: string): T => JSON.parse(readFileSync(`${fixtures}${n}.json`, 'utf8')) as T;

const seasonZones = load<{ zones: unknown[] }>('season-zones');
const classes = load<{ classes: unknown[] }>('classes');
const rankings = load<{ rankings: unknown[] }>('rankings-havoc-pitofsaron');

const mock = vi.mocked(wclRequest);

interface Opts {
  ttlMs?: number;
  refresh?: boolean;
}
const callsTo = (query: string) => mock.mock.calls.filter(([q]) => q === query);

/**
 * Default happy-path stub; individual tests override the zone list.
 *
 * `activity` maps zoneID -> report start times, the tiebreak WCL data for a season rollover. The
 * default is empty because the happy path has ONE unfrozen zone and must never ask.
 */
function stub(
  zones: unknown = seasonZones.zones,
  page: unknown = rankings,
  activity: Record<number, number[]> = {},
) {
  mock.mockImplementation(async (query: string, vars?: Record<string, unknown>) => {
    if (query === MPLUS_SEASON_QUERY) return { worldData: { zones } };
    if (query === MPLUS_CLASSES_QUERY) return { gameData: { classes: classes.classes } };
    if (query === ZONE_ACTIVITY_QUERY) {
      const times = activity[vars?.zone as number] ?? [];
      return { reportData: { reports: { data: times.map((startTime) => ({ startTime })) } } };
    }
    if (query === DUNGEON_RANKINGS_QUERY) {
      return { worldData: { encounter: { id: 10658, name: 'Pit of Saron', characterRankings: page } } };
    }
    throw new Error('unstubbed query');
  });
}

const DAY = 24 * 60 * 60 * 1000;

beforeEach(() => {
  mock.mockReset();
  stub();
});

describe('getSeason', () => {
  it('finds the single unfrozen keystone zone and reads ITS difficulty', () => {
    return getSeason().then((s) => {
      expect(s.zoneId).toBe(47);
      expect(s.name).toBe('Mythic+ Season 1');
      // Read from the zone, not re-hardcoded. The constant appears once, only to FIND the zone.
      expect(s.difficultyId).toBe(10);
      expect(s.dungeons.length).toBeGreaterThan(0);
      expect(s.classes).toHaveLength(13);
    });
  });

  it('asks for no activity data at all when exactly one zone is unfrozen', async () => {
    // The steady-state path must stay free. The tiebreak is a rollover cost, not a per-call one.
    await getSeason();
    expect(callsTo(ZONE_ACTIVITY_QUERY)).toHaveLength(0);
  });

  it('fails LOUDLY when no live season can be identified, rather than guessing', async () => {
    // If WCL renumbers the difficulty or freezes everything, picking a zone anyway would silently
    // serve boards for the wrong season.
    const allFrozen = (seasonZones.zones as Array<{ frozen: boolean }>).map((z) => ({ ...z, frozen: true }));
    stub(allFrozen);
    await expect(getSeason()).rejects.toThrow(/found NO unfrozen zone/i);
  });

  it('picks the zone people are still logging when a rollover leaves two unfrozen', async () => {
    // Observed live on 2026-08-20: zone 55 (Season 2, logs that morning) and zone 47 (Season 1,
    // nothing for ten days) were both unfrozen. WCL does not freeze the old zone on rollover day.
    const zones = seasonZones.zones as Array<{ frozen: boolean; difficulties?: Array<{ id: number }> }>;
    const live = zones.find((z) => !z.frozen && (z.difficulties ?? []).some((d) => d.id === 10))!;
    const now = Date.now();
    stub([...zones, { ...live, id: 999, name: 'Mythic+ Season 2' }], rankings, {
      47: [now - 10 * DAY, now - 12 * DAY],
      999: [now - 2 * 60 * 60 * 1000],
    });
    await expect(getSeason()).resolves.toMatchObject({ zoneId: 999 });
  });

  it('takes the MAX start time, because reports() is not ordered by date', async () => {
    // Zone 55 really did return 07:02, 12:03, 10:50 in that order. Trusting row order would have
    // scored it on 07:02 and could hand the season to the dead zone.
    const zones = seasonZones.zones as Array<{ frozen: boolean; difficulties?: Array<{ id: number }> }>;
    const live = zones.find((z) => !z.frozen && (z.difficulties ?? []).some((d) => d.id === 10))!;
    const now = Date.now();
    stub([...zones, { ...live, id: 999 }], rankings, {
      47: [now - 3 * DAY],
      999: [now - 9 * DAY, now - 1 * DAY, now - 5 * DAY], // newest is NOT first
    });
    await expect(getSeason()).resolves.toMatchObject({ zoneId: 999 });
  });

  it('still fails LOUDLY when several zones are unfrozen and none has been logged', async () => {
    // No evidence means no defensible pick, so this stays a loud failure rather than a zone-id guess.
    const zones = seasonZones.zones as Array<{ frozen: boolean; difficulties?: Array<{ id: number }> }>;
    const live = zones.find((z) => !z.frozen && (z.difficulties ?? []).some((d) => d.id === 10))!;
    stub([...zones, { ...live, id: 999 }], rankings, {});
    await expect(getSeason()).rejects.toThrow(/none of them has a single logged report/i);
  });

  it('caches the tiebreak with the same TTL as the rest of season discovery', async () => {
    const zones = seasonZones.zones as Array<{ frozen: boolean; difficulties?: Array<{ id: number }> }>;
    const live = zones.find((z) => !z.frozen && (z.difficulties ?? []).some((d) => d.id === 10))!;
    stub([...zones, { ...live, id: 999 }], rankings, { 999: [Date.now()] });
    await getSeason();
    const [, , opts] = callsTo(ZONE_ACTIVITY_QUERY)[0] as [string, unknown, Opts];
    expect(opts.ttlMs).toBeGreaterThan(0);
    expect(opts.ttlMs).toBeLessThanOrEqual(24 * 60 * 60 * 1000);
  });

  it('rejects non-keystone zones, which the fixture deliberately contains', async () => {
    const zones = seasonZones.zones as Array<{ difficulties?: Array<{ id: number }> }>;
    expect(zones.some((z) => !(z.difficulties ?? []).some((d) => d.id === 10))).toBe(true);
    await expect(getSeason()).resolves.toMatchObject({ zoneId: 47 }); // still unambiguous
  });

  it('reads the KEYSTONE difficulty, not difficulties[0], when another is listed first', async () => {
    // A zone with a non-keystone difficulty prepended would discover correctly but then query and
    // validate against the wrong id. The season must pick the entry that MATCHED the constant.
    const zones = seasonZones.zones as Array<{ frozen: boolean; difficulties?: Array<{ id: number; name: string }> }>;
    const withExtra = zones.map((z) =>
      !z.frozen && (z.difficulties ?? []).some((d) => d.id === 10)
        ? { ...z, difficulties: [{ id: 3, name: 'Mythic' }, ...(z.difficulties ?? [])] }
        : z,
    );
    stub(withExtra);
    const s = await getSeason();
    expect(s.difficultyId).toBe(10); // the keystone entry, not the prepended 3
  });

  it('caches season data with a TTL, because a season rolls over', async () => {
    await getSeason();
    const [, , opts] = callsTo(MPLUS_SEASON_QUERY)[0] as [string, unknown, Opts];
    expect(opts.ttlMs).toBeGreaterThan(0);
    expect(opts.ttlMs).toBeLessThanOrEqual(24 * 60 * 60 * 1000);
  });
});

describe('resolveSelection', () => {
  it('maps a picker choice to the space-less class token and the spec NAME', async () => {
    const season = await getSeason();
    const sel = resolveSelection(season, { dungeon: 10658, className: 'DemonHunter', specName: 'Havoc' });
    expect(sel.className).toBe('DemonHunter'); // rankings want the token, not "Demon Hunter"
    expect(sel.specName).toBe('Havoc');
    expect(sel.dungeon.encounterID).toBe(10658);
  });

  it('rejects anything outside the discovered season', async () => {
    const season = await getSeason();
    expect(() => resolveSelection(season, { dungeon: 1, className: 'DemonHunter', specName: 'Havoc' })).toThrow(/not in the current season/i);
    expect(() => resolveSelection(season, { dungeon: 10658, className: 'Bard', specName: 'Havoc' })).toThrow(/unknown class/i);
    expect(() => resolveSelection(season, { dungeon: 10658, className: 'DemonHunter', specName: 'Arms' })).toThrow(/unknown spec/i);
  });

  it('accepts a spec that has no tracked ability, which the taxonomy could not have supplied', async () => {
    const season = await getSeason();
    expect(resolveSelection(season, { dungeon: 10658, className: 'DemonHunter', specName: 'Devourer' }).specName).toBe('Devourer');
  });
});

const Q = {
  encounterID: 10658,
  className: 'DemonHunter',
  specName: 'Havoc',
  metric: 'dps' as const,
  difficultyId: 10,
};

describe('fetchRankingPage', () => {
  it('sends the season difficulty and a typed metric, and TTL-caches the page', async () => {
    await fetchRankingPage(Q, 1);
    const [, vars, opts] = callsTo(DUNGEON_RANKINGS_QUERY)[0] as [string, Record<string, unknown>, Opts];
    expect(vars).toEqual({
      encounterID: 10658,
      className: 'DemonHunter',
      specName: 'Havoc',
      metric: 'dps',
      difficulty: 10,
      page: 1,
    });
    // Rankings are MUTABLE: caching them immutably would serve a frozen leaderboard.
    expect(opts.ttlMs).toBeGreaterThan(0);
    expect(opts.ttlMs).toBeLessThanOrEqual(10 * 60 * 1000);
  });

  it('offsets rank by page, since rank is positional', async () => {
    const out = await fetchRankingPage(Q, 3);
    expect(out.rows[0].rank).toBe(201);
  });

  it('survives an encounter that does not resolve', async () => {
    mock.mockImplementation(async () => ({ worldData: { encounter: null } }));
    const out = await fetchRankingPage(Q, 1);
    expect(out.rows).toHaveLength(0); // a skip, never a throw
  });
});

describe('scanRankings', () => {
  const page = (rows: unknown[], hasMorePages: boolean) => ({ page: 1, hasMorePages, count: rows.length, rankings: rows });

  it('stops as soon as it has enough candidates', async () => {
    await scanRankings(Q, { want: 2, maxRowsScanned: 300 });
    expect(callsTo(DUNGEON_RANKINGS_QUERY)).toHaveLength(1); // the first page already suffices
  });

  it('walks further pages when a page cannot satisfy `want`', async () => {
    // Each page must serve DISTINCT rows: serving the same two every page is a legitimate dedupe
    // to 2, which is the parser working, not the scan failing.
    const named = (rankings.rankings as Array<{ hidden?: boolean }>).filter((r) => !r.hidden);
    let n = 0;
    mock.mockImplementation(async (query: string) => {
      if (query === DUNGEON_RANKINGS_QUERY) {
        const slice = named.slice(n * 2, n * 2 + 2);
        n++;
        return { worldData: { encounter: { id: 1, name: 'd', characterRankings: page(slice, n * 2 < named.length) } } };
      }
      throw new Error('unstubbed');
    });
    const out = await scanRankings(Q, { want: 5, maxRowsScanned: 300 });
    expect(n).toBeGreaterThan(1); // more than one page walked
    expect(out.rows.length).toBeGreaterThanOrEqual(5);
  });

  it('honours maxRowsScanned so a thin leaderboard cannot page forever', async () => {
    const rows = rankings.rankings as unknown[];
    mock.mockImplementation(async () => ({
      worldData: { encounter: { id: 1, name: 'd', characterRankings: page(rows.slice(0, 1), true) } },
    }));
    const out = await scanRankings(Q, { want: 999, maxRowsScanned: 5 });
    expect(out.rowsScanned).toBeLessThanOrEqual(6); // the cap is checked after each page
    expect(out.rows.length).toBeLessThan(999);
  });

  it('stops on an exhausted leaderboard rather than looping', async () => {
    mock.mockImplementation(async () => ({
      worldData: { encounter: { id: 1, name: 'd', characterRankings: page([], true) } },
    }));
    const out = await scanRankings(Q, { want: 10, maxRowsScanned: 300 });
    expect(out.rows).toHaveLength(0);
    expect(callsTo(DUNGEON_RANKINGS_QUERY)).toHaveLength(1);
  });

  it('reports row_cap when the walk hits maxRowsScanned without satisfying want', async () => {
    // Reserve-before-spend now lives in the board gate (wclRequest), tested at the graphql layer in
    // board-gate.test.ts. Here we pin the OTHER honest-reporting contract: a walk stopped by the
    // row ceiling says row_cap, not exhausted.
    const rows = rankings.rankings as unknown[];
    mock.mockImplementation(async () => ({
      worldData: { encounter: { id: 1, name: 'd', characterRankings: page(rows.slice(0, 1), true) } },
    }));
    const out = await scanRankings(Q, { want: 999, maxRowsScanned: 3 });
    expect(out.stopReason).toBe('row_cap');
  });

  it('reports satisfied when it has enough, and exhausted when the leaderboard ends', async () => {
    const satisfied = await scanRankings(Q, { want: 1, maxRowsScanned: 300 });
    expect(satisfied.stopReason).toBe('satisfied');

    mock.mockImplementation(async () => ({
      worldData: { encounter: { id: 1, name: 'd', characterRankings: page([], false) } },
    }));
    const exhausted = await scanRankings(Q, { want: 10, maxRowsScanned: 300 });
    expect(exhausted.stopReason).toBe('exhausted');
  });

  it('skips hidden rows and reports them', async () => {
    const out = await scanRankings(Q, { want: 99, maxRowsScanned: 300 });
    expect(out.skipped.length).toBeGreaterThan(0);
    for (const s of out.skipped) expect(s.reason).toBe('hidden');
  });

  it('preserves WCL order and the repeated attempts within it', async () => {
    const out = await scanRankings(Q, { want: 99, maxRowsScanned: 300 });
    expect(out.rows.map((r) => r.rank)).toEqual([...out.rows.map((r) => r.rank)].sort((a, b) => a - b));
    expect(out.sameBracket).toHaveLength(0); // the fixture's repeats are all at different brackets
  });

  it('judges `want` against the DEDUPED count, so a page of duplicates does not stop early', async () => {
    // A first page that is mostly exact duplicates collapses BELOW want after deduping, and a second
    // page IS available. Testing raw length against want would report satisfied and return short.
    const named = (rankings.rankings as Array<{ hidden?: boolean }>).filter((r) => !r.hidden);
    const dupPage = [named[0], named[0], named[0]]; // three copies of one run -> dedupes to 1
    let n = 0;
    mock.mockImplementation(async (query: string) => {
      if (query === DUNGEON_RANKINGS_QUERY) {
        n++;
        return { worldData: { encounter: { id: 1, name: 'd', characterRankings: n === 1 ? page(dupPage, true) : page(named.slice(1, 4), false) } } };
      }
      throw new Error('unstubbed');
    });
    const out = await scanRankings(Q, { want: 2, maxRowsScanned: 300 });
    expect(n).toBe(2); // it fetched page 2 rather than stopping on the raw count of page 1
    expect(out.rows.length).toBeGreaterThanOrEqual(2);
  });

  it('getRankings returns parsed, deduped rows without resolving any report', async () => {
    const out = await getRankings({ dungeon: 10658, className: 'DemonHunter', specName: 'Havoc', metric: 'dps' });
    expect(out.rows.length).toBeGreaterThan(0);
    expect(out.season.zoneId).toBe(47);
    expect(out).toHaveProperty('hasMorePages');
    // Resolution-only queries must NOT be issued by the lightweight rankings endpoint.
    expect(callsTo(REPORT_QUERY)).toHaveLength(0);
    expect(mock.mock.calls.filter(([q]) => q === PLAYER_DETAILS_QUERY)).toHaveLength(0);
  });

  it('dedupes across the whole scan, not per page, so a repeat cannot straddle pages', async () => {
    const rows = rankings.rankings as unknown[];
    const first = rows.filter((r) => !(r as { hidden?: boolean }).hidden)[0];
    let n = 0;
    mock.mockImplementation(async () => {
      n++;
      // The SAME row served on two consecutive pages.
      return { worldData: { encounter: { id: 1, name: 'd', characterRankings: page([first], n < 2) } } };
    });
    const out = await scanRankings(Q, { want: 5, maxRowsScanned: 300 });
    expect(out.rows).toHaveLength(1); // collapsed across the page boundary
  });
});
