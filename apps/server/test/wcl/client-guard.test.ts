import { describe, it, expect, beforeEach, vi } from 'vitest';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

/**
 * The guard as PRODUCTION uses it: through the public `wclRequest`, not through `coalesce`.
 *
 * upstream.test.ts exercises the helper directly, so it would stay green even if client.ts stopped
 * calling it entirely — a perfect helper alongside a production path that bypasses it. These tests
 * close that gap by asserting the wiring itself, counting real GraphQLClient.request calls.
 */

process.env.CACHE_DB_PATH = join(mkdtempSync(join(tmpdir(), 'prt-guard-')), 'test.sqlite');

const { requestMock } = vi.hoisted(() => ({ requestMock: vi.fn() }));

vi.mock('graphql-request', () => ({
  GraphQLClient: class {
    request = requestMock;
  },
}));
vi.mock('../../src/wcl/auth.js', () => ({
  getAccessToken: vi.fn(async () => 'test-token'),
}));

const { wclRequest, cachedAgeMs } = await import('../../src/wcl/client.js');
const { configureUpstream, upstreamStats } = await import('../../src/wcl/upstream.js');

const tick = () => new Promise((r) => setTimeout(r, 0));
function deferred<T>() {
  let resolve!: (v: T) => void;
  let reject!: (e: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

const FROZEN = () => 2_000_000;
let n = 0;
/** A distinct query per test, so the shared SQLite cache cannot leak state between them. */
const uniqueQuery = () => `query Report${n++} { reportData { report { code } } }`;

beforeEach(() => {
  requestMock.mockReset();
  configureUpstream({ maxConcurrent: 4, capacity: 100, now: FROZEN });
});

describe('wclRequest goes through the guard', () => {
  it('coalesces concurrent identical cold requests into ONE upstream request', async () => {
    const Q = uniqueQuery();
    const d = deferred<{ ok: number }>();
    requestMock.mockImplementation(() => d.promise);

    const a = wclRequest(Q, { code: 'x' });
    const b = wclRequest(Q, { code: 'x' });
    const c = wclRequest(Q, { code: 'x' });
    await tick();

    expect(requestMock).toHaveBeenCalledTimes(1); // not three
    d.resolve({ ok: 1 });
    expect(await Promise.all([a, b, c])).toEqual([{ ok: 1 }, { ok: 1 }, { ok: 1 }]);
  });

  it('does not coalesce different variables', async () => {
    const Q = uniqueQuery();
    requestMock.mockResolvedValue({ ok: 1 });
    await Promise.all([wclRequest(Q, { code: 'a' }), wclRequest(Q, { code: 'b' })]);
    expect(requestMock).toHaveBeenCalledTimes(2);
  });

  it('the owner populates the cache BEFORE any follower resolves', async () => {
    const Q = uniqueQuery();
    const d = deferred<{ ok: number }>();
    requestMock.mockImplementation(() => d.promise);

    let cachedWhenFollowerResolved = false;
    const owner = wclRequest(Q, { code: 'x' });
    const follower = wclRequest(Q, { code: 'x' }).then((v) => {
      cachedWhenFollowerResolved = cachedAgeMs(Q, { code: 'x' }) != null;
      return v;
    });
    await tick();

    d.resolve({ ok: 1 });
    await Promise.all([owner, follower]);
    expect(cachedWhenFollowerResolved).toBe(true);
  });

  it('a cache hit issues no request and spends no permit', async () => {
    const Q = uniqueQuery();
    requestMock.mockResolvedValue({ ok: 1 });
    await wclRequest(Q, { code: 'x' }); // populate
    requestMock.mockClear();
    const pointsBefore = upstreamStats().points;

    const again = await wclRequest(Q, { code: 'x' });

    expect(again).toEqual({ ok: 1 });
    expect(requestMock).not.toHaveBeenCalled();
    expect(upstreamStats().points).toBe(pointsBefore); // a hit must not queue or pay
  });

  it('the global semaphore caps concurrency through wclRequest itself', async () => {
    // The decisive wiring test: with the guard bypassed, both would start immediately.
    configureUpstream({ maxConcurrent: 1, capacity: 100, now: FROZEN });
    const Q = uniqueQuery();
    const gates = [deferred<{ ok: number }>(), deferred<{ ok: number }>()];
    let started = 0;
    requestMock.mockImplementation(() => gates[started++].promise);

    const a = wclRequest(Q, { code: 'one' });
    const b = wclRequest(Q, { code: 'two' }); // different key => no coalescing
    await tick();

    expect(started).toBe(1); // 2 requested, 1 admitted
    gates[0].resolve({ ok: 1 });
    await tick();
    expect(started).toBe(2); // slot freed, next admitted

    gates[1].resolve({ ok: 2 });
    await Promise.all([a, b]);
    expect(upstreamStats().inFlight).toBe(0);
  });

  it('an upstream failure releases the slot, so later requests still run', async () => {
    configureUpstream({ maxConcurrent: 1, capacity: 100, now: FROZEN });
    const Q = uniqueQuery();
    requestMock.mockRejectedValueOnce(new Error('boom'));
    await expect(wclRequest(Q, { code: 'bad' })).rejects.toThrow('boom');
    expect(upstreamStats().inFlight).toBe(0);
    expect(upstreamStats().flights).toBe(0);

    requestMock.mockResolvedValue({ ok: 1 });
    await expect(wclRequest(Q, { code: 'good' })).resolves.toEqual({ ok: 1 }); // not deadlocked
  });

  it('a failure is not cached, so a retry re-fetches', async () => {
    const Q = uniqueQuery();
    requestMock.mockRejectedValueOnce(new Error('transient'));
    await expect(wclRequest(Q, { code: 'x' })).rejects.toThrow('transient');
    expect(cachedAgeMs(Q, { code: 'x' })).toBeUndefined();

    requestMock.mockResolvedValue({ ok: 1 });
    await expect(wclRequest(Q, { code: 'x' })).resolves.toEqual({ ok: 1 });
  });
});

describe('wclRequest with cache:false', () => {
  it('executes independently, never coalescing, and never writes the cache', async () => {
    const Q = uniqueQuery();
    const d = deferred<{ ok: number }>();
    requestMock.mockImplementation(() => d.promise);

    const a = wclRequest(Q, { code: 'x' }, { cache: false });
    const b = wclRequest(Q, { code: 'x' }, { cache: false });
    await tick();

    expect(requestMock).toHaveBeenCalledTimes(2); // two isolated reads, as asked for
    expect(upstreamStats().flights).toBe(0); // never entered the flight table

    d.resolve({ ok: 1 });
    await Promise.all([a, b]);
    expect(cachedAgeMs(Q, { code: 'x' })).toBeUndefined(); // and it wrote nothing
  });

  it('still spends a permit, because it still spends WCL points', async () => {
    const Q = uniqueQuery();
    requestMock.mockResolvedValue({ ok: 1 });
    const before = upstreamStats().points;
    await wclRequest(Q, { code: 'x' }, { cache: false });
    expect(upstreamStats().points).toBeLessThan(before);
  });
});
