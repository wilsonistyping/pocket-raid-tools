import { beforeEach, describe, expect, it, vi } from 'vitest';
import { once } from 'node:events';
import type { AddressInfo } from 'node:net';
import { connect } from 'node:net';
import { serve } from '@hono/node-server';
import { Hono } from 'hono';

// Every analysis service is a build the test finishes by hand, so what the routes let run at the
// same time is visible.
const { builds, service, only } = vi.hoisted(() => {
  const builds: Array<{ finish: () => void; fail: () => void }> = [];
  const service = () => new Promise((resolve, reject) => {
    builds.push({ finish: () => resolve({}), fail: () => reject(new Error('broken build')) });
  });
  const only = (name: string) => async (original: () => Promise<object>) => ({ ...(await original()), [name]: service });
  return { builds, service, only };
});
vi.mock('../src/services/cooldowns.js', only('getEncounterCooldowns'));
vi.mock('../src/services/summary.js', only('getPlayerSummary'));
vi.mock('../src/services/damageTaken.js', async (original) => ({
  ...(await original<object>()), getDamageTimeline: service, getDamageMechanics: async () => ({ mechanics: [] }),
}));
vi.mock('../src/services/deaths.js', async (original) => ({
  ...(await original<object>()), getEncounterDeaths: service, getDeathDetail: service,
}));
const { app } = await import('../src/index.js');
const { buildSlot, leaveBuildSlot, reenterBuildSlot } = await import('../src/buildSlot.js');

const settle = () => new Promise((resolve) => setTimeout(resolve, 60));
const ENCOUNTER = '/api/reports/SLOTFIXTURE/encounters/3429';

beforeEach(() => { builds.length = 0; });

describe('building one analysis at a time', () => {
  it.each([
    `${ENCOUNTER}/cooldowns`, `${ENCOUNTER}/deaths`, `${ENCOUNTER}/deaths/1%3A2%3A3`,
    `${ENCOUNTER}/damage-taken?abilities=1`, '/api/reports/SLOTFIXTURE/players/1/summary',
  ])('makes a second %s wait, but not a small request', async (path) => {
    const burst = [app.request(path), app.request(path)];
    await settle();
    expect(builds).toHaveLength(1);
    expect((await app.request('/health')).status).toBe(200);
    expect((await app.request(`${ENCOUNTER}/damage-taken/mechanics`)).status).toBe(200);
    builds[0]!.finish();
    await settle();
    expect(builds).toHaveLength(2);
    builds[1]!.finish();
    expect((await Promise.all(burst)).map((r) => r.status)).toEqual([200, 200]);
  });

  it('hands the slot on after a build that fails', async () => {
    const burst = [app.request(`${ENCOUNTER}/deaths`), app.request(`${ENCOUNTER}/deaths`)];
    await settle();
    builds[0]!.fail();
    await settle();
    builds[1]!.finish();
    expect((await Promise.all(burst)).map((r) => r.status)).toEqual([502, 200]);
  });

  it('never builds for callers that left the queue, and serves the next one', async () => {
    const gone = [new AbortController(), new AbortController()];
    const url = `http://localhost${ENCOUNTER}/deaths`;
    const first = app.request(url);
    const left = gone.map(({ signal }) => app.request(new Request(url, { signal })));
    const last = app.request(url);
    await settle();
    for (const controller of gone) controller.abort();
    builds[0]!.finish();
    await settle();
    expect(builds).toHaveLength(2);
    builds[1]!.finish();
    expect((await Promise.all([first, ...left, last])).map((r) => r.status)).toEqual([200, 499, 499, 200]);
    // The slot is free again.
    const after = app.request(url);
    await settle();
    expect(builds).toHaveLength(3);
    builds[2]!.finish();
    expect((await after).status).toBe(200);
  });
});

describe('a build that waits on the network', () => {
  it('lets the next one start, and queues again only when asked', async () => {
    const steps: string[] = [];
    let answer!: () => void;
    const network = new Promise<void>((resolve) => { answer = resolve; });
    let finish!: () => void;
    const working = new Promise<void>((resolve) => { finish = resolve; });
    const lab = new Hono()
      .get('/cold', buildSlot, async (c) => {
        leaveBuildSlot();
        leaveBuildSlot();
        await network;
        steps.push('cold answered');
        await reenterBuildSlot();
        steps.push('cold built');
        return c.text('');
      })
      .get('/warm', buildSlot, async (c) => {
        steps.push('warm started');
        await working;
        steps.push('warm built');
        return c.text('');
      });
    const all = [lab.request('/cold'), lab.request('/warm'), lab.request('/warm')];
    await settle();
    expect(steps).toEqual(['warm started']);
    answer();
    await settle();
    expect(steps).toEqual(['warm started', 'cold answered']);
    finish();
    await Promise.all(all);
    expect(steps).toEqual([
      'warm started', 'cold answered', 'warm built', 'warm started', 'warm built', 'cold built',
    ]);
  });
});

describe('a server busy with builds that arrived together', () => {
  it('answers a small request before the last of them', async () => {
    const order: string[] = [];
    const lab = new Hono()
      .get('/small', (c) => { order.push('small'); return c.text(''); })
      .get('/build', buildSlot, (c) => {
        const until = performance.now() + 40;
        while (performance.now() < until);
        order.push('build');
        // Reaches the server while it is still busy with the first build.
        if (order.length === 1) send('/small');
        return c.text('');
      });
    const server = serve({ fetch: lab.fetch, port: 0, hostname: '127.0.0.1' });
    await once(server, 'listening');
    const open = async () => {
      const socket = connect((server.address() as AddressInfo).port, '127.0.0.1');
      await once(socket, 'connect');
      return socket;
    };
    const sockets = await Promise.all(Array.from({ length: 7 }, open));
    const send = (path: string) => sockets.pop()!.write(`GET ${path} HTTP/1.1\r\nHost: lab\r\nConnection: close\r\n\r\n`);
    try {
      for (let i = 0; i < 6; i++) send('/build');
      await vi.waitFor(() => expect(order).toHaveLength(7), 3000);
      expect(order.indexOf('small')).toBeLessThan(4);
    } finally {
      server.close();
    }
  });
});
