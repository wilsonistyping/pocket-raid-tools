import { describe, it, expect, beforeEach, vi } from 'vitest';
import { readFileSync, mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

/**
 * Route-level contracts through the real Hono app (docs/SPEC-MPLUS-COMPARE.md §5, §6).
 *
 * The app is imported and driven with app.request(); it does not bind a socket under vitest. The
 * malformed-n rejection was an admitted-but-untested contract from the previous round.
 */

process.env.VITEST = '1'; // index.ts skips serve() under this
process.env.CACHE_DB_PATH = join(mkdtempSync(join(tmpdir(), 'prt-routes-')), 'test.sqlite');

vi.mock('../../src/wcl/client.js', () => ({ wclRequest: vi.fn(), isCached: vi.fn(() => false) }));

const { wclRequest } = await import('../../src/wcl/client.js');
const { app } = await import('../../src/index.js');
const { MPLUS_SEASON_QUERY, MPLUS_CLASSES_QUERY, DUNGEON_RANKINGS_QUERY } = await import('../../src/wcl/queries.js');

const fixtures = fileURLToPath(new URL('../fixtures/wcl/', import.meta.url));
const load = <T>(n: string): T => JSON.parse(readFileSync(`${fixtures}${n}.json`, 'utf8')) as T;
const seasonZones = load<{ zones: unknown[] }>('season-zones');
const classes = load<{ classes: unknown[] }>('classes');
const rankings = load<{ rankings: unknown[] }>('rankings-havoc-pitofsaron');

const mock = vi.mocked(wclRequest);
beforeEach(() => {
  mock.mockReset();
  mock.mockImplementation(async (query: string) => {
    if (query === MPLUS_SEASON_QUERY) return { worldData: { zones: seasonZones.zones } };
    if (query === MPLUS_CLASSES_QUERY) return { gameData: { classes: classes.classes } };
    if (query === DUNGEON_RANKINGS_QUERY) return { worldData: { encounter: { id: 10658, name: 'd', characterRankings: { page: 1, hasMorePages: false, count: rankings.rankings.length, rankings: rankings.rankings } } } };
    throw new Error('unstubbed');
  });
});

// Each request gets a distinct client IP, so the per-IP rate limiter (shared module state across
// app.request calls) does not accumulate one test's requests into a 429 for the next.
let ip = 0;
const req = (path: string) => app.request(path, { headers: { 'x-forwarded-for': `10.0.0.${ip++ % 250}` } });

const base = '/api/mplus/compare?dungeon=10658&class=DemonHunter&spec=Havoc';

describe('GET /api/mplus/compare validation', () => {
  it('rejects a malformed n rather than silently running an n=25 board', async () => {
    for (const bad of ['abc', '1.5', '0', '26', '-3']) {
      const res = await req(`${base}&n=${encodeURIComponent(bad)}`);
      expect(res.status, `n=${bad}`).toBe(400);
      const body = (await res.json()) as { error?: string };
      expect(body.error).toMatch(/n must be an integer/i);
    }
  });

  it('accepts a valid n and a default when n is omitted', async () => {
    const withN = await req(`${base}&n=5`);
    expect(withN.status).toBe(200);
    const omitted = await req(base);
    expect(omitted.status).toBe(200);
  });

  it('rejects a missing dungeon/class/spec and a bad metric', async () => {
    expect((await req('/api/mplus/compare?class=DemonHunter&spec=Havoc')).status).toBe(400);
    expect((await req(`${base}&metric=score`)).status).toBe(400);
  });
});

describe('GET /api/mplus/rankings', () => {
  it('returns parsed rows and validates its inputs', async () => {
    const ok = await req('/api/mplus/rankings?dungeon=10658&class=DemonHunter&spec=Havoc');
    expect(ok.status).toBe(200);
    const body = (await ok.json()) as { rows: unknown[]; season: { zoneId: number } };
    expect(body.rows.length).toBeGreaterThan(0);
    expect(body.season.zoneId).toBe(47);

    expect((await req('/api/mplus/rankings?dungeon=10658&class=DemonHunter&spec=Havoc&page=0')).status).toBe(400);
    expect((await req('/api/mplus/rankings?class=DemonHunter&spec=Havoc')).status).toBe(400);
  });
});
