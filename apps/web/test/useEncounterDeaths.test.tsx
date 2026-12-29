import { StrictMode, type ReactNode } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, renderHook } from '@testing-library/react';
import type { DeathReport, EncounterDeaths } from '@raid/core';
import { api, type EncounterRef } from '../src/api.js';
import { useEncounterDeaths } from '../src/hooks/useEncounterDeaths.js';

vi.mock('../src/api.js', () => ({
  api: { encounterDeaths: vi.fn(), deathDetail: vi.fn() },
}));

const death = (pullId: number, actorId: number, offsetMs: number, detailed = false): DeathReport => ({
  key: `${pullId}:${actorId}:${offsetMs}`,
  pullId,
  pullNumber: pullId,
  actorId,
  name: `Player ${actorId}`,
  offsetMs,
  damageBreakdown: [],
  recentDamage: [],
  defenses: [],
  signals: [],
  preventability: 'unknown',
  detailed,
});
// Two deaths of one player on one pull, seconds apart: a skull must open the exact one.
const A = death(3, 11, 41_200);
const B = death(3, 11, 47_900);
const C = death(7, 12, 12_000);
const full = (d: DeathReport): DeathReport => ({ ...d, detailed: true });
const LIST: EncounterDeaths = { encounterID: 3183, encounterName: "L'ura", deaths: [A, B, C], totalDeaths: 3 };

interface Call<T> {
  fresh: boolean;
  signal: AbortSignal;
  resolve: (v: T) => void;
  reject: (e: unknown) => void;
}
let listCalls: Call<EncounterDeaths>[] = [];
let detailCalls: (Call<DeathReport> & { key: string })[] = [];

beforeEach(() => {
  listCalls = [];
  detailCalls = [];
  // Deferred responses; aborting does not settle a call, so a test can deliver it late.
  vi.mocked(api.encounterDeaths).mockImplementation(
    (_code, _enc, opts = {}) =>
      new Promise((resolve, reject) => listCalls.push({ fresh: !!opts.fresh, signal: opts.signal!, resolve, reject })),
  );
  vi.mocked(api.deathDetail).mockImplementation(
    (_code, _enc, key, opts = {}) =>
      new Promise((resolve, reject) =>
        detailCalls.push({ key, fresh: !!opts.fresh, signal: opts.signal!, resolve, reject }),
      ),
  );
});
afterEach(() => vi.clearAllMocks());

const ENC: EncounterRef = { encounterID: 3183, difficulty: 5 };
interface Props {
  active: boolean;
  enc?: EncounterRef;
  end?: number;
}
const strict = ({ children }: { children: ReactNode }) => <StrictMode>{children}</StrictMode>;
function setup(initial: Props) {
  return renderHook(({ active, enc = ENC, end = 1000 }: Props) => useEncounterDeaths('tHWrbwRdF68JxNLG', enc, active, end), {
    initialProps: initial,
    wrapper: strict,
  });
}
const settle = (fn: () => void) => act(async () => fn());
const detailKeys = () => detailCalls.map((c) => c.key);

describe('useEncounterDeaths', () => {
  it('loads the list only when the section opens, once under StrictMode and equivalent props', async () => {
    const { result, rerender } = setup({ active: false });
    expect(listCalls).toHaveLength(0);
    expect(result.current.deaths).toBeNull();

    rerender({ active: true });
    expect(listCalls).toHaveLength(1);
    expect(result.current.deathsLoading).toBe(true);
    await settle(() => listCalls[0]!.resolve(LIST));
    expect(result.current.deaths).toBe(LIST);
    expect(result.current.deathsLoading).toBe(false);

    const retry = result.current.retryDeaths;
    rerender({ active: false, enc: { ...ENC } });
    rerender({ active: true, enc: { ...ENC } });
    expect(listCalls).toHaveLength(1);
    expect(detailCalls).toHaveLength(0);
    expect(result.current.retryDeaths).toBe(retry);
  });

  it('opens a skull by exact key from another section, fetching list and detail in parallel', async () => {
    const { result } = setup({ active: false });
    act(() => result.current.openDeathKey(B.key));
    expect(result.current.selectedDeathKey).toBe(B.key);
    expect(result.current.detailLoading).toBe(true);
    expect(result.current.deathDetail).toBeNull();
    expect(listCalls).toHaveLength(1);
    expect(detailKeys()).toEqual([B.key]);

    // The list tier shows while the detail is on its way; never the neighbouring death A.
    await settle(() => listCalls[0]!.resolve(LIST));
    expect(result.current.deathDetail).toBe(B);
    expect(result.current.detailLoading).toBe(true);
    await settle(() => detailCalls[0]!.resolve(full(B)));
    expect(result.current.deathDetail).toEqual(full(B));
    expect(result.current.detailLoading).toBe(false);
    expect(listCalls).toHaveLength(1);
    expect(detailCalls).toHaveLength(1);
  });

  it('keeps whichever tier succeeds when the other fails', async () => {
    const { result } = setup({ active: false });
    act(() => result.current.openDeathKey(A.key));
    await settle(() => listCalls[0]!.reject(new Error('503 Service Unavailable')));
    await settle(() => detailCalls[0]!.resolve(full(A)));
    expect(result.current.deathsError).toBe('503 Service Unavailable');
    expect(result.current.deathDetail).toEqual(full(A));
    expect(result.current.detailError).toBeNull();

    act(() => result.current.openDeathKey(C.key));
    expect(listCalls).toHaveLength(1);
    act(() => result.current.retryDeaths());
    expect(listCalls).toHaveLength(2);
    expect(listCalls[1]!.fresh).toBe(false);
    await settle(() => listCalls[1]!.resolve(LIST));
    await settle(() => detailCalls[1]!.reject(new Error('Death not found')));
    expect(result.current.deaths).toBe(LIST);
    expect(result.current.deathsError).toBeNull();
    expect(result.current.detailError).toBe('Death not found');
    expect(result.current.deathDetail).toBe(C);
  });

  it('retries a partial list uncached once without discarding the open detail', async () => {
    const { result } = setup({ active: true });
    const partial = { ...LIST, deaths: [A, B] };
    await settle(() => listCalls[0]!.resolve(partial));
    act(() => result.current.openDeath(A));
    await settle(() => detailCalls[0]!.resolve(full(A)));
    expect(listCalls).toHaveLength(1);

    act(() => result.current.retryDeaths());
    act(() => result.current.retryDeaths());
    expect(listCalls).toHaveLength(2);
    expect(listCalls[1]!.fresh).toBe(true);
    expect(result.current.deaths).toBe(partial);
    expect(result.current.deathsLoading).toBe(true);
    await settle(() => listCalls[1]!.resolve(LIST));
    expect(result.current.deaths).toBe(LIST);
    expect(result.current.deathDetail).toEqual(full(A));
    expect(detailCalls).toHaveLength(1);
    act(() => result.current.openDeath(C));
    expect(detailCalls[1]!.fresh).toBe(false);
  });

  it('replaces cached evidence with an absent death until the report changes', async () => {
    const { result, rerender } = setup({ active: true });
    await settle(() => listCalls[0]!.resolve(LIST));
    act(() => result.current.openDeath(A));
    await settle(() => detailCalls[0]!.resolve(full(A)));
    act(() => result.current.refreshDeaths());
    const missing = `Death ${A.key} not found in encounter ${ENC.encounterID}`;
    await settle(() => detailCalls[1]!.reject(new Error(missing)));
    expect(result.current.detailError).toBe(missing);
    expect(result.current.deathDetail).toBeNull();
    await settle(() => listCalls[1]!.resolve(LIST));
    expect(result.current.deathDetail).toBeNull();

    act(() => result.current.openDeath(B));
    expect(result.current.deathDetail).toBe(B);
    expect(detailCalls[2]!.fresh).toBe(false);
    act(() => result.current.openDeath(A));
    expect(result.current.deathDetail).toBeNull();
    expect(result.current.detailError).toBe(missing);
    expect(detailKeys()).toEqual([A.key, A.key, B.key]);

    rerender({ active: true, end: 2000 });
    expect(result.current.detailError).toBeNull();
    expect(result.current.deathDetail).toBeNull();
    await settle(() => detailCalls[3]!.resolve(full(A)));
    expect(result.current.deathDetail).toEqual(full(A));
  });

  it.each(['list', 'detail'])('shows a newly confirmed summary after an old 404 when the %s arrives first', async (first) => {
    const { result, rerender } = setup({ active: true });
    await settle(() => listCalls[0]!.resolve(LIST));
    act(() => result.current.openDeath(B));
    const missing = `Death ${B.key} not found in encounter ${ENC.encounterID}`;
    await settle(() => detailCalls[0]!.reject(new Error(missing)));
    expect(result.current.deathDetail).toBeNull();

    rerender({ active: true, end: 2000 });
    expect(result.current.deathDetail).toBeNull();
    const confirmed = { ...B, name: 'Updated player' };
    const finishList = () => listCalls[1]!.resolve({ ...LIST, deaths: [A, confirmed] });
    const failDetail = () => detailCalls[1]!.reject(new Error('503 Service Unavailable'));
    await settle(first === 'list' ? finishList : failDetail);
    expect(result.current.deathDetail).toBe(first === 'list' ? confirmed : null);
    await settle(first === 'list' ? failDetail : finishList);
    expect(result.current.deathDetail).toBe(confirmed);
    expect(result.current.detailError).toBe('503 Service Unavailable');

    act(() => result.current.retryDeaths());
    expect(result.current.deathDetail).toBe(confirmed);
    await settle(() => listCalls[2]!.reject(new Error('429 Too Many Requests')));
    expect(result.current.deathDetail).toBe(confirmed);

    act(() => result.current.retryDetail());
    expect(detailCalls[2]).toMatchObject({ key: B.key, fresh: false });
    expect(result.current.deathDetail).toBe(confirmed);
    await settle(() => detailCalls[2]!.reject(new Error(missing)));
    expect(result.current.deathDetail).toBeNull();
    expect(result.current.detailError).toBe(missing);
  });

  it('does not revive a previously ruled-out row when only a neighbouring death is confirmed', async () => {
    const { result, rerender } = setup({ active: true });
    await settle(() => listCalls[0]!.resolve(LIST));
    act(() => result.current.openDeath(B));
    await settle(() => detailCalls[0]!.reject(new Error(`Death ${B.key} not found in encounter ${ENC.encounterID}`)));
    rerender({ active: true, end: 2000 });
    await settle(() => listCalls[1]!.resolve({ ...LIST, deaths: [A] }));
    await settle(() => detailCalls[1]!.reject(new Error('503 Service Unavailable')));
    expect(result.current.deathDetail).toBeNull();
    expect(result.current.detailError).toBe('503 Service Unavailable');
  });

  it('keeps the cached detail when a refresh fails temporarily', async () => {
    const { result } = setup({ active: true });
    await settle(() => listCalls[0]!.resolve(LIST));
    act(() => result.current.openDeath(A));
    await settle(() => detailCalls[0]!.resolve(full(A)));
    act(() => result.current.refreshDeaths());
    await settle(() => detailCalls[1]!.reject(new Error('503 Service Unavailable')));
    expect(result.current.deathDetail).toEqual(full(A));
    expect(result.current.detailError).toBe('503 Service Unavailable');
    act(() => result.current.retryDetail());
    expect(result.current.detailLoading).toBe(true);
    expect(detailCalls[2]!.fresh).toBe(true);
  });

  it('shows the opened row at once and reuses loaded and pending details', async () => {
    const { result } = setup({ active: true });
    await settle(() => listCalls[0]!.resolve(LIST));

    act(() => result.current.openDeath(A));
    expect(result.current.deathDetail).toBe(A);
    expect(result.current.detailLoading).toBe(true);
    await settle(() => detailCalls[0]!.resolve(full(A)));

    // B pending, switch away and back: one request, no stale state on the way.
    act(() => result.current.openDeath(B));
    act(() => result.current.openDeath(A));
    expect(result.current.deathDetail).toEqual(full(A));
    expect(result.current.detailLoading).toBe(false);
    act(() => result.current.openDeath(B));
    expect(result.current.detailLoading).toBe(true);
    expect(detailKeys()).toEqual([A.key, B.key]);
    await settle(() => detailCalls[1]!.resolve(full(B)));
    expect(result.current.deathDetail).toEqual(full(B));

    act(() => result.current.closeDeath());
    act(() => result.current.openDeathKey(A.key));
    expect(result.current.deathDetail).toEqual(full(A));
    expect(detailCalls).toHaveLength(2);
    expect(listCalls).toHaveLength(1);
  });

  it('never shows a late response or error for a death that is no longer selected', async () => {
    const { result } = setup({ active: true });
    await settle(() => listCalls[0]!.resolve(LIST));
    act(() => result.current.openDeath(A));
    act(() => result.current.openDeath(B));
    await settle(() => detailCalls[0]!.reject(new Error('429 Too Many Requests')));
    expect(result.current.selectedDeathKey).toBe(B.key);
    expect(result.current.detailError).toBeNull();
    expect(result.current.detailLoading).toBe(true);
    expect(result.current.deathDetail).toBe(B);

    act(() => result.current.closeDeath());
    await settle(() => detailCalls[1]!.resolve(full(B)));
    expect(result.current.deathDetail).toBeNull();
    expect(result.current.detailLoading).toBe(false);

    // Reopening the failed death is a new attempt.
    act(() => result.current.openDeath(A));
    expect(result.current.detailError).toBeNull();
    expect(detailKeys()).toEqual([A.key, B.key, A.key]);
  });

  it('waits for an explicit retry after a detail failure', async () => {
    const { result, rerender } = setup({ active: true });
    await settle(() => listCalls[0]!.resolve(LIST));
    act(() => result.current.openDeath(C));
    await settle(() => detailCalls[0]!.reject(new Error('Could not reach the server.')));
    expect(result.current.detailError).toBe('Could not reach the server.');
    expect(result.current.detailLoading).toBe(false);
    expect(result.current.deathDetail).toBe(C);

    rerender({ active: false, enc: { ...ENC } });
    rerender({ active: true, enc: { ...ENC } });
    expect(detailCalls).toHaveLength(1);

    act(() => result.current.retryDetail());
    expect(result.current.detailError).toBeNull();
    expect(result.current.detailLoading).toBe(true);
    await settle(() => detailCalls[1]!.resolve(full(C)));
    expect(result.current.deathDetail).toEqual(full(C));
  });

  it('keeps loading the newer death list if the old request fails after the report grows', async () => {
    const { result, rerender } = setup({ active: true });
    rerender({ active: true, end: 2000 });
    expect(listCalls[0]!.signal.aborted).toBe(true);
    await settle(() => listCalls[0]!.reject(new Error('503 Service Unavailable')));
    expect(result.current.deathsError).toBeNull();
    expect(result.current.deathsLoading).toBe(true);
    await settle(() => listCalls[1]!.resolve(LIST));
    expect(result.current.deaths).toBe(LIST);
    expect(result.current.deathsLoading).toBe(false);
  });

  it('reloads with plain reads when the report grows, keeping the open death', async () => {
    const { result, rerender } = setup({ active: true });
    await settle(() => listCalls[0]!.resolve(LIST));
    act(() => result.current.openDeath(A));
    await settle(() => detailCalls[0]!.resolve(full(A)));
    act(() => result.current.openDeath(B));

    rerender({ active: true, end: 2000 });
    expect(detailCalls[1]!.signal.aborted).toBe(true);
    expect(listCalls.slice(1).map((c) => c.fresh)).toEqual([false]);
    expect(detailCalls.slice(2).map((c) => [c.key, c.fresh])).toEqual([[B.key, false]]);
    expect(result.current.selectedDeathKey).toBe(B.key);
    expect(result.current.deaths).toBe(LIST);
    expect(result.current.deathDetail).toBe(B);

    await settle(() => detailCalls[1]!.resolve({ ...full(B), name: 'stale' }));
    expect(result.current.deathDetail).toBe(B);
    expect(result.current.deathsError).toBeNull();

    const grown = { ...LIST, deaths: [...LIST.deaths, death(9, 13, 5000)], totalDeaths: 4 };
    await settle(() => listCalls[1]!.resolve(grown));
    await settle(() => detailCalls[2]!.resolve(full(B)));
    expect(result.current.deaths).toBe(grown);
    expect(result.current.deathDetail).toEqual(full(B));

    // A's detail is from the older report: reopening refetches it.
    act(() => result.current.openDeath(A));
    expect(result.current.deathDetail).toEqual(full(A));
    expect(result.current.detailLoading).toBe(true);
    expect(detailKeys().slice(3)).toEqual([A.key]);
  });

  it('refreshes the open section uncached and a closed one plainly on its next read', async () => {
    const { result, rerender } = setup({ active: true });
    await settle(() => listCalls[0]!.resolve(LIST));
    act(() => result.current.openDeath(A));
    act(() => result.current.refreshDeaths());
    expect(listCalls.slice(1).map((c) => c.fresh)).toEqual([true]);
    expect(detailCalls.map((c) => [c.key, c.fresh])).toEqual([
      [A.key, false],
      [A.key, true],
    ]);
    expect(result.current.selectedDeathKey).toBe(A.key);
    await settle(() => listCalls[1]!.resolve(LIST));
    await settle(() => detailCalls[1]!.resolve(full(A)));
    rerender({ active: true, enc: { ...ENC } });
    expect(listCalls).toHaveLength(2);
    expect(detailCalls).toHaveLength(2);

    act(() => result.current.closeDeath());
    rerender({ active: false });
    act(() => result.current.refreshDeaths());
    expect(listCalls).toHaveLength(2);
    rerender({ active: true });
    expect(listCalls.slice(2).map((c) => c.fresh)).toEqual([false]);
  });

  it('refreshes a death opened from a skull uncached while its section is closed', async () => {
    const { result, rerender } = setup({ active: false });
    act(() => result.current.openDeathKey(B.key));
    await settle(() => listCalls[0]!.resolve(LIST));
    await settle(() => detailCalls[0]!.resolve(full(B)));

    act(() => result.current.refreshDeaths());
    expect(listCalls.slice(1).map((c) => c.fresh)).toEqual([true]);
    expect(detailCalls.slice(1).map((c) => [c.key, c.fresh])).toEqual([[B.key, true]]);
    expect(result.current.deathDetail).toEqual(full(B));
    await settle(() => listCalls[1]!.resolve(LIST));
    await settle(() => detailCalls[1]!.resolve(full(B)));

    // A live poll is still a plain read, open death or not.
    rerender({ active: false, end: 2000 });
    expect(listCalls.slice(2).map((c) => c.fresh)).toEqual([false]);
    expect(detailCalls.slice(2).map((c) => [c.key, c.fresh])).toEqual([[B.key, false]]);
  });

  it('reads plainly again once a Refresh has landed', async () => {
    const { result } = setup({ active: true });
    await settle(() => listCalls[0]!.resolve(LIST));
    act(() => result.current.openDeath(A));
    await settle(() => detailCalls[0]!.resolve(full(A)));
    act(() => result.current.refreshDeaths());
    await settle(() => listCalls[1]!.resolve(LIST));
    await settle(() => detailCalls[1]!.resolve(full(A)));

    act(() => result.current.openDeath(C));
    expect(detailCalls.slice(2).map((c) => [c.key, c.fresh])).toEqual([[C.key, false]]);
    expect(listCalls).toHaveLength(2);
  });

  it.each(['before closing', 'after closing', 'before switching'])(
    'resumes plain reads when a refreshed detail fails %s',
    async (timing) => {
      const { result, rerender } = setup({ active: true });
      await settle(() => listCalls[0]!.resolve(LIST));
      act(() => result.current.openDeath(A));
      await settle(() => detailCalls[0]!.resolve(full(A)));
      act(() => result.current.refreshDeaths());
      await settle(() => listCalls[1]!.resolve(LIST));

      if (timing === 'after closing') act(() => result.current.closeDeath());
      await settle(() => detailCalls[1]!.reject(new Error('503 Service Unavailable')));
      if (timing === 'before closing') act(() => result.current.closeDeath());

      if (timing === 'before switching') {
        act(() => result.current.openDeath(B));
        expect(detailCalls.slice(2).map((c) => [c.key, c.fresh])).toEqual([[B.key, false]]);
      } else {
        rerender({ active: true, end: 2000 });
        expect(listCalls.slice(2).map((c) => c.fresh)).toEqual([false]);
      }
    },
  );

  it.each(['list', 'detail'])('polls normally after a failed detail refresh when the %s finishes first', async (first) => {
    const { result, rerender } = setup({ active: false });
    act(() => result.current.openDeathKey(A.key));
    await settle(() => listCalls[0]!.resolve(LIST));
    await settle(() => detailCalls[0]!.resolve(full(A)));
    act(() => result.current.refreshDeaths());
    const finishList = () => listCalls[1]!.resolve(LIST);
    const failDetail = () => detailCalls[1]!.reject(new Error('503 Service Unavailable'));
    await settle(first === 'list' ? finishList : failDetail);
    await settle(first === 'list' ? failDetail : finishList);
    expect(result.current.deathsRefreshing).toBe(false);

    for (const i of [2, 3]) {
      rerender({ active: false, end: i * 1000 });
      await settle(() => listCalls[i]!.resolve(LIST));
      await settle(() => detailCalls[i]!.reject(new Error('503 Service Unavailable')));
      expect(result.current.deathDetail).toEqual(full(A));
      expect(result.current.detailError).toBe('503 Service Unavailable');
    }
    expect(listCalls.map((c) => c.fresh)).toEqual([false, true, false, false]);
    expect(detailCalls.map((c) => c.fresh)).toEqual([false, true, false, false]);

    act(() => result.current.retryDetail());
    expect(detailCalls[4]).toMatchObject({ key: A.key, fresh: true });
    expect(listCalls).toHaveLength(4);
  });

  it('keeps a fresh detail retry scoped to its death through a superseding poll', async () => {
    const { result, rerender } = setup({ active: true });
    await settle(() => listCalls[0]!.resolve(LIST));
    act(() => result.current.openDeath(A));
    act(() => result.current.refreshDeaths());
    await settle(() => listCalls[1]!.resolve(LIST));
    await settle(() => detailCalls[1]!.reject(new Error('503 Service Unavailable')));

    act(() => result.current.retryDetail());
    expect(detailCalls[2]).toMatchObject({ key: A.key, fresh: true });
    expect(result.current.deathsRefreshing).toBe(true);
    rerender({ active: true, end: 2000 });
    expect(detailCalls[2]!.signal.aborted).toBe(true);
    expect(listCalls[2]!.fresh).toBe(false);
    expect(detailCalls[3]).toMatchObject({ key: A.key, fresh: true });
    await settle(() => detailCalls[2]!.resolve(full(A)));
    expect(result.current.deathDetail).toBe(A);
    act(() => result.current.openDeath(B));
    expect(detailCalls[4]).toMatchObject({ key: B.key, fresh: false });
    expect(result.current.deathsRefreshing).toBe(false);
  });

  it.each(['list', 'detail'])('keeps only the failed list retry uncached when the %s finishes first', async (first) => {
    const { result } = setup({ active: false });
    act(() => result.current.openDeathKey(A.key));
    await settle(() => listCalls[0]!.resolve(LIST));
    await settle(() => detailCalls[0]!.resolve(full(A)));
    act(() => result.current.refreshDeaths());
    const failList = () => listCalls[1]!.reject(new Error('429 Too Many Requests'));
    const finishDetail = () => detailCalls[1]!.resolve(full(A));
    await settle(first === 'list' ? failList : finishDetail);
    await settle(first === 'list' ? finishDetail : failList);

    expect(result.current.deaths).toBe(LIST);
    expect(result.current.deathsError).toBe('429 Too Many Requests');
    act(() => result.current.openDeathKey(B.key));
    expect(detailCalls[2]).toMatchObject({ key: B.key, fresh: false });
    expect(listCalls).toHaveLength(2);
    act(() => result.current.retryDeaths());
    expect(listCalls[2]!.fresh).toBe(true);
    expect(detailCalls).toHaveLength(3);
    act(() => result.current.openDeathKey(C.key));
    expect(detailCalls[3]).toMatchObject({ key: C.key, fresh: false });
    await settle(() => listCalls[2]!.resolve(LIST));
    expect(result.current.deathsError).toBeNull();
  });

  it('keeps new skulls in a pending detail refresh after the list fails', async () => {
    const { result } = setup({ active: true });
    await settle(() => listCalls[0]!.resolve(LIST));
    act(() => result.current.refreshDeaths());
    act(() => result.current.openDeath(A));
    await settle(() => listCalls[1]!.reject(new Error('503 Service Unavailable')));
    act(() => result.current.openDeath(B));
    expect(detailCalls[1]!.fresh).toBe(true);
    await settle(() => detailCalls[0]!.resolve(full(A)));
    await settle(() => detailCalls[1]!.resolve(full(B)));
    act(() => result.current.openDeath(C));
    expect(detailCalls[2]!.fresh).toBe(false);
  });

  it('keeps a Refresh uncached until it lands: pending opens and retries', async () => {
    const { result } = setup({ active: true });
    await settle(() => listCalls[0]!.resolve(LIST));
    act(() => result.current.refreshDeaths());
    // A death opened during the Refresh joins it.
    act(() => result.current.openDeath(A));
    expect(detailCalls.map((c) => [c.key, c.fresh])).toEqual([[A.key, true]]);
    await settle(() => listCalls[1]!.reject(new Error('503 Service Unavailable')));
    await settle(() => detailCalls[0]!.reject(new Error('Could not reach the server.')));
    expect(result.current.deaths).toBe(LIST);
    expect(result.current.deathDetail).toBe(A);

    act(() => result.current.retryDeaths());
    expect(listCalls.slice(2).map((c) => c.fresh)).toEqual([true]);
    await settle(() => listCalls[2]!.resolve(LIST));
    act(() => result.current.retryDetail());
    expect(detailCalls.slice(1).map((c) => [c.key, c.fresh])).toEqual([[A.key, true]]);
    await settle(() => detailCalls[1]!.resolve(full(A)));
    expect(result.current.deathDetail).toEqual(full(A));

    act(() => result.current.openDeath(B));
    expect(detailCalls.slice(2).map((c) => [c.key, c.fresh])).toEqual([[B.key, false]]);
    expect(listCalls).toHaveLength(3);
  });

  it('starts over for another encounter scope', async () => {
    const { result, rerender } = setup({ active: true });
    await settle(() => listCalls[0]!.resolve(LIST));
    act(() => result.current.openDeath(A));
    await settle(() => detailCalls[0]!.resolve(full(A)));

    rerender({ active: true, enc: { ...ENC, difficulty: 4 } });
    await act(async () => {});
    expect(listCalls[0]!.signal.aborted).toBe(true);
    expect(result.current.deaths).toBeNull();
    expect(result.current.selectedDeathKey).toBeNull();
    expect(listCalls).toHaveLength(2);
    act(() => result.current.openDeathKey(A.key));
    expect(detailKeys()).toEqual([A.key, A.key]);
  });

  it('cancels both the list and the selected death request on unmount', async () => {
    const { result, unmount } = setup({ active: false });
    act(() => result.current.openDeathKey(A.key));
    unmount();
    await act(async () => {});
    expect(listCalls[0]!.signal.aborted).toBe(true);
    expect(detailCalls[0]!.signal.aborted).toBe(true);
  });
});
