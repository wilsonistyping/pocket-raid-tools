import { describe, it, expect, afterEach } from 'vitest';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

/**
 * The M+ feature gate on the server (`mplusEnabled()` in src/index.ts).
 *
 * `SHOW_MPLUS` in the web bundle hides the M+ UI, but the routes stayed public and every one of
 * them spends WCL quota, so the feature was only half off. These are the contracts that keep it
 * fully off, and the ones that would fail silently: a route quietly answering 200 while the owner
 * believes M+ is disabled, or the gate leaking onto the raid endpoints.
 */

process.env.VITEST = '1'; // index.ts skips serve() under this
process.env.CACHE_DB_PATH = join(mkdtempSync(join(tmpdir(), 'prt-mplus-gate-')), 'test.sqlite');

const { app } = await import('../../src/index.js');

let ip = 0;
/** Distinct client IP per request: the rate limiter is module state shared across app.request(). */
const req = (path: string) => app.request(path, { headers: { 'x-forwarded-for': `10.1.0.${ip++ % 250}` } });

/** Every M+ route, so a new one cannot be added outside the gate without this test noticing. */
const MPLUS_ROUTES = [
  '/api/mplus/season',
  '/api/mplus/rankings?dungeon=10658&class=DemonHunter&spec=Havoc',
  '/api/mplus/compare?dungeon=10658&class=DemonHunter&spec=Havoc',
  '/api/mplus/own-run?code=abc',
  '/api/mplus/own-run/players?code=abc&fightID=1',
  '/api/mplus/pinned-run?code=abc&fightID=1&actorId=1',
];

/** Run a block with the feature switched off, however the assertions turn out. */
async function withMplusOff(fn: () => Promise<void>): Promise<void> {
  const saved = process.env.VITEST;
  delete process.env.VITEST;
  try {
    await fn();
  } finally {
    process.env.VITEST = saved;
  }
}

afterEach(() => {
  process.env.VITEST = '1';
});

describe('M+ feature gate', () => {
  it('404s every M+ route while the feature is off', async () => {
    await withMplusOff(async () => {
      for (const route of MPLUS_ROUTES) {
        const res = await req(route);
        expect(res.status, route).toBe(404);
        expect(await res.json(), route).toEqual({ error: 'not found' });
      }
    });
  });

  it('never reaches WCL for a blocked route, which is the whole point', async () => {
    // The routes are public and each one spends from a 3,600 points/hour budget the raid views
    // share. A 404 that still paid upstream would defeat the gate. No WCL client is stubbed in this
    // file, so any upstream call would throw and surface as a 500 rather than a clean 404.
    await withMplusOff(async () => {
      const res = await req('/api/mplus/compare?dungeon=10658&class=DemonHunter&spec=Havoc&n=25');
      expect(res.status).toBe(404);
    });
  });

  it('leaves the raid and health routes alone', async () => {
    // The gate is path-scoped; a wildcard that caught more would take the whole app down with it.
    await withMplusOff(async () => {
      expect((await req('/health')).status).toBe(200);
      // A raid route reaches its handler: not a 404 from the gate. Without WCL stubbed it fails
      // upstream instead, which is exactly the proof that the gate did not intercept it.
      expect((await req('/api/abilities')).status).toBe(200);
    });
  });

  it('opens under vitest, so the M+ suites can still drive the routes', async () => {
    // Guards the mirror itself: if the gate stopped honouring VITEST, every other M+ route test in
    // this folder would fail at once and the cause would not be obvious from any of them.
    const res = await req('/api/mplus/season');
    expect(res.status).not.toBe(404);
  });
});
