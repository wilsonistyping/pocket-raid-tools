import { describe, it, expect, beforeEach, vi } from 'vitest';
import { readFileSync, mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

/**
 * The board gate, through the REAL wclRequest (docs/SPEC-MPLUS-COMPARE.md §5).
 *
 * board.test.ts mocks wclRequest, so the gate is invisible there — it would stay green even if the
 * gate were deleted, the same blind spot the step-4 review caught. Here we mock at the graphql
 * layer and count real GraphQLClient.request calls, so reserve-before-spend and stop-scheduling are
 * genuinely tested against the path production uses.
 */

process.env.CACHE_DB_PATH = join(mkdtempSync(join(tmpdir(), 'prt-gate-')), 'test.sqlite');

const { requestMock } = vi.hoisted(() => ({ requestMock: vi.fn() }));
vi.mock('graphql-request', () => ({ GraphQLClient: class { request = requestMock; } }));
vi.mock('../../src/wcl/auth.js', () => ({ getAccessToken: vi.fn(async () => 'test-token') }));

const { buildCompareBoard } = await import('../../src/services/mplusCompare.js');
const { getSeason } = await import('../../src/services/mplusSeason.js');
const { wclRequest } = await import('../../src/wcl/client.js');
const { BoardGate, runInBoard } = await import('../../src/wcl/boardContext.js');
const { configureUpstream } = await import('../../src/wcl/upstream.js');
const { clearCache } = await import('../../src/cache/db.js');

function deferred<T>() {
  let resolve!: (v: T) => void;
  const promise = new Promise<T>((r) => (resolve = r));
  return { promise, resolve };
}
const tick = () => new Promise((r) => setTimeout(r, 0));
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const { MPLUS_SEASON_QUERY, MPLUS_CLASSES_QUERY, DUNGEON_RANKINGS_QUERY, REPORT_QUERY, AFFIXES_QUERY, PLAYER_DETAILS_QUERY, EVENTS_BY_ACTOR_QUERY } =
  await import('../../src/wcl/queries.js');

const fixtures = fileURLToPath(new URL('../fixtures/wcl/', import.meta.url));
const load = <T>(n: string): T => JSON.parse(readFileSync(`${fixtures}${n}.json`, 'utf8')) as T;
const seasonZones = load<{ zones: unknown[] }>('season-zones');
const classes = load<{ classes: unknown[] }>('classes');
const report = load<Record<string, unknown>>('report-query');
const casts = load<Array<{ sourceID: number }>>('casts-fight-scoped');

const DUNGEON = 10658;
const familyOf = (q: string) =>
  q === MPLUS_SEASON_QUERY ? 'season'
  : q === MPLUS_CLASSES_QUERY ? 'classes'
  : q === DUNGEON_RANKINGS_QUERY ? 'rankings'
  : q === REPORT_QUERY ? 'report'
  : q === AFFIXES_QUERY ? 'affixes'
  : q === PLAYER_DETAILS_QUERY ? 'playerDetails'
  : q === EVENTS_BY_ACTOR_QUERY ? 'events'
  : 'unknown';
const calls = (family: string) => requestMock.mock.calls.filter(([q]) => familyOf(q as string) === family);

const rankRow = (o: { name?: string; code?: string; amount?: number } = {}) => ({
  name: o.name ?? 'Aeliniel',
  class: 'DemonHunter',
  spec: 'Havoc',
  amount: o.amount ?? 250_000,
  bracketData: 23,
  hardModeLevel: 23,
  duration: 1_700_000,
  startTime: 1_783_000_000_000,
  report: { code: o.code ?? 'C0', fightID: 4, startTime: 1 },
  server: { id: 1, name: 'Ravenhold', region: 'EU' },
});
const rankingsPage = (rows: unknown[], hasMorePages = false) => ({ page: 1, hasMorePages, count: rows.length, rankings: rows });

interface Hooks {
  rows: unknown[];
  hasMorePages?: boolean;
  onFamily?: (family: string, n: number) => void;
  reportError?: string;
  emptyPlayerDetails?: boolean;
}
function install({ rows, hasMorePages = false, onFamily, reportError, emptyPlayerDetails }: Hooks) {
  const seen: Record<string, number> = {};
  requestMock.mockImplementation(async (query: string) => {
    const family = familyOf(query);
    seen[family] = (seen[family] ?? 0) + 1;
    onFamily?.(family, seen[family]); // a hook may abort mid-flight
    switch (family) {
      case 'season': return { worldData: { zones: seasonZones.zones } };
      case 'classes': return { gameData: { classes: classes.classes } };
      case 'rankings': return { worldData: { encounter: { id: DUNGEON, name: 'd', characterRankings: rankingsPage(rows, hasMorePages) } } };
      case 'report':
        if (reportError) throw new Error(reportError);
        return { reportData: { report } };
      case 'affixes': return { gameData: { affixes: [{ id: 9, name: 'Tyrannical', icon: 'a.jpg' }] } };
      case 'playerDetails':
        return { reportData: { report: { playerDetails: { data: { playerDetails: emptyPlayerDetails ? {} : { dps: [{ id: 4, name: 'Aeliniel', server: 'Ravenhold', region: 'EU', icon: 'DemonHunter-Havoc', specs: [{ spec: 'Havoc', count: 1 }] }] } } } } } };
      case 'events':
        return { reportData: { report: { events: { data: casts.map((e) => ({ ...e, sourceID: 4 })), nextPageTimestamp: null } } } };
      default: throw new Error(`unstubbed: ${query.slice(0, 40)}`);
    }
  });
}

const request = { dungeon: DUNGEON, className: 'DemonHunter', specName: 'Havoc', metric: 'dps' as const, n: 5 };

beforeEach(() => {
  requestMock.mockReset();
  clearCache(); // each case starts genuinely cold
  configureUpstream({ maxConcurrent: 8, capacity: 100_000 }); // don't let the guard throttle the test
});

describe('cancellation reaches the true boundary', () => {
  it('a PRE-ABORTED board issues ZERO WCL calls', async () => {
    install({ rows: [rankRow()] });
    const ac = new AbortController();
    ac.abort();
    const board = await buildCompareBoard({ ...request, signal: ac.signal });

    expect(requestMock).not.toHaveBeenCalled(); // not even season
    expect(board.entries).toHaveLength(0);
    expect(board.scan.stoppedBy).toBe('aborted');
  });

  it('aborting after ranking page 1 prevents page 2', async () => {
    const ac = new AbortController();
    install({
      rows: [rankRow({ code: 'A' })],
      hasMorePages: true, // the scan would page again...
      onFamily: (family) => {
        if (family === 'rankings') ac.abort(); // ...but the client leaves after page 1
      },
    });
    await buildCompareBoard({ ...request, n: 25, signal: ac.signal });
    expect(calls('rankings')).toHaveLength(1); // page 2 was never fetched
  });

  it('aborting after report metadata prevents that candidate\'s event fetches', async () => {
    const ac = new AbortController();
    install({
      rows: [rankRow()],
      onFamily: (family) => {
        if (family === 'report') ac.abort();
      },
    });
    const board = await buildCompareBoard({ ...request, signal: ac.signal });
    expect(calls('report')).toHaveLength(1);
    expect(calls('events')).toHaveLength(0); // no casts, no deaths after the abort
    expect(board.entries).toHaveLength(0);
  });

  it('stops AWAITING promptly on abort, then the in-flight request still completes and caches', async () => {
    // The contract the step-6 gate missed: it checked before starting a fetch, then awaited without
    // racing the abort, so a pending request could pin the board until the 30s socket timeout.
    let releaseSeason!: (v: unknown) => void;
    const seasonPending = new Promise((r) => (releaseSeason = r));
    let seasonCalls = 0;
    requestMock.mockImplementation(async (query: string) => {
      if (familyOf(query) === 'season') {
        seasonCalls++;
        return seasonPending; // never resolves until we release it
      }
      if (familyOf(query) === 'classes') return { gameData: { classes: classes.classes } };
      throw new Error('should not get past the pending season');
    });

    const ac = new AbortController();
    const boardP = buildCompareBoard({ ...request, signal: ac.signal });
    await new Promise((r) => setTimeout(r, 0)); // board is now awaiting the season request
    ac.abort();

    // The board resolves NOW, while the season request is still pending. If the await were not
    // raced, this line would hang until the request resolved (it never does here).
    const board = await boardP;
    expect(board.scan.stoppedBy).toBe('aborted');
    expect(board.season).toBeNull(); // discovery never completed: honestly absent, not zeroed

    // The in-flight request was NOT cancelled: releasing it completes the flight and caches it.
    releaseSeason({ worldData: { zones: seasonZones.zones } });
    await tick();
    expect(seasonCalls).toBe(1);

    // Prove the claim: a LATER caller is served from that cache, with no second upstream call.
    const season = await getSeason();
    expect(season.zoneId).toBe(47);
    expect(seasonCalls).toBe(1); // still one: the orphan's result populated the cache
  });

  it('stops AWAITING on the DEADLINE too, not only on abort', async () => {
    // The abort path exercised raceAwait via a caller signal; the deadline is the other trigger.
    // A short board deadline with a season request that never resolves must stop the board promptly.
    requestMock.mockImplementation(async (query: string) => {
      if (familyOf(query) === 'season') return new Promise(() => {}); // never resolves
      throw new Error('should not get past the pending season');
    });
    const board = await buildCompareBoard({ ...request, deadlineMs: 20 });
    expect(board.scan.stoppedBy).toBe('deadline'); // raceAwait fired on the deadline, not a hang
    expect(board.season).toBeNull();
  });

  it('an already-started fetch still completes and populates the cache', async () => {
    // A board runs to completion; a second identical board is fully served from cache: the fetches
    // the first board started ran to completion (WCL was billed) and cached, per the gate rule that
    // a caller signal never cancels an in-flight socket.
    install({ rows: [rankRow()] });
    const first = await buildCompareBoard({ ...request, n: 1 });
    expect(first.entries).toHaveLength(1);
    expect(first.scan.predictedPointsSpent).toBeGreaterThan(0);

    requestMock.mockClear();
    const second = await buildCompareBoard({ ...request, n: 1 });
    expect(requestMock).not.toHaveBeenCalled(); // everything hit cache
    expect(second.scan.predictedPointsSpent).toBe(0); // a fully-cached board is free
  });
});

describe('a timed-out candidate schedules no further NESTED fetches', () => {
  it('does not request event page 2 after timing out on page 1', async () => {
    // Release page 1 (with a nextPageTimestamp) only AFTER the candidate has timed out. The orphan
    // fetchEvents loop would then try page 2; the candidate signal must block it at wclRequest.
    const castsPage1 = deferred<unknown>();
    const castStarts: number[] = [];
    requestMock.mockImplementation(async (query: string, variables: Record<string, unknown>) => {
      switch (familyOf(query)) {
        case 'season': return { worldData: { zones: seasonZones.zones } };
        case 'classes': return { gameData: { classes: classes.classes } };
        case 'rankings': return { worldData: { encounter: { id: DUNGEON, name: 'd', characterRankings: rankingsPage([rankRow()]) } } };
        case 'report': return { reportData: { report } };
        case 'affixes': return { gameData: { affixes: [] } };
        case 'events': {
          if (variables.dataType === 'Deaths') return { reportData: { report: { events: { data: [], nextPageTimestamp: null } } } };
          castStarts.push(variables.start as number);
          // Page 1 (initial start) is a deferred, released after the timeout; page 2 would carry a
          // different start and must never be requested.
          if (castStarts.length === 1) return castsPage1.promise;
          return { reportData: { report: { events: { data: [], nextPageTimestamp: null } } } };
        }
        default: throw new Error(`unstubbed: ${query.slice(0, 40)}`);
      }
    });

    const boardP = buildCompareBoard({ ...request, n: 1, candidateTimeoutMs: 15 });
    await sleep(40); // let the candidate time out while casts page 1 is pending
    castsPage1.resolve({ reportData: { report: { events: { data: [], nextPageTimestamp: 999 } } } }); // page 2 available
    const board = await boardP;
    await sleep(10); // give any orphan a chance to (wrongly) schedule page 2

    expect(castStarts).toHaveLength(1); // page 2 (start=999) was never requested
    expect(board.scan.skipped.some((s) => s.reason === 'timeout')).toBe(true);
  });

  it('does not fetch affixes after timing out on the report inside getReportMeta', async () => {
    // getReportMeta fetches the report, then joins affixes. If the report resolves only AFTER the
    // candidate timed out, the affix fetch (a NESTED schedule the stage checkpoints could not see)
    // must be blocked.
    const reportPending = deferred<unknown>();
    let reportCalls = 0;
    let affixCalls = 0;
    requestMock.mockImplementation(async (query: string) => {
      switch (familyOf(query)) {
        case 'season': return { worldData: { zones: seasonZones.zones } };
        case 'classes': return { gameData: { classes: classes.classes } };
        case 'rankings': return { worldData: { encounter: { id: DUNGEON, name: 'd', characterRankings: rankingsPage([rankRow()]) } } };
        case 'report': { reportCalls++; return reportPending.promise; }
        case 'affixes': { affixCalls++; return { gameData: { affixes: [] } }; }
        default: throw new Error(`unstubbed: ${query.slice(0, 40)}`);
      }
    });

    const boardP = buildCompareBoard({ ...request, n: 1, candidateTimeoutMs: 15 });
    await sleep(40); // candidate times out while the report is pending
    reportPending.resolve({ reportData: { report } }); // report has keystoneAffixes -> would join affixes
    await boardP;
    await sleep(10);

    expect(reportCalls).toBe(1);
    expect(affixCalls).toBe(0); // the nested affix fetch never started after the timeout
  });
});

describe('cost is reserved before it is spent', () => {
  it('stops at the cost cap and reports it, before walking every candidate', async () => {
    // Many distinct uncached reports that never resolve (playerDetails empty): each costs report +
    // fallback playerDetails but fills no row, so the per-board point cap is what stops the board.
    const rows = Array.from({ length: 40 }, (_, i) => rankRow({ name: 'Nobody', code: `C${i}` }));
    install({ rows, emptyPlayerDetails: true });

    const board = await buildCompareBoard({ ...request, n: 25 });

    expect(board.scan.stoppedBy).toBe('cost_cap');
    expect(board.scan.predictedPointsSpent).toBeLessThanOrEqual(150);
    expect(board.scan.candidatesResolved).toBeLessThan(40); // it gave up before the candidate cap
    expect(calls('report').length).toBeLessThan(40);
  });

  it('charges a RETRY: two real executions of the same query pay twice, not once', async () => {
    // The step-6 gate remembered a cache key for the board's whole lifetime, so a failed fetch and
    // its retry (or two sequential refresh:true calls) did two upstream requests but charged one.
    // Charging in the coalesce owner path fixes it: a follower is free, a later execution pays.
    requestMock.mockResolvedValue({ worldData: { zones: seasonZones.zones } });
    const gate = new BoardGate(1000, Number.MAX_SAFE_INTEGER, undefined, () => 0, 25_000);

    await runInBoard(gate, async () => {
      await wclRequest(MPLUS_SEASON_QUERY, {}, { refresh: true });
      const afterFirst = gate.spent;
      expect(afterFirst).toBeGreaterThan(0); // the first execution actually charged
      await wclRequest(MPLUS_SEASON_QUERY, {}, { refresh: true }); // a second real execution
      expect(gate.spent).toBe(afterFirst * 2); // charged AGAIN, not deduped as "already reserved"
    });
    expect(requestMock).toHaveBeenCalledTimes(2); // two real upstream requests
  });

  it('charges a shared report ONCE even when several candidates need it', async () => {
    // Two ranking rows, same report code, different players -> one report fetch, charged once.
    const twoDh = { ...report, masterData: { ...(report as { masterData: { actors: Array<Record<string, unknown>> } }).masterData, actors: (report as { masterData: { actors: Array<Record<string, unknown>> } }).masterData.actors.map((a) => (a.id === 5 ? { ...a, name: 'Emberlyn', subType: 'DemonHunter' } : a)) } };
    requestMock.mockReset();
    requestMock.mockImplementation(async (query: string) => {
      switch (familyOf(query)) {
        case 'season': return { worldData: { zones: seasonZones.zones } };
        case 'classes': return { gameData: { classes: classes.classes } };
        case 'rankings': return { worldData: { encounter: { id: DUNGEON, name: 'd', characterRankings: rankingsPage([rankRow({ name: 'Aeliniel', code: 'SHARED' }), rankRow({ name: 'Emberlyn', code: 'SHARED' })]) } } };
        case 'report': return { reportData: { report: twoDh } };
        case 'affixes': return { gameData: { affixes: [] } };
        case 'events': return { reportData: { report: { events: { data: [], nextPageTimestamp: null } } } };
        default: throw new Error(`unstubbed: ${query.slice(0, 40)}`);
      }
    });

    const board = await buildCompareBoard({ ...request, n: 2 });
    expect(board.entries).toHaveLength(2); // two players resolved
    expect(calls('report')).toHaveLength(1); // but the shared report was fetched (and charged) once
  });
});
