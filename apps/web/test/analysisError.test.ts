import { act, renderHook, waitFor } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';
import { analysisError } from '../src/analysisError.js';
import { useEncounterDeaths } from '../src/hooks/useEncounterDeaths.js';
import { useEncounterDamage } from '../src/hooks/useEncounterDamage.js';
import { api } from '../src/api.js';

const code = 'QxhvCpGFWrPL64Rg';
const encounter = { encounterID: 3429, difficulty: 3 };

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

it('only treats the exact missing death diagnostic as a stale detail', () => {
  const missing = 'Death 39:138:407511 not found in encounter 3429';
  expect(analysisError(missing, 'full details')).toBe('This death isn’t in the log.');
  expect(analysisError(missing, 'deaths')).toBe('Couldn’t load deaths.');
  for (const error of ['404 Not Found', 'Death not found', `Warcraft Logs request failed: ${missing}`, `${missing}.`]) {
    expect(analysisError(error, 'full details')).toBe('Couldn’t load full details.');
  }
});

it.each([
  [429, 'Too many requests from this connection. Wait a moment and try again.', 'Too many requests. Try again in a minute.'],
  [429, 'Warcraft Logs rate limit reached. It resets hourly — already-loaded reports keep working from cache.',
    'Warcraft Logs hit its hourly limit. Try again later.'],
  [502, 'Warcraft Logs request failed: upstream timed out', 'The request timed out.'],
  [502, 'Warcraft Logs request failed: unexpected response from api/v2/client', 'Couldn’t load deaths.'],
] as const)('handles %i %s without retrying the death list on its own', async (status, error, expected) => {
  const fetch = vi.fn().mockResolvedValueOnce(Response.json({ error }, { status }))
    .mockResolvedValueOnce(Response.json({ ...encounter, deaths: [], totalDeaths: 0 }));
  vi.stubGlobal('fetch', fetch);
  const { result, rerender } = renderHook(() => useEncounterDeaths(code, encounter, true, 1000));
  await waitFor(() => expect(analysisError(result.current.deathsError, 'deaths')).toBe(expected));
  rerender();
  expect(fetch).toHaveBeenCalledOnce();
  act(() => result.current.retryDeaths());
  await waitFor(() => expect(result.current.deaths?.totalDeaths).toBe(0));
  expect(result.current.deathsError).toBeNull();
  expect(fetch).toHaveBeenCalledTimes(2);
});

it('keeps failed damage reads stopped even if the error has no message', async () => {
  const mechanics = vi.spyOn(api, 'damageMechanics').mockRejectedValueOnce(new Error())
    .mockRejectedValueOnce(new Error('429 Too Many Requests'));
  const { result, rerender } = renderHook(() => useEncounterDamage(code, encounter, true, 1000));
  const message = () => analysisError(result.current.damageError, 'damage taken');
  await waitFor(() => expect(message()).toBe('Couldn’t load damage taken.'));
  rerender();
  expect(mechanics).toHaveBeenCalledOnce();
  act(() => result.current.retryDamage());
  await waitFor(() => expect(message()).toBe('Too many requests. Try again later.'));
  expect(mechanics).toHaveBeenCalledTimes(2);
});
