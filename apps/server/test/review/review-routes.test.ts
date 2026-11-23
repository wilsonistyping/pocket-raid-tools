import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

/**
 * The review routes and their gate (`reviewEnabled()` in src/index.ts). Off means 404 before the
 * rate limiter and before any WCL call; on, an encounter or difficulty without registered tools
 * still 404s without reaching WCL.
 */

process.env.VITEST = '1'; // index.ts skips serve() under this
process.env.CACHE_DB_PATH = join(mkdtempSync(join(tmpdir(), 'prt-review-routes-')), 'test.sqlite');

vi.mock('../../src/wcl/client.js', () => ({
  wclRequest: vi.fn(),
  isCached: vi.fn(() => false),
}));

const { wclRequest } = await import('../../src/wcl/client.js');
const { REPORT_QUERY, REVIEW_EVENTS_QUERY } = await import('../../src/wcl/queries.js');
const { app } = await import('../../src/index.js');
const { CODE, loadReport, serveReviewEvents } = await import('./ulatekFixtures.js');

const mock = vi.mocked(wclRequest);
let ip = 0;
/** Distinct client IP per request: the rate limiter is module state shared across app.request(). */
const req = (path: string) => app.request(path, { headers: { 'x-forwarded-for': `10.2.0.${ip++ % 250}` } });

const INDEX = `/api/reports/${CODE}/encounters/3492/review?difficulty=mythic`;
const WINDOW = `/api/reports/${CODE}/encounters/3492/pulls/7/review/waves?difficulty=mythic`;

const savedNodeEnv = process.env.NODE_ENV;
beforeEach(() => {
  const report = loadReport();
  mock.mockReset();
  mock.mockImplementation(async (query: string, variables: Record<string, unknown> = {}) => {
    if (query === REPORT_QUERY) return { reportData: { report } };
    if (query === REVIEW_EVENTS_QUERY) return serveReviewEvents(variables);
    throw new Error('unexpected query');
  });
});
afterEach(() => {
  process.env.NODE_ENV = savedNodeEnv;
});

describe('review gate', () => {
  it('404s both routes in production without touching WCL', async () => {
    process.env.NODE_ENV = 'production';
    for (const path of [INDEX, WINDOW]) {
      const res = await req(path);
      expect(res.status, path).toBe(404);
      expect(await res.json()).toEqual({ error: 'not found' });
    }
    expect(mock).not.toHaveBeenCalled();
  });

  it('is open in dev and test', async () => {
    expect((await req(INDEX)).status).toBe(200);
    expect((await req(WINDOW)).status).toBe(200);
  });
});

describe('review routes', () => {
  it('404s a non-review encounter and a non-Mythic difficulty before any WCL call', async () => {
    for (const path of [
      `/api/reports/${CODE}/encounters/3470/review?difficulty=mythic`,
      `/api/reports/${CODE}/encounters/3492/review?difficulty=heroic`,
      `/api/reports/${CODE}/encounters/3492/review?difficulty=4`,
      `/api/reports/${CODE}/encounters/3470/pulls/7/review/waves?difficulty=mythic`,
      `/api/reports/${CODE}/encounters/3492/pulls/7/review/waves?difficulty=4`,
    ]) {
      expect((await req(path)).status, path).toBe(404);
    }
    expect(mock).not.toHaveBeenCalled();
  });

  it('accepts difficulty=5 and no difficulty as Mythic', async () => {
    expect((await req(`/api/reports/${CODE}/encounters/3492/review?difficulty=5`)).status).toBe(200);
    expect((await req(`/api/reports/${CODE}/encounters/3492/review`)).status).toBe(200);
  });

  it('404s unknown tools, a pull with no bump, and a pull that never reaches Stage Two', async () => {
    for (const path of [
      'pulls/7/review/replay', // unknown tool
      'pulls/7/review/eggLosses?n=0', // pull 7 has no bump cluster
      'pulls/2/review/eggLosses?n=1', // pull 2 has one cluster
      'pulls/3/review/stageTwo', // pull 3 never reaches Stage Two
    ]) {
      const res = await req(`/api/reports/${CODE}/encounters/3492/${path}`);
      expect(res.status, path).toBe(404);
    }
  });

  it('serves the eggLosses and stageTwo windows', async () => {
    expect((await req(`/api/reports/${CODE}/encounters/3492/pulls/2/review/eggLosses?difficulty=mythic&n=0`)).status).toBe(200);
    expect((await req(`/api/reports/${CODE}/encounters/3492/pulls/2/review/eggLosses`)).status).toBe(200); // n absent = 0
    expect((await req(`/api/reports/${CODE}/encounters/3492/pulls/7/review/stageTwo?difficulty=mythic`)).status).toBe(200);
  });

  it('serves the index and the waves window', async () => {
    const index = (await (await req(INDEX)).json()) as { pulls: unknown[]; tools: string[] };
    expect(index.pulls).toHaveLength(8);
    expect(index.tools).toEqual(['waves', 'eggLosses', 'stageTwo']);
    const window = (await (await req(WINDOW)).json()) as { tool: string; complete: boolean };
    expect(window).toMatchObject({ tool: 'waves', complete: true });
  });

  it('rejects a malformed pull id or n', async () => {
    expect((await req(`/api/reports/${CODE}/encounters/3492/pulls/x/review/waves`)).status).toBe(400);
    expect((await req(`/api/reports/${CODE}/encounters/3492/pulls/7/review/waves?n=-1`)).status).toBe(400);
  });
});
