// @vitest-environment node

import { afterEach, expect, it, vi } from 'vitest';
import { api } from '../src/api.js';

afterEach(() => vi.unstubAllGlobals());

const code = 'QxhvCpGFWrPL64Rg';
const encounter = { encounterID: 3429, difficulty: 3 };
const key = '37:138:168260';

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
