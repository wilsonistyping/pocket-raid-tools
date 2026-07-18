import { describe, it, expect, beforeEach, vi } from 'vitest';
import { readFileSync, mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

/**
 * The own-run / pinned-run HANDLER wiring, through the REAL Hono app AND the REAL wclRequest (§9
 * rework). own-run-gate.test.ts calls runInRequest directly, so it cannot see whether the handlers
 * actually wrap their services or map an abort to 499 — removing a handler's runInRequest, or
 * swapping abortOr for fail, would stay green there. Here app.request drives the production route with
 * a caller AbortSignal on `c.req.raw`, proving: an aborted caller reaches the gate, schedules no
 * further GraphQL work, and gets a 499 (not a 200 body, not a 502).
 */

process.env.VITEST = '1'; // index.ts skips serve() under this
process.env.CACHE_DB_PATH = join(mkdtempSync(join(tmpdir(), 'prt-routes-gate-')), 'test.sqlite');

const { requestMock } = vi.hoisted(() => ({ requestMock: vi.fn() }));
vi.mock('graphql-request', () => ({ GraphQLClient: class { request = requestMock; } }));
vi.mock('../../src/wcl/auth.js', () => ({ getAccessToken: vi.fn(async () => 'test-token'), verifyAuth: vi.fn() }));

const { app } = await import('../../src/index.js');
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
const familyOf = (q: string) =>
  q === MPLUS_SEASON_QUERY ? 'season'
  : q === MPLUS_CLASSES_QUERY ? 'classes'
  : q === REPORT_QUERY ? 'report'
  : q === AFFIXES_QUERY ? 'affixes'
  : q === PLAYER_DETAILS_QUERY ? 'playerDetails'
  : q === EVENTS_BY_ACTOR_QUERY ? 'events'
  : 'unknown';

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

// Distinct client IP per request so the per-IP rate limiter (shared module state) does not 429 a
// later test with an earlier one's count. Signal + headers live on the Request so c.req.raw carries them.
let ip = 0;
const call = (path: string, signal?: AbortSignal) =>
  app.request(new Request(`http://localhost${path}`, { headers: { 'x-forwarded-for': `10.2.0.${ip++ % 250}` }, ...(signal ? { signal } : {}) }));

const ENDPOINTS = {
  ownRun: `/api/mplus/own-run?code=${CODE}`,
  players: `/api/mplus/own-run/players?code=${CODE}&fightID=4`,
  pinned: `/api/mplus/pinned-run?code=${CODE}&fightID=4&actorId=4&dungeon=10658&class=DemonHunter&spec=Havoc`,
};

beforeEach(() => {
  requestMock.mockReset();
  clearCache();
  configureUpstream({ maxConcurrent: 8, capacity: 100_000 });
});

describe('own-run / pinned-run routes are wrapped by the request gate', () => {
  it('serve the happy path (200) when nothing aborts — the gate is transparent', async () => {
    install();
    expect((await call(ENDPOINTS.ownRun)).status).toBe(200);
    expect((await call(ENDPOINTS.players)).status).toBe(200);
    expect((await call(ENDPOINTS.pinned)).status).toBe(200);
  });

  it.each([
    ['own-run (stage 1)', 'ownRun'],
    ['own-run/players (stage 2)', 'players'],
    ['pinned-run', 'pinned'],
  ] as const)('a PRE-ABORTED %s reaches the gate: 499, ZERO GraphQL work', async (_label, key) => {
    install();
    const ac = new AbortController();
    ac.abort();
    const res = await call(ENDPOINTS[key], ac.signal);
    expect(res.status).toBe(499); // abortOr mapped RequestAbortedError, not a 200 body or a 502
    expect(requestMock).not.toHaveBeenCalled(); // the handler's runInRequest stopped it before any fetch
  });

  it('an IN-FLIGHT abort on pinned-run stops after the first stage (no cascade), still 499', async () => {
    const ac = new AbortController();
    install(() => ac.abort()); // the caller leaves the moment the first upstream call starts
    const res = await call(ENDPOINTS.pinned, ac.signal);
    expect(res.status).toBe(499);
    // Only the first stage ran; season->classes->report->affixes->playerDetails->events did NOT cascade.
    expect(requestMock).toHaveBeenCalledTimes(1);
  });
});
