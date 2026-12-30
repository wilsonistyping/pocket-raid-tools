// @vitest-environment node

import { afterEach, expect, it, vi } from 'vitest';
import { api } from '../src/api.js';

afterEach(() => vi.unstubAllGlobals());

const code = 'QxhvCpGFWrPL64Rg';
const encounter = { encounterID: 3429, difficulty: 3 };
const key = '37:138:168260';

it.each([
  { poll: api.pollReport, overview: false, key: 'pollSnapshot' },
  { poll: api.pollOverview, overview: true, key: 'pollOverviewSnapshot' },
])('sends $key only for polls and accepts an empty 204 or the usual JSON', async ({ poll, overview, key }) => {
  const report = { code, snapshot: 'revision-2', playersDeferred: overview || undefined };
  const fetch = vi.fn().mockResolvedValueOnce(new Response(null, { status: 204 }))
    .mockResolvedValueOnce(Response.json(report)).mockResolvedValueOnce(Response.json(report));
  vi.stubGlobal('fetch', fetch);
  const query = (i: number) => Object.fromEntries(new URL(fetch.mock.calls[i]![0], 'http://localhost').searchParams);
  const view = overview ? { overview: '1' } : {};
  await expect(poll(code, 'one&two')).resolves.toBeNull();
  expect(query(0)).toEqual({ ...view, [key]: 'one&two' });
  expect(fetch.mock.calls[0]![1].cache).toBe('no-store');
  await expect(poll(code, 'revision-1')).resolves.toEqual(report);
  await expect(api.report(code, { fresh: true, overview })).resolves.toEqual(report);
  expect(query(2)).toEqual({ ...view, fresh: '1' });
});

it.each([api.pollReport, api.pollOverview])('lets a caller abandon a report poll %#', async (poll) => {
  const controller = new AbortController();
  vi.stubGlobal('fetch', (_url: string, { signal }: RequestInit) => new Promise((_resolve, reject) => {
    signal!.addEventListener('abort', () => reject(signal!.reason), { once: true });
  }));
  const pending = poll(code, 'revision-1', controller.signal);
  controller.abort();
  await expect(pending).rejects.toMatchObject({ name: 'AbortError' });
});

it.each([
  (signal: AbortSignal) => api.encounterDeaths(code, encounter, { signal, fresh: true }),
  (signal: AbortSignal) => api.deathDetail(code, encounter, key, { signal, fresh: true }),
  (signal: AbortSignal) => api.damageMechanics(code, encounter, { signal, fresh: true }),
  (signal: AbortSignal) => api.damageTimeline(code, encounter, [1288635], { signal, fresh: true }),
])('keeps raid scope on refresh and lets the caller abandon request %#', async (start) => {
  const fetch = vi.fn((_url: string, init: RequestInit) => new Promise((_resolve, reject) => {
    init.signal!.addEventListener('abort', () => reject(init.signal!.reason), { once: true });
  }));
  vi.stubGlobal('fetch', fetch);
  const controller = new AbortController();
  const pending = start(controller.signal);
  const path = new URL(fetch.mock.calls[0]![0], 'http://localhost');
  expect(path.searchParams.get('difficulty')).toBe('3');
  expect(path.searchParams.get('fresh')).toBe('1');
  expect(path.searchParams.has('signal')).toBe(false);
  controller.abort();
  await expect(pending).rejects.toMatchObject({ name: 'AbortError' });
});

it('names the pull a damage read is for', () => {
  const fetch = vi.fn(() => new Promise(() => {}));
  vi.stubGlobal('fetch', fetch);
  void api.damageTimeline(code, encounter, [1288635], { forPull: 7 });
  void api.damageTimeline(code, encounter, [1288635]);
  const asked = (fetch.mock.calls as unknown as [string][]).map(([url]) => new URL(url, 'http://localhost').searchParams.get('forPull'));
  expect(asked).toEqual(['7', null]);
});
