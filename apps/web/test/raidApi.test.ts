import { afterEach, expect, it, vi } from 'vitest';
import { api } from '../src/api.js';

afterEach(() => vi.unstubAllGlobals());

const code = 'QxhvCpGFWrPL64Rg';
const encounter = { encounterID: 3429, difficulty: 3 };
const key = '37:138:168260';

it('sends the snapshot only for polls and accepts an empty 204 or the usual report JSON', async () => {
  const report = { code, snapshot: 'revision-2' };
  const fetch = vi.fn().mockResolvedValueOnce(new Response(null, { status: 204 }))
    .mockResolvedValueOnce(Response.json(report)).mockResolvedValueOnce(Response.json(report));
  vi.stubGlobal('fetch', fetch);
  await expect(api.pollReport(code, 'one&two')).resolves.toBeNull();
  expect(fetch).toHaveBeenCalledWith(expect.stringMatching(/\?pollSnapshot=one%26two$/),
    expect.objectContaining({ cache: 'no-store' }));
  await expect(api.pollReport(code, 'revision-1')).resolves.toEqual(report);
  await expect(api.report(code, { fresh: true })).resolves.toEqual(report);
  expect(fetch.mock.calls[2]![0]).toMatch(/\?fresh=1$/);
});

it('lets a caller abandon a report poll', async () => {
  const controller = new AbortController();
  vi.stubGlobal('fetch', (_url: string, { signal }: RequestInit) => new Promise((_resolve, reject) => {
    signal!.addEventListener('abort', () => reject(signal!.reason), { once: true });
  }));
  const pending = api.pollReport(code, 'revision-1', controller.signal);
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
