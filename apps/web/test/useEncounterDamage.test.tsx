import { StrictMode, type ReactNode } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, renderHook } from '@testing-library/react';
import type { DamageMechanic, DamageTakenMark, EncounterDamageTimeline } from '@raid/core';
import { api, type DamageMechanicsResponse, type EncounterRef } from '../src/api.js';
import { useEncounterDamage } from '../src/hooks/useEncounterDamage.js';

vi.mock('../src/api.js', () => ({
  api: { damageMechanics: vi.fn(), damageTimeline: vi.fn(), spellTooltip: vi.fn(async () => null) },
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
const ACTORS = new Map([[11, 'Mashio'], [12, 'Vyre'], [13, 'Ari']]);

/** What the server answers for `abilities=ids`: every pull and roster row, marks only for those ids. */
function serve(ids: number[], pullIds = [3, 7]): EncounterDamageTimeline {
  return {
    encounterID: 3183,
    encounterName: "L'ura",
    mechanics: MECHANICS,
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
const listed = (mechanics = MECHANICS): DamageMechanicsResponse => ({ encounterID: 3183, encounterName: "L'ura", mechanics });

interface Call<T> {
  fresh: boolean;
  signal: AbortSignal;
  resolve: (v: T) => void;
  reject: (e: unknown) => void;
}
let mechCalls: Call<DamageMechanicsResponse>[] = [];
let tlCalls: (Call<EncounterDamageTimeline> & { ids: number[] })[] = [];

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
        tlCalls.push({ ids, fresh: !!opts.fresh, signal: opts.signal!, resolve, reject }),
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
  return renderHook(({ active, enc = ENC, end = 1000 }: Props) => useEncounterDamage('tHWrbwRdF68JxNLG', enc, active, end), {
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

    rerender({ active: true });
    expect(mechCalls).toHaveLength(1);
    expect(tlCalls).toHaveLength(0);
    expect(result.current.damageLoading).toBe(true);

    await settle(() => mechCalls[0]!.resolve(listed()));
    expect(result.current.mechanics).toEqual(MECHANICS);
    expect([...result.current.selectedDmg]).toEqual([SKY]);
    expect(tlCalls.map((c) => [c.ids, c.fresh])).toEqual([[[SKY], false]]);

    rerender({ active: true, enc: { ...ENC } });
    await settle(() => tlCalls[0]!.resolve(serve([SKY])));
    rerender({ active: false, enc: { ...ENC } });
    rerender({ active: true, enc: { ...ENC } });
    expect(mechCalls).toHaveLength(1);
    expect(tlCalls).toHaveLength(1);
    expect(result.current.damageLoading).toBe(false);
    expect(result.current.damageError).toBeNull();
    expect(marksOf(result.current.damageTimeline, 3, 11)).toEqual([[SKY, 5000]]);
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
    expect(tl?.pulls[0]!.players.map((p) => p.name)).toEqual(['Ari', 'Mashio', 'Vyre']);
    expect(marksOf(tl, 3, 13)).toEqual([[SPLINTER, 9000]]);
    expect(result.current.damageLoading).toBe(false);

    act(() => result.current.setSelectedDmg(new Set()));
    act(() => result.current.setSelectedDmg(new Set([SKY, GLAIVES, SPLINTER])));
    expect(tlCalls).toHaveLength(3);
    expect(result.current.damageTimeline).toBe(tl);
  });

  it('keeps loaded marks when one mechanic fails and retries only when asked', async () => {
    const { result, rerender } = await loaded();
    act(() => result.current.setSelectedDmg(toggle(GLAIVES)));
    await settle(() => tlCalls[1]!.reject(new Error('Could not reach the server.')));
    expect(result.current.damageError).toBe('Could not reach the server.');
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

    await settle(() => tlCalls[1]!.resolve(serve([GLAIVES])));
    await settle(() => tlCalls[1]!.reject(new Error('aborted')));
    expect(result.current.damageTimeline).toBe(shown);
    expect(result.current.damageError).toBeNull();

    // The new list omits a victim count; the known one is kept.
    const [sky, ...rest] = MECHANICS;
    const { victimCount: _, ...skyWithout } = sky!;
    await settle(() => mechCalls[1]!.resolve(listed([skyWithout as DamageMechanic, ...rest])));
    expect(result.current.mechanics[0]!.victimCount).toBe(22);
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

  it('loads the pull rows without marks when the encounter lists no mechanics', async () => {
    const { result } = setup({ active: true });
    await settle(() => mechCalls[0]!.resolve(listed([])));
    expect(result.current.selectedDmg.size).toBe(0);
    expect(tlCalls.map((c) => c.ids)).toEqual([[]]);
    expect(result.current.damageLoading).toBe(true);
    await settle(() => tlCalls[0]!.resolve(serve([])));
    expect(result.current.damageTimeline?.pulls[0]!.players.map((p) => p.name)).toEqual(['Mashio', 'Vyre']);
    expect(result.current.damageLoading).toBe(false);
    expect(tlCalls).toHaveLength(1);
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
});
