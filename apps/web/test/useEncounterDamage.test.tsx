import { StrictMode, type ReactNode } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, renderHook } from '@testing-library/react';
import type { DamageMechanic, DamageTakenMark, EncounterDamageTimeline } from '@raid/core';
import { api, type DamageMechanicsResponse, type EncounterRef } from '../src/api.js';
import { useEncounterDamage } from '../src/hooks/useEncounterDamage.js';

vi.mock('../src/api.js', () => ({
  api: { damageMechanics: vi.fn(), damageTimeline: vi.fn() },
}));

// Ranked subset of the L'ura DamageTaken table (Midnight Falls); Shattered Sky is the marquee default.
const SKY = 1249797;
const GLAIVES = 1254076;
const SPLINTER = 1279581;
/** Heaven's Glaives' cast id: a death can name an id the damage list does not carry. */
const GLAIVES_CAST = 1253915;
const MECHANICS: DamageMechanic[] = [
  { abilityId: SKY, name: 'Shattered Sky', total: 2959571211, victimCount: 22, marquee: true },
  { abilityId: GLAIVES, name: "Heaven's Glaives", total: 80946066, victimCount: 9 },
  { abilityId: SPLINTER, name: 'Starsplinter', total: 9660544, victimCount: 3 },
];
const NAMES = new Map(MECHANICS.map((m) => [m.abilityId, m.name]));
/** The Tier 1 list as the server sends it: WCL's ability table caps targets, so it carries no headcount. */
const TABLE: DamageMechanic[] = MECHANICS.map(({ victimCount: _, ...m }) => m);

const mark = (pullId: number, actorId: number, abilityId: number, offsetMs: number): DamageTakenMark => ({
  kind: 'damage',
  pullId,
  actorId,
  abilityId,
  abilityName: NAMES.get(abilityId)!,
  offsetMs,
  amount: 100_000,
  hitCount: 1,
});
// Actor 13 is outside every pull's roster, so its row exists only while it has Starsplinter marks.
const MARKS = [
  mark(3, 11, SKY, 5000),
  mark(7, 12, SKY, 2000),
  mark(3, 11, GLAIVES, 5000),
  mark(7, 12, GLAIVES, 1000),
  mark(7, 12, SPLINTER, 1000),
  mark(3, 13, SPLINTER, 9000),
  mark(9, 11, SKY, 400),
];
const ACTORS = new Map([[11, 'Player B'], [12, 'Player C'], [13, 'Player A']]);

/** What the server answers for `abilities=ids`: every pull and roster row, marks only for those ids. */
function serve(ids: number[], pullIds = [3, 7]): EncounterDamageTimeline {
  // Like the server, a headcount only for requested ids that were hit in these pulls.
  const hit = MARKS.filter((m) => pullIds.includes(m.pullId) && ids.includes(m.abilityId));
  return {
    encounterID: 3183,
    encounterName: "L'ura",
    mechanics: TABLE.map((m) => {
      const victims = new Set(hit.filter((h) => h.abilityId === m.abilityId).map((h) => h.actorId)).size;
      return victims ? { ...m, victimCount: victims } : m;
    }),
    pulls: pullIds.map((pullId, i) => {
      const marks = MARKS.filter((m) => m.pullId === pullId && ids.includes(m.abilityId));
      const actorIds = new Set([11, 12, ...marks.map((m) => m.actorId)]);
      return {
        pullId,
        pullNumber: i + 1,
        label: `Pull ${i + 1}`,
        kill: false,
        fightPercentage: 40,
        durationMs: 60_000,
        phases: [],
        bossUses: [],
        players: [...actorIds]
          .map((actorId) => ({ actorId, name: ACTORS.get(actorId)!, marks: marks.filter((m) => m.actorId === actorId) }))
          .sort((a, b) => a.name.localeCompare(b.name)),
      };
    }),
  };
}
const listed = (mechanics = TABLE): DamageMechanicsResponse => ({ encounterID: 3183, encounterName: "L'ura", mechanics });

interface Call<T> {
  fresh: boolean;
  signal: AbortSignal;
  resolve: (v: T) => void;
  reject: (e: unknown) => void;
}
let mechCalls: Call<DamageMechanicsResponse>[] = [];
let tlCalls: (Call<EncounterDamageTimeline> & { ids: number[]; forPull?: number })[] = [];

beforeEach(() => {
  mechCalls = [];
  tlCalls = [];
  // Deferred responses: each test settles them in the order it wants. Aborting does not settle a
  // call, so a test can deliver an obsolete response late and check it is ignored.
  vi.mocked(api.damageMechanics).mockImplementation(
    (_code, _enc, opts = {}) =>
      new Promise((resolve, reject) => mechCalls.push({ fresh: !!opts.fresh, signal: opts.signal!, resolve, reject })),
  );
  vi.mocked(api.damageTimeline).mockImplementation(
    (_code, _enc, ids, opts = {}) =>
      new Promise((resolve, reject) =>
        tlCalls.push({ ids, forPull: opts.forPull, fresh: !!opts.fresh, signal: opts.signal!, resolve, reject }),
      ),
  );
});
afterEach(() => vi.clearAllMocks());

const ENC: EncounterRef = { encounterID: 3183, difficulty: 5 };
interface Props {
  active: boolean;
  enc?: EncounterRef;
  end?: number;
  pull?: number;
}
const strict = ({ children }: { children: ReactNode }) => <StrictMode>{children}</StrictMode>;
function setup(initial: Props) {
  return renderHook(({ active, enc = ENC, end = 1000, pull }: Props) => useEncounterDamage('tHWrbwRdF68JxNLG', enc, active, end, pull), {
    initialProps: initial,
    wrapper: strict,
  });
}
const settle = (fn: () => void) => act(async () => fn());
const toggle = (id: number) => (prev: Set<number>) => {
  const next = new Set(prev);
  if (!next.delete(id)) next.add(id);
  return next;
};
/** [abilityId, offsetMs] per mark on one pull row, in render order. */
function marksOf(tl: EncounterDamageTimeline | null, pullId: number, actorId: number) {
  const row = tl?.pulls.find((p) => p.pullId === pullId)?.players.find((p) => p.actorId === actorId);
  return row?.marks.map((m) => [m.abilityId, m.offsetMs]);
}

/** Open the section and land the defaults: list, then Shattered Sky's marks. */
async function loaded() {
  const hook = setup({ active: true });
  await settle(() => mechCalls[0]!.resolve(listed()));
  await settle(() => tlCalls[0]!.resolve(serve([SKY])));
  return hook;
}

describe('useEncounterDamage', () => {
  it('loads only when opened, then the defaults, once under StrictMode and equivalent props', async () => {
    const { result, rerender } = setup({ active: false });
    expect(mechCalls).toHaveLength(0);
    expect(result.current.damageTimeline).toBeNull();
    expect(result.current.selectionReady).toBe(false);
    expect(result.current.hasSelectionData).toBe(false);

    rerender({ active: true });
    expect(mechCalls).toHaveLength(1);
    expect(tlCalls).toHaveLength(0);
    expect(result.current.damageLoading).toBe(true);

    await settle(() => mechCalls[0]!.resolve(listed()));
    expect(result.current.mechanics).toEqual(TABLE);
    expect([...result.current.selectedDmg]).toEqual([SKY]);
    expect(result.current.selectionReady).toBe(true);
    expect(result.current.hasSelectionData).toBe(false);
    expect(tlCalls.map((c) => [c.ids, c.fresh])).toEqual([[[SKY], false]]);

    rerender({ active: true, enc: { ...ENC } });
    await settle(() => tlCalls[0]!.resolve(serve([SKY])));
    rerender({ active: false, enc: { ...ENC } });
    rerender({ active: true, enc: { ...ENC } });
    expect(mechCalls).toHaveLength(1);
    expect(tlCalls).toHaveLength(1);
    expect(result.current.damageLoading).toBe(false);
    expect(result.current.hasSelectionData).toBe(true);
    expect(result.current.damageError).toBeNull();
    expect(marksOf(result.current.damageTimeline, 3, 11)).toEqual([[SKY, 5000]]);
    // The headcount comes from the loaded hits; the list itself has none.
    expect(result.current.mechanics.map((m) => m.victimCount)).toEqual([2, undefined, undefined]);
  });

  it('distinguishes a cleared filter from defaults that have not loaded yet', async () => {
    const { result, rerender } = setup({ active: true });
    act(() => result.current.setSelectedDmg(new Set()));
    expect(result.current.selectionReady).toBe(true);
    expect(result.current.hasSelectionData).toBe(false);
    await settle(() => tlCalls[0]!.resolve(serve([])));
    expect(result.current.hasSelectionData).toBe(true);
    await settle(() => mechCalls[0]!.resolve(listed()));
    expect(result.current.selectedDmg.size).toBe(0);
    act(() => result.current.refreshDamage());
    expect(result.current.hasSelectionData).toBe(true);
    expect(result.current.damageLoading).toBe(true);
    rerender({ active: true, enc: { ...ENC, difficulty: 4 } });
    expect(result.current.selectionReady).toBe(false);
    expect(result.current.hasSelectionData).toBe(false);
  });

  it('restores omitted defaults before the list arrives without requesting an empty selection', async () => {
    const { result } = setup({ active: true });
    act(() => result.current.setSelectedDmg(new Set([GLAIVES])));
    act(() => result.current.resetDamageDefaults());
    expect(result.current.selectionReady).toBe(false);
    expect(result.current.selectedDmg.size).toBe(0);
    await settle(() => tlCalls[0]!.resolve(serve([GLAIVES])));
    expect(result.current.hasSelectionData).toBe(false);
    expect(tlCalls.map((c) => c.ids)).toEqual([[GLAIVES]]);
    await settle(() => mechCalls[0]!.resolve(listed()));
    expect(result.current.selectionReady).toBe(true);
    expect([...result.current.selectedDmg]).toEqual([SKY]);
    expect(tlCalls.map((c) => c.ids)).toEqual([[GLAIVES], [SKY]]);
    await settle(() => tlCalls[1]!.resolve(serve([SKY])));
    expect(result.current.hasSelectionData).toBe(true);
  });

  it('applies loaded defaults immediately and reuses their marks after an explicit clear', async () => {
    const { result } = await loaded();
    act(() => result.current.setSelectedDmg(new Set()));
    act(() => result.current.resetDamageDefaults());
    expect(result.current.selectionReady).toBe(true);
    expect([...result.current.selectedDmg]).toEqual([SKY]);
    expect(result.current.hasSelectionData).toBe(true);
    expect(tlCalls).toHaveLength(1);
  });

  it('can restore defaults from the timeline while the picker list is unavailable', async () => {
    const { result } = setup({ active: true });
    act(() => result.current.setSelectedDmg(new Set()));
    await settle(() => tlCalls[0]!.resolve(serve([])));
    act(() => result.current.resetDamageDefaults());
    expect(result.current.selectionReady).toBe(true);
    expect([...result.current.selectedDmg]).toEqual([SKY]);
    expect(tlCalls[1]!.ids).toEqual([SKY]);
  });

  it('retains complete results through a poll, failed refresh and retry even for zero hits', async () => {
    const { result, rerender } = setup({ active: true });
    act(() => result.current.setSelectedDmg(new Set([SKY, GLAIVES])));
    await settle(() => mechCalls[0]!.resolve(listed()));
    await settle(() => tlCalls[0]!.resolve(serve([SKY, GLAIVES], [9])));
    expect(result.current.hasSelectionData).toBe(true);
    rerender({ active: true, end: 2000 });
    expect(result.current.hasSelectionData).toBe(true);
    expect(result.current.damageLoading).toBe(true);
    act(() => result.current.refreshDamage());
    await settle(() => mechCalls[2]!.resolve(listed()));
    expect(result.current.hasSelectionData).toBe(true);
    expect(result.current.damageLoading).toBe(true);
    await settle(() => tlCalls[2]!.reject(new Error('503 Service Unavailable')));
    expect(result.current.hasSelectionData).toBe(true);
    expect(result.current.damageError).toBe('503 Service Unavailable');
    expect(result.current.damageLoading).toBe(false);
    act(() => result.current.retryDamage());
    expect(result.current.hasSelectionData).toBe(true);
    expect(result.current.damageLoading).toBe(true);
    await settle(() => tlCalls[3]!.resolve(serve([SKY, GLAIVES], [9])));
    expect(result.current.hasSelectionData).toBe(true);
    expect(result.current.damageLoading).toBe(false);
  });

  it('does not count retained marks as complete for new pulls or after deselection', async () => {
    const { result, rerender } = await loaded();
    rerender({ active: true, end: 2000 });
    act(() => result.current.setSelectedDmg(toggle(GLAIVES)));
    expect(result.current.hasSelectionData).toBe(false);
    await settle(() => tlCalls[2]!.resolve(serve([GLAIVES], [3, 7, 9])));
    expect(result.current.hasSelectionData).toBe(false);
    act(() => result.current.setSelectedDmg(toggle(SKY)));
    expect(result.current.hasSelectionData).toBe(true);
    act(() => result.current.setSelectedDmg(toggle(SKY)));
    expect(result.current.hasSelectionData).toBe(false);
    await settle(() => tlCalls[1]!.resolve(serve([SKY], [3, 7, 9])));
    expect(result.current.hasSelectionData).toBe(true);
  });

  it('keeps a selection made before opening and reports an id the list lacks', async () => {
    const { result, rerender } = setup({ active: false });
    act(() => result.current.setSelectedDmg(new Set([GLAIVES_CAST])));
    expect(mechCalls).toHaveLength(0);
    expect(result.current.unlistedDmg).toEqual([]);

    rerender({ active: true });
    expect(mechCalls).toHaveLength(1);
    expect(tlCalls.map((c) => c.ids)).toEqual([[GLAIVES_CAST]]);

    await settle(() => mechCalls[0]!.resolve(listed()));
    expect([...result.current.selectedDmg]).toEqual([GLAIVES_CAST]);
    expect(result.current.unlistedDmg).toEqual([GLAIVES_CAST]);
    await settle(() => tlCalls[0]!.resolve(serve([GLAIVES_CAST])));
    expect(result.current.damageTimeline?.pulls).toHaveLength(2);
    expect(result.current.damageError).toBeNull();
    expect(tlCalls).toHaveLength(1);
  });

  it('fetches only missing ids, shares in-flight requests and merges marks in a fixed order', async () => {
    const { result } = await loaded();

    act(() => result.current.setSelectedDmg(toggle(GLAIVES)));
    act(() => result.current.setSelectedDmg(toggle(GLAIVES)));
    act(() => result.current.setSelectedDmg(toggle(GLAIVES)));
    act(() => result.current.setSelectedDmg(toggle(SPLINTER)));
    expect(tlCalls.slice(1).map((c) => c.ids)).toEqual([[GLAIVES], [SPLINTER]]);
    expect(result.current.damageLoading).toBe(true);

    // Out of order: the later request lands first.
    await settle(() => tlCalls[2]!.resolve(serve([SPLINTER])));
    await settle(() => tlCalls[1]!.resolve(serve([GLAIVES])));
    const tl = result.current.damageTimeline;
    expect(marksOf(tl, 3, 11)).toEqual([[SKY, 5000], [GLAIVES, 5000]]);
    expect(marksOf(tl, 7, 12)).toEqual([[GLAIVES, 1000], [SPLINTER, 1000], [SKY, 2000]]);
    expect(tl?.pulls[0]!.players.map((p) => p.name)).toEqual(['Player A', 'Player B', 'Player C']);
    expect(marksOf(tl, 3, 13)).toEqual([[SPLINTER, 9000]]);
    expect(result.current.damageLoading).toBe(false);

    act(() => result.current.setSelectedDmg(new Set()));
    act(() => result.current.setSelectedDmg(new Set([SKY, GLAIVES, SPLINTER])));
    expect(tlCalls).toHaveLength(3);
    expect(result.current.damageTimeline).toBe(tl);
  });

  it('fills in earlier mechanics when a new selection discovers another pull', async () => {
    const { result } = await loaded();
    act(() => result.current.setSelectedDmg(toggle(GLAIVES)));
    await settle(() => tlCalls[1]!.resolve(serve([GLAIVES], [3, 7, 9])));
    act(() => result.current.setSelectedDmg(toggle(GLAIVES)));

    expect(result.current.hasSelectionData).toBe(false);
    expect(result.current.mechanics[0]!.victimCount).toBeUndefined();
    expect(marksOf(result.current.damageTimeline, 3, 11)).toEqual([[SKY, 5000], [GLAIVES, 5000]]);
    expect(tlCalls.slice(2).map((c) => c.ids)).toEqual([[SKY]]);
    await settle(() => tlCalls[2]!.resolve(serve([SKY], [3, 7, 9])));
    expect(result.current.hasSelectionData).toBe(true);
    expect(marksOf(result.current.damageTimeline, 9, 11)).toEqual([[SKY, 400]]);
    act(() => result.current.setSelectedDmg(toggle(GLAIVES)));
    expect(result.current.hasSelectionData).toBe(true);
    expect(tlCalls).toHaveLength(3);
  });

  it.each(['id', 'duration'])('invalidates cached coverage when only a pull’s %s changes', async (change) => {
    const { result } = await loaded();
    const updated = (ids: number[]) => {
      const tl = serve(ids, change === 'id' ? [3, 9] : [3, 7]);
      if (change === 'duration') tl.pulls[1]!.durationMs += 5000;
      return tl;
    };
    act(() => result.current.setSelectedDmg(new Set([GLAIVES])));
    await settle(() => tlCalls[1]!.resolve(updated([GLAIVES])));
    expect(result.current.hasSelectionData).toBe(true);
    expect(tlCalls).toHaveLength(2);
    expect(marksOf(result.current.damageTimeline, 3, 11)).toEqual([[SKY, 5000], [GLAIVES, 5000]]);
    if (change === 'duration') expect(marksOf(result.current.damageTimeline, 7, 12)).toEqual([[GLAIVES, 1000]]);
    act(() => result.current.setSelectedDmg(toggle(SKY)));
    expect(result.current.hasSelectionData).toBe(false);
    expect(tlCalls[2]!.ids).toEqual([SKY]);
    await settle(() => tlCalls[2]!.resolve(updated([SKY])));
    expect(result.current.hasSelectionData).toBe(true);
  });

  it.each(['pulls', 'duration', 'id'])('keeps newer rows when a late response has stale %s', async (change) => {
    const { result } = setup({ active: true });
    await settle(() => mechCalls[0]!.resolve(listed()));
    act(() => result.current.setSelectedDmg(toggle(GLAIVES)));
    const newer = (ids: number[]) => {
      const pulls = change === 'id' ? [3, 9] : [3, 7];
      const tl = serve(ids, change === 'pulls' ? [3, 7, 9] : pulls);
      if (change === 'duration') tl.pulls[1]!.durationMs += 5000;
      return tl;
    };
    await settle(() => tlCalls[1]!.resolve(newer([GLAIVES])));
    const shown = result.current.damageTimeline;
    await settle(() => tlCalls[0]!.resolve(serve([SKY])));
    expect(result.current.damageTimeline).toEqual(shown);
    expect(result.current.hasSelectionData).toBe(false);
    expect(tlCalls[2]!.ids).toEqual([SKY]);

    if (change !== 'id') {
      // A stale server cache must not cause an unbounded retry loop.
      await settle(() => tlCalls[2]!.resolve(serve([SKY])));
      expect(result.current.damageTimeline).toEqual(shown);
      expect(result.current.hasSelectionData).toBe(false);
      expect(result.current.damageError).toBeTruthy();
      expect(tlCalls).toHaveLength(3);
      act(() => result.current.retryDamage());
    }
    await settle(() => tlCalls.at(-1)!.resolve(newer([SKY])));
    expect(result.current.hasSelectionData).toBe(true);
    expect(result.current.damageError).toBeNull();
    expect(marksOf(result.current.damageTimeline, 3, 11)).toEqual([[SKY, 5000], [GLAIVES, 5000]]);
  });

  it('stops automatic requests if the pull grows between every pair of reads', async () => {
    const { result } = await loaded();
    act(() => result.current.setSelectedDmg(toggle(GLAIVES)));
    for (const i of [1, 2, 3]) {
      const call = tlCalls[i]!;
      const next = serve(call.ids);
      next.pulls[1]!.durationMs += i * 1000;
      await settle(() => call.resolve(next));
    }
    expect(result.current.hasSelectionData).toBe(false);
    expect(result.current.damageError).toBeTruthy();
    expect(tlCalls).toHaveLength(4);
  });

  it('keeps loaded marks when one mechanic fails and retries only when asked', async () => {
    const { result, rerender } = await loaded();
    act(() => result.current.setSelectedDmg(toggle(GLAIVES)));
    await settle(() => tlCalls[1]!.reject(new Error('Could not reach the server.')));
    expect(result.current.damageError).toBe('Could not reach the server.');
    expect(result.current.hasSelectionData).toBe(false);
    expect(result.current.damageLoading).toBe(false);
    expect(marksOf(result.current.damageTimeline, 3, 11)).toEqual([[SKY, 5000]]);

    rerender({ active: true, enc: { ...ENC } });
    act(() => result.current.setSelectedDmg((prev) => new Set(prev)));
    expect(tlCalls).toHaveLength(2);

    act(() => result.current.retryDamage());
    expect(tlCalls.slice(2).map((c) => c.ids)).toEqual([[GLAIVES]]);
    await settle(() => tlCalls[2]!.resolve(serve([GLAIVES])));
    expect(result.current.damageError).toBeNull();
    expect(marksOf(result.current.damageTimeline, 3, 11)).toEqual([[SKY, 5000], [GLAIVES, 5000]]);

    // Dropping a failed mechanic clears its error; picking it again is a new attempt.
    act(() => result.current.setSelectedDmg(toggle(SPLINTER)));
    await settle(() => tlCalls[3]!.reject(new Error('429 Too Many Requests')));
    expect(result.current.damageError).toBe('429 Too Many Requests');
    act(() => result.current.setSelectedDmg(toggle(SPLINTER)));
    expect(result.current.damageError).toBeNull();
    act(() => result.current.setSelectedDmg(toggle(SPLINTER)));
    expect(tlCalls.slice(4).map((c) => c.ids)).toEqual([[SPLINTER]]);
  });

  it('waits for an explicit retry after the mechanic list fails', async () => {
    const { result, rerender } = setup({ active: true });
    await settle(() => mechCalls[0]!.reject(new Error('Encounter 3183 not found in report tHWrbwRdF68JxNLG')));
    expect(result.current.damageError).toBe('Encounter 3183 not found in report tHWrbwRdF68JxNLG');
    expect(result.current.selectionReady).toBe(false);
    expect(result.current.hasSelectionData).toBe(false);
    rerender({ active: false });
    rerender({ active: true });
    expect(mechCalls).toHaveLength(1);
    expect(tlCalls).toHaveLength(0);

    act(() => result.current.retryDamage());
    expect(mechCalls).toHaveLength(2);
    await settle(() => mechCalls[1]!.resolve(listed()));
    expect(result.current.damageError).toBeNull();
    expect(tlCalls.map((c) => c.ids)).toEqual([[SKY]]);
  });

  it('reloads with plain reads when the report grows and ignores the older responses', async () => {
    const { result, rerender } = await loaded();
    act(() => result.current.setSelectedDmg(toggle(GLAIVES)));
    const shown = result.current.damageTimeline;

    rerender({ active: true, end: 2000 });
    expect(tlCalls[1]!.signal.aborted).toBe(true);
    expect(mechCalls.slice(1).map((c) => c.fresh)).toEqual([false]);
    expect(tlCalls.slice(2).map((c) => [c.ids, c.fresh])).toEqual([[[SKY, GLAIVES], false]]);
    expect(result.current.damageTimeline).toBe(shown);
    expect(result.current.damageLoading).toBe(true);
    expect(result.current.hasSelectionData).toBe(false);

    await settle(() => tlCalls[1]!.resolve(serve([GLAIVES])));
    await settle(() => tlCalls[1]!.reject(new Error('aborted')));
    expect(result.current.damageTimeline).toBe(shown);
    expect(result.current.damageError).toBeNull();

    // The new list lands before the marks: the shown headcount stays until they replace it.
    await settle(() => mechCalls[1]!.resolve(listed()));
    expect(result.current.mechanics[0]!.victimCount).toBe(2);
    await settle(() => tlCalls[2]!.resolve(serve([SKY, GLAIVES], [3, 7, 9])));
    expect(result.current.damageTimeline?.pulls.map((p) => p.pullId)).toEqual([3, 7, 9]);
    expect(marksOf(result.current.damageTimeline, 9, 11)).toEqual([[SKY, 400]]);
    expect(result.current.damageLoading).toBe(false);
    expect(mechCalls).toHaveLength(2);
    expect(tlCalls).toHaveLength(3);
  });

  it('refreshes the open section uncached and a closed one plainly on its next visit', async () => {
    const { result, rerender } = await loaded();
    act(() => result.current.refreshDamage());
    expect(mechCalls.slice(1).map((c) => c.fresh)).toEqual([true]);
    expect(tlCalls.slice(1).map((c) => [c.ids, c.fresh])).toEqual([[[SKY], true]]);
    await settle(() => mechCalls[1]!.resolve(listed()));
    await settle(() => tlCalls[1]!.resolve(serve([SKY])));
    rerender({ active: true, enc: { ...ENC } });
    expect(mechCalls).toHaveLength(2);
    expect(tlCalls).toHaveLength(2);

    rerender({ active: false });
    act(() => result.current.refreshDamage());
    expect(mechCalls).toHaveLength(2);
    rerender({ active: true });
    expect(mechCalls.slice(2).map((c) => c.fresh)).toEqual([false]);
    expect(tlCalls.slice(2).map((c) => [c.ids, c.fresh])).toEqual([[[SKY], false]]);
  });

  it.each(['success', 'failure'])('keeps Refresh busy after clearing mechanics until rows arrive (%s)', async (outcome) => {
    const { result } = await loaded();
    act(() => result.current.refreshDamage());
    await settle(() => mechCalls[1]!.resolve(listed()));
    expect(result.current.damageRefreshing).toBe(true);
    act(() => result.current.setSelectedDmg(new Set()));
    expect(result.current.damageRefreshing).toBe(true);
    expect(tlCalls).toHaveLength(2);
    if (outcome === 'failure') {
      await settle(() => tlCalls[1]!.reject(new Error('503 Service Unavailable')));
      expect(result.current.damageRefreshing).toBe(true);
      expect(tlCalls[2]).toMatchObject({ ids: [], fresh: true });
    }
    const pending = tlCalls.at(-1)!;
    await settle(() => pending.resolve(serve(pending.ids, [3, 7, 9])));
    expect(result.current.damageTimeline?.pulls.map((p) => p.pullId)).toEqual([3, 7, 9]);
    expect(result.current.damageRefreshing).toBe(false);
    expect(result.current.damageError).toBeNull();
  });

  it('reads plainly again once a Refresh has landed', async () => {
    const { result, rerender } = await loaded();
    act(() => result.current.refreshDamage());
    await settle(() => mechCalls[1]!.resolve(listed()));
    await settle(() => tlCalls[1]!.resolve(serve([SKY])));

    act(() => result.current.setSelectedDmg(toggle(GLAIVES)));
    expect(tlCalls.slice(2).map((c) => [c.ids, c.fresh])).toEqual([[[GLAIVES], false]]);
    await settle(() => tlCalls[2]!.resolve(serve([GLAIVES])));
    rerender({ active: true, end: 2000 });
    expect(mechCalls.slice(2).map((c) => c.fresh)).toEqual([false]);
    expect(tlCalls.slice(3).map((c) => [c.ids, c.fresh])).toEqual([[[SKY, GLAIVES], false]]);
  });

  it.each(['before', 'after'])('ends a Refresh when a failed extra mechanic is dropped %s its response', async (when) => {
    const { result, rerender } = await loaded();
    act(() => result.current.refreshDamage());
    act(() => result.current.setSelectedDmg(toggle(GLAIVES)));
    await settle(() => mechCalls[1]!.resolve(listed()));
    await settle(() => tlCalls[1]!.resolve(serve([SKY])));
    expect(tlCalls[2]!.fresh).toBe(true);
    if (when === 'before') act(() => result.current.setSelectedDmg(toggle(GLAIVES)));
    await settle(() => tlCalls[2]!.reject(new Error('503 Service Unavailable')));
    if (when === 'after') act(() => result.current.setSelectedDmg(toggle(GLAIVES)));
    expect(result.current.damageError).toBeNull();
    expect(tlCalls).toHaveLength(3);
    rerender({ active: true, end: 2000 });
    expect(mechCalls[2]!.fresh).toBe(false);
    expect(tlCalls[3]!.fresh).toBe(false);
  });

  it('refreshes the default marks uncached even if the first mechanic list is still pending', async () => {
    const { result } = setup({ active: true });
    act(() => result.current.refreshDamage());
    expect(mechCalls.map((c) => c.fresh)).toEqual([false, true]);
    await settle(() => mechCalls[1]!.resolve(listed()));
    expect(tlCalls.map((c) => [c.ids, c.fresh])).toEqual([[[SKY], true]]);
    await settle(() => tlCalls[0]!.resolve(serve([SKY])));
    act(() => result.current.setSelectedDmg(toggle(GLAIVES)));
    expect(tlCalls.slice(1).map((c) => [c.ids, c.fresh])).toEqual([[[GLAIVES], false]]);
  });

  it('keeps a Refresh uncached until it lands: pending picks, a poll on top and retries', async () => {
    const { result, rerender } = await loaded();
    act(() => result.current.refreshDamage());
    // A pick during the Refresh joins it, so its pulls match the rest of the view.
    act(() => result.current.setSelectedDmg(toggle(GLAIVES)));
    expect(tlCalls.slice(1).map((c) => [c.ids, c.fresh])).toEqual([[[SKY], true], [[GLAIVES], true]]);

    rerender({ active: true, end: 2000 });
    expect(mechCalls.slice(2).map((c) => c.fresh)).toEqual([true]);
    expect(tlCalls.slice(3).map((c) => [c.ids, c.fresh])).toEqual([[[SKY, GLAIVES], true]]);
    await settle(() => mechCalls[2]!.resolve(listed()));
    await settle(() => tlCalls[3]!.reject(new Error('503 Service Unavailable')));
    expect(result.current.damageError).toBe('503 Service Unavailable');
    expect(marksOf(result.current.damageTimeline, 3, 11)).toEqual([[SKY, 5000]]);
    expect(result.current.selectedDmg).toEqual(new Set([SKY, GLAIVES]));

    rerender({ active: true, enc: { ...ENC }, end: 2000 });
    expect(tlCalls).toHaveLength(4);
    act(() => result.current.retryDamage());
    expect(tlCalls.slice(4).map((c) => [c.ids, c.fresh])).toEqual([[[SKY, GLAIVES], true]]);
    await settle(() => tlCalls[4]!.resolve(serve([SKY, GLAIVES])));
    expect(result.current.damageError).toBeNull();

    act(() => result.current.setSelectedDmg(toggle(SPLINTER)));
    expect(tlCalls.slice(5).map((c) => [c.ids, c.fresh])).toEqual([[[SPLINTER], false]]);
    expect(mechCalls).toHaveLength(3);
  });

  it('never brings back an older reload\'s marks or headcount for a mechanic picked again', async () => {
    const { result, rerender } = await loaded();
    act(() => result.current.setSelectedDmg(toggle(GLAIVES)));
    await settle(() => tlCalls[1]!.resolve(serve([GLAIVES])));
    act(() => result.current.setSelectedDmg(toggle(GLAIVES)));
    // Unpicked but loaded this generation: picking it again reuses it.
    act(() => result.current.setSelectedDmg(toggle(GLAIVES)));
    expect(tlCalls).toHaveLength(2);
    act(() => result.current.setSelectedDmg(toggle(GLAIVES)));

    rerender({ active: true, end: 2000 });
    expect(tlCalls.slice(2).map((c) => c.ids)).toEqual([[SKY]]);
    act(() => result.current.setSelectedDmg(toggle(GLAIVES)));
    expect(tlCalls.slice(3).map((c) => c.ids)).toEqual([[GLAIVES]]);
    expect(result.current.hasSelectionData).toBe(false);
    const glaives = () => result.current.mechanics.find((m) => m.abilityId === GLAIVES)!;
    // Still picked from before the reload, Shattered Sky keeps its marks while the new ones load.
    expect(marksOf(result.current.damageTimeline, 3, 11)).toEqual([[SKY, 5000]]);
    expect(glaives().victimCount).toBeUndefined();
    expect(result.current.mechanics[0]!.victimCount).toBe(2);

    await settle(() => tlCalls[3]!.reject(new Error('Could not reach the server.')));
    expect(marksOf(result.current.damageTimeline, 3, 11)).toEqual([[SKY, 5000]]);
    expect(glaives().victimCount).toBeUndefined();

    // A picked mechanic that fails, then is dropped, leaves nothing behind either.
    act(() => result.current.setSelectedDmg(toggle(GLAIVES)));
    act(() => result.current.setSelectedDmg(toggle(GLAIVES)));
    await settle(() => tlCalls[4]!.resolve(serve([GLAIVES], [9])));
    // Hit by nothing in the new pulls: no headcount, and no older one carried in its place.
    expect(glaives().victimCount).toBeUndefined();
    await settle(() => tlCalls[2]!.resolve(serve([SKY], [3, 7, 9])));
    expect(marksOf(result.current.damageTimeline, 3, 11)).toEqual([[SKY, 5000]]);
    expect(marksOf(result.current.damageTimeline, 9, 11)).toEqual([[SKY, 400]]);
    expect(result.current.mechanics[0]!.victimCount).toBe(2);
  });

  it('loads the pull rows without marks when the encounter lists no mechanics', async () => {
    const { result } = setup({ active: true });
    await settle(() => mechCalls[0]!.resolve(listed([])));
    expect(result.current.selectedDmg.size).toBe(0);
    expect(result.current.selectionReady).toBe(true);
    expect(tlCalls.map((c) => c.ids)).toEqual([[]]);
    expect(result.current.damageLoading).toBe(true);
    await settle(() => tlCalls[0]!.resolve(serve([])));
    expect(result.current.damageTimeline?.pulls[0]!.players.map((p) => p.name)).toEqual(['Player B', 'Player C']);
    expect(result.current.damageLoading).toBe(false);
    expect(tlCalls).toHaveLength(1);
  });

  async function emptySelection() {
    const hook = setup({ active: true });
    act(() => hook.result.current.setSelectedDmg(new Set()));
    await settle(() => mechCalls[0]!.resolve(listed()));
    expect(tlCalls.map((c) => c.ids)).toEqual([[]]);
    return hook;
  }

  it('recovers from a failed empty selection when a mechanic supplies the pull rows', async () => {
    const { result, rerender } = await emptySelection();
    await settle(() => tlCalls[0]!.reject(new Error('503 Service Unavailable')));
    expect(result.current.hasSelectionData).toBe(false);
    expect(result.current.damageError).toBe('503 Service Unavailable');
    rerender({ active: true });
    expect(tlCalls.map((c) => c.ids)).toEqual([[]]);

    act(() => result.current.setSelectedDmg(toggle(SKY)));
    expect(result.current.damageError).toBeNull();
    await settle(() => tlCalls[1]!.resolve(serve([SKY])));
    expect(marksOf(result.current.damageTimeline, 3, 11)).toEqual([[SKY, 5000]]);
    expect(result.current.damageError).toBeNull();
    act(() => result.current.setSelectedDmg(new Set()));
    act(() => result.current.setSelectedDmg(toggle(SKY)));
    expect(result.current.damageError).toBeNull();
    expect(tlCalls.map((c) => c.ids)).toEqual([[], [SKY]]);
  });

  it.each(['failure', 'success'])('ignores a late empty selection %s after mechanic rows land', async (outcome) => {
    const { result } = await emptySelection();
    act(() => result.current.setSelectedDmg(toggle(SKY)));
    await settle(() => tlCalls[1]!.resolve(serve([SKY])));
    const shown = result.current.damageTimeline;
    expect(marksOf(shown, 3, 11)).toEqual([[SKY, 5000]]);
    expect(result.current.damageLoading).toBe(false);
    if (outcome === 'failure') await settle(() => tlCalls[0]!.reject(new Error('503 Service Unavailable')));
    else await settle(() => tlCalls[0]!.resolve(serve([], [3])));
    expect(result.current.damageError).toBeNull();
    expect(result.current.damageLoading).toBe(false);
    expect(result.current.damageTimeline).toBe(shown);
    expect(tlCalls.map((c) => c.ids)).toEqual([[], [SKY]]);
  });

  it('retries a failed empty selection only on request', async () => {
    const { result, rerender } = await emptySelection();
    await settle(() => tlCalls[0]!.reject(new Error('503 Service Unavailable')));
    rerender({ active: false });
    rerender({ active: true });
    expect(tlCalls).toHaveLength(1);
    act(() => result.current.retryDamage());
    expect(tlCalls.map((c) => c.ids)).toEqual([[], []]);
    await settle(() => tlCalls[1]!.resolve(serve([])));
    expect(result.current.damageError).toBeNull();
    expect(result.current.damageTimeline?.pulls).toHaveLength(2);
    expect(mechCalls).toHaveLength(1);
  });

  it('cancels in-flight requests on unmount and ignores what arrives after', async () => {
    const { result, unmount } = setup({ active: true });
    const before = result.current;
    unmount();
    await act(async () => {});
    expect(mechCalls[0]!.signal.aborted).toBe(true);
    await settle(() => mechCalls[0]!.resolve(listed()));
    expect(result.current).toBe(before);
    expect(tlCalls).toHaveLength(0);
  });

  describe('with one pull on screen', () => {
    /** The server read only `ready`: no marks elsewhere and no headcounts. */
    const partial = (ids: number[], ready: number[], pullIds = [3, 7]): EncounterDamageTimeline => {
      const tl = serve(ids, pullIds);
      return {
        ...tl, readyPullIds: ready, mechanics: TABLE,
        pulls: tl.pulls.map((p) => ready.includes(p.pullId) ? p
          : { ...p, players: p.players.filter((x) => x.actorId !== 13).map((x) => ({ ...x, marks: [] })) }),
      };
    };
    const asked = (from = 0) => tlCalls.slice(from).map((c) => [c.ids, c.forPull]);
    async function onPull(pull: number) {
      const hook = setup({ active: true, pull });
      await settle(() => mechCalls[0]!.resolve(listed()));
      await settle(() => tlCalls[0]!.resolve(partial([SKY], [pull])));
      return hook;
    }

    it('reads each pull once, as it comes into view, then the rest for a comparison', async () => {
      const { result, rerender } = await onPull(3);
      expect(asked()).toEqual([[[SKY], 3]]);
      expect(result.current.hasSelectionData).toBe(true);
      expect(result.current.mechanics[0]!.victimCount).toBeUndefined();
      expect([...result.current.unreadPulls]).toEqual([7]);

      rerender({ active: true, pull: 7 });
      expect(asked(1)).toEqual([[[SKY], 7]]);
      expect(result.current.hasSelectionData).toBe(false);
      expect(result.current.damageLoading).toBe(true);
      await settle(() => tlCalls[1]!.resolve(partial([SKY], [7])));
      expect(result.current.hasSelectionData).toBe(true);
      expect(marksOf(result.current.damageTimeline, 3, 11)).toEqual([[SKY, 5000]]);
      expect(marksOf(result.current.damageTimeline, 7, 12)).toEqual([[SKY, 2000]]);
      expect(result.current.unreadPulls.size).toBe(0);

      rerender({ active: true, pull: 3 });
      expect(result.current.hasSelectionData).toBe(true);
      expect(tlCalls).toHaveLength(2);
    });

    it('never offers a comparison until every pull is read', async () => {
      const { result, rerender } = await onPull(3);
      rerender({ active: true });
      expect(asked(1)).toEqual([[[SKY], undefined]]);
      expect(result.current.hasSelectionData).toBe(false);
      expect([...result.current.unreadPulls]).toEqual([7]);
      await settle(() => tlCalls[1]!.reject(new Error('503 Service Unavailable')));
      expect(result.current.hasSelectionData).toBe(false);
      expect([...result.current.unreadPulls]).toEqual([7]);
      act(() => result.current.retryDamage());
      await settle(() => tlCalls[2]!.resolve(serve([SKY])));
      expect(result.current.hasSelectionData).toBe(true);
      expect(result.current.unreadPulls.size).toBe(0);
      expect(result.current.mechanics[0]!.victimCount).toBe(2);
    });

    it('asks again for the same sets of mechanics, whose pages are already stored', async () => {
      const { result, rerender } = await onPull(3);
      rerender({ active: true, pull: 7 });
      await settle(() => tlCalls[1]!.resolve(partial([SKY], [7])));
      act(() => result.current.setSelectedDmg(toggle(GLAIVES)));
      expect(asked(2)).toEqual([[[GLAIVES], 7]]);
      await settle(() => tlCalls[2]!.resolve(partial([GLAIVES], [7])));
      rerender({ active: true, end: 1000 });
      expect(asked(3)).toEqual([[[GLAIVES], undefined]]);
      await settle(() => tlCalls[3]!.resolve(serve([GLAIVES])));
      expect(result.current.hasSelectionData).toBe(true);
    });

    it('splits a comparison by which pulls each mechanic was read for', async () => {
      const hook = setup({ active: true, pull: 3 });
      await settle(() => mechCalls[0]!.resolve(listed()));
      await settle(() => tlCalls[0]!.resolve(partial([SKY], [3], [3, 7, 9])));
      hook.rerender({ active: true, pull: 7 });
      await settle(() => tlCalls[1]!.resolve(partial([SKY], [7], [3, 7, 9])));
      act(() => hook.result.current.setSelectedDmg(toggle(GLAIVES)));
      await settle(() => tlCalls[2]!.resolve(partial([GLAIVES], [7], [3, 7, 9])));
      hook.rerender({ active: true });
      expect(asked(3)).toEqual([[[SKY], undefined], [[GLAIVES], undefined]]);
    });

    it('drops the read and the error of a pull no longer on screen', async () => {
      const { result, rerender } = await onPull(3);
      rerender({ active: true, pull: 7 });
      rerender({ active: true, pull: 3 });
      expect(tlCalls[1]!.signal.aborted).toBe(true);
      expect(result.current.damageLoading).toBe(false);
      await settle(() => tlCalls[1]!.reject(new Error('aborted')));
      expect(result.current.damageError).toBeNull();

      rerender({ active: true, pull: 7 });
      await settle(() => tlCalls[2]!.reject(new Error('Could not reach the server.')));
      expect(result.current.damageError).toBe('Could not reach the server.');
      expect(result.current.hasSelectionData).toBe(false);
      expect([...result.current.unreadPulls]).toEqual([7]);
      rerender({ active: true, pull: 3 });
      expect(result.current.damageError).toBeNull();
      rerender({ active: true, pull: 7 });
      expect(asked(3)).toEqual([[[SKY], 7]]);
    });

    it('keeps other pulls on screen through a live update and checks each when it is shown', async () => {
      const { result, rerender } = await onPull(3);
      rerender({ active: true, pull: 7 });
      await settle(() => tlCalls[1]!.resolve(partial([SKY], [7])));
      rerender({ active: true, pull: 7, end: 2000 });
      expect(asked(2)).toEqual([[[SKY], 7]]);
      await settle(() => tlCalls[2]!.resolve(partial([SKY], [7], [3, 7, 9])));
      expect([...result.current.unreadPulls]).toEqual([9]);

      rerender({ active: true, pull: 3, end: 2000 });
      expect(result.current.hasSelectionData).toBe(true);
      expect(marksOf(result.current.damageTimeline, 3, 11)).toEqual([[SKY, 5000]]);
      expect(asked(3)).toEqual([[[SKY], 3]]);
      await settle(() => tlCalls[3]!.resolve(partial([SKY], [3], [3, 7, 9])));
      rerender({ active: true, pull: 9, end: 2000 });
      expect(result.current.hasSelectionData).toBe(false);
      expect(asked(4)).toEqual([[[SKY], 9]]);
    });

    it('rereads the pull on screen after Refresh and the others from what is stored', async () => {
      const { result, rerender } = await onPull(3);
      act(() => result.current.refreshDamage());
      expect(tlCalls[1]).toMatchObject({ ids: [SKY], forPull: 3, fresh: true });
      // Moving on before it lands still owes an uncached read.
      rerender({ active: true, pull: 7 });
      expect(tlCalls[2]).toMatchObject({ ids: [SKY], forPull: 7, fresh: true });
      await settle(() => mechCalls[1]!.resolve(listed()));
      await settle(() => tlCalls[2]!.resolve(partial([SKY], [7])));
      expect(result.current.damageRefreshing).toBe(false);
      rerender({ active: true, pull: 3 });
      expect(tlCalls[3]).toMatchObject({ ids: [SKY], forPull: 3, fresh: false });
    });

    it('stops after one more try when the answer leaves out the pull it was asked for', async () => {
      const { result } = setup({ active: true, pull: 7 });
      await settle(() => mechCalls[0]!.resolve(listed()));
      for (const i of [0, 1]) await settle(() => tlCalls[i]!.resolve(partial([SKY], [3])));
      expect(tlCalls).toHaveLength(2);
      expect(result.current.hasSelectionData).toBe(false);
      expect(result.current.damageError).toBeTruthy();
    });

    it('does not keep asking for a pull the report lacks', async () => {
      setup({ active: true, pull: 99 });
      await settle(() => mechCalls[0]!.resolve(listed()));
      await settle(() => tlCalls[0]!.resolve(partial([SKY], [])));
      expect(tlCalls).toHaveLength(1);
    });
  });
});
