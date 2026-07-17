import { describe, it, expect, beforeEach, vi } from 'vitest';
import { readFileSync, mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

/**
 * The REQUEST gate for the single-shot own-run / pinned-run endpoints (docs/SPEC-MPLUS-COMPARE.md §9
 * rework). own-run.test.ts mocks wclRequest, so it cannot see whether an abandoned request keeps
 * spending: it would stay green even if the gate were absent. Here we mock at the graphql layer and
 * count real requests, proving a superseded/abandoned caller schedules no further stages, while the
 * shared in-flight socket still completes and caches.
 */

process.env.CACHE_DB_PATH = join(mkdtempSync(join(tmpdir(), 'prt-reqgate-')), 'test.sqlite');

const { requestMock } = vi.hoisted(() => ({ requestMock: vi.fn() }));
vi.mock('graphql-request', () => ({ GraphQLClient: class { request = requestMock; } }));
vi.mock('../../src/wcl/auth.js', () => ({ getAccessToken: vi.fn(async () => 'test-token') }));

const { buildPinnedRow, getOwnRuns } = await import('../../src/services/mplusCompare.js');
const { wclRequest } = await import('../../src/wcl/client.js');
const { runInRequest, RequestGate, RequestAbortedError } = await import('../../src/wcl/requestContext.js');
const { configureUpstream } = await import('../../src/wcl/upstream.js');
const { clearCache } = await import('../../src/cache/db.js');
const { MPLUS_SEASON_QUERY, MPLUS_CLASSES_QUERY, REPORT_QUERY, AFFIXES_QUERY, PLAYER_DETAILS_QUERY, EVENTS_BY_ACTOR_QUERY } =
  await import('../../src/wcl/queries.js');

const fixtures = fileURLToPath(new URL('../fixtures/wcl/', import.meta.url));
const load = <T>(n: string): T => JSON.parse(readFileSync(`${fixtures}${n}.json`, 'utf8')) as T;
const seasonZones = load<{ zones: unknown[] }>('season-zones');
const classes = load<{ classes: unknown[] }>('classes');
const report = load<Record<string, unknown>>('report-query');
const playerDetails = load<Record<string, unknown>>('playerDetails-combatantInfo');
const casts = load<Array<{ sourceID: number }>>('casts-fight-scoped');

const CODE = 'FIXTURECODE00';
const DUNGEON = 10658;
const pinned = { code: CODE, fightID: 4, actorId: 4, dungeon: DUNGEON, className: 'DemonHunter', specName: 'Havoc' };

const familyOf = (q: string) =>
  q === MPLUS_SEASON_QUERY ? 'season'
  : q === MPLUS_CLASSES_QUERY ? 'classes'
  : q === REPORT_QUERY ? 'report'
  : q === AFFIXES_QUERY ? 'affixes'
  : q === PLAYER_DETAILS_QUERY ? 'playerDetails'
  : q === EVENTS_BY_ACTOR_QUERY ? 'events'
  : 'unknown';
const calls = (family: string) => requestMock.mock.calls.filter(([q]) => familyOf(q as string) === family);
const tick = () => new Promise((r) => setTimeout(r, 0));

/** Serve every family the pinned/own-run path needs; `onFamily` may abort mid-flight. */
function install(onFamily?: (family: string) => void) {
  requestMock.mockImplementation(async (query: string, variables: Record<string, unknown>) => {
    const family = familyOf(query);
    onFamily?.(family);
    switch (family) {
      case 'season': return { worldData: { zones: seasonZones.zones } };
      case 'classes': return { gameData: { classes: classes.classes } };
      case 'report': return { reportData: { report } };
      case 'affixes': return { gameData: { affixes: [{ id: 9, name: 'Tyrannical', icon: 'a.jpg' }] } };
      case 'playerDetails': return { reportData: { report: { playerDetails } } };
      case 'events': {
        const data = variables.dataType === 'Deaths' ? [] : casts.map((e) => ({ ...e, sourceID: variables.sourceID }));
        return { reportData: { report: { events: { data, nextPageTimestamp: null } } } };
      }
      default: throw new Error(`unstubbed: ${query.slice(0, 40)}`);
    }
  });
}

beforeEach(() => {
  requestMock.mockReset();
  clearCache();
  configureUpstream({ maxConcurrent: 8, capacity: 100_000 });
});

describe('RequestGate (contracts C + D)', () => {
  it('throwIfStopped throws only once the signal aborts', () => {
    const ac = new AbortController();
    const g = new RequestGate(ac.signal);
    expect(() => g.throwIfStopped()).not.toThrow();
    ac.abort();
    expect(() => g.throwIfStopped()).toThrow(RequestAbortedError);
  });

  it('raceAwait rejects on abort but leaves the flight running (never aborts the shared socket)', async () => {
    const ac = new AbortController();
    const g = new RequestGate(ac.signal);
    let settled = false;
    const flight = new Promise((res) => setTimeout(() => { settled = true; res('done'); }, 30));
    const raced = g.raceAwait(flight);
    ac.abort();
    await expect(raced).rejects.toBeInstanceOf(RequestAbortedError);
    expect(settled).toBe(false); // the flight was NOT cancelled
    await flight;
    expect(settled).toBe(true); // it completed on its own
  });

  it('with no signal it is a pure passthrough', async () => {
    const g = new RequestGate(undefined);
    expect(() => g.throwIfStopped()).not.toThrow();
    await expect(g.raceAwait(Promise.resolve(7))).resolves.toBe(7);
  });
});

describe('an abandoned pinned/own-run request stops scheduling (through the REAL wclRequest)', () => {
  it('a PRE-ABORTED pinned request issues ZERO WCL calls', async () => {
    install();
    const ac = new AbortController();
    ac.abort();
    await expect(runInRequest(ac.signal, () => buildPinnedRow(pinned))).rejects.toBeInstanceOf(RequestAbortedError);
    expect(requestMock).not.toHaveBeenCalled(); // not even season
  });

  it('a PRE-ABORTED own-run (stage 1) issues ZERO WCL calls', async () => {
    install();
    const ac = new AbortController();
    ac.abort();
    await expect(runInRequest(ac.signal, () => getOwnRuns(CODE))).rejects.toBeInstanceOf(RequestAbortedError);
    expect(requestMock).not.toHaveBeenCalled();
  });

  it('aborting after the report stops every later stage (affixes, playerDetails, casts, deaths)', async () => {
    const ac = new AbortController();
    install((family) => { if (family === 'report') ac.abort(); }); // caller leaves once metadata is in flight
    await expect(runInRequest(ac.signal, () => buildPinnedRow(pinned))).rejects.toBeInstanceOf(RequestAbortedError);

    expect(calls('report')).toHaveLength(1); // the in-flight one completed...
    expect(calls('affixes')).toHaveLength(0); // ...but the NESTED affix join never scheduled
    expect(calls('playerDetails')).toHaveLength(0);
    expect(calls('events')).toHaveLength(0); // no casts, no deaths after the abort
  });

  it('stops AWAITING promptly on abort, and the in-flight fetch still completes and caches', async () => {
    // The C contract: the caller stops waiting immediately, but the shared socket is not aborted — it
    // finishes and populates the cache for the next caller.
    let releaseSeason!: (v: unknown) => void;
    const seasonPending = new Promise((r) => (releaseSeason = r));
    let seasonCalls = 0;
    requestMock.mockImplementation(async (query: string) => {
      if (familyOf(query) === 'season') { seasonCalls++; return seasonPending; }
      throw new Error('should not get past the pending season');
    });

    const ac = new AbortController();
    const p = runInRequest(ac.signal, () => wclRequest(MPLUS_SEASON_QUERY, {}));
    await tick(); // now awaiting the season request
    ac.abort();
    await expect(p).rejects.toBeInstanceOf(RequestAbortedError); // resolves NOW, not at the 30s socket timeout

    releaseSeason({ worldData: { zones: seasonZones.zones } });
    await tick();
    expect(seasonCalls).toBe(1); // the orphaned flight completed

    // A later caller is served from that cache, with no second upstream call.
    const again = await wclRequest(MPLUS_SEASON_QUERY, {});
    expect(again).toBeTruthy();
    expect(seasonCalls).toBe(1);
  });
});
