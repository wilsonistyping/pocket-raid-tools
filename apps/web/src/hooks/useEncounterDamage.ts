import { useCallback, useEffect, useMemo, useSyncExternalStore } from 'react';
import type { Dispatch, SetStateAction } from 'react';
import type {
  DamageMechanic,
  DamageTakenMark,
  EncounterDamageTimeline,
  PlayerPullDamage,
} from '@raid/core';
import { api, type EncounterRef } from '../api.js';
import { defaultDamageIds } from '../components/DamageMechanicBar.js';

export interface EncounterDamage {
  /** The picker list: Tier 1, or the timeline payload's copy while Tier 1 is missing. */
  mechanics: DamageMechanic[];
  selectedDmg: Set<number>;
  setSelectedDmg: Dispatch<SetStateAction<Set<number>>>;
  /** Marks for every id loaded this session; the caller filters to `selectedDmg`. */
  damageTimeline: EncounterDamageTimeline | null;
  damageLoading: boolean;
  damageError: string | null;
  retryDamage: () => void;
  refreshDamage: () => void;
  /** Selected ids the loaded mechanic list lacks (e.g. a death's killing ability). Their marks still
   *  load when the report has them; empty until the list loads. */
  unlistedDmg: number[];
}

/**
 * One generation is one view of the report: a moved report end or a Refresh starts the next, and a
 * response from an older generation is dropped. The shown list and timeline carry over until the new
 * generation replaces them, so a live poll never blanks the view.
 */
interface State {
  gen: number;
  /** This generation's reads bypass the server cache. */
  fresh: boolean;
  mechanics: DamageMechanic[] | null;
  mechanicsGen: number;
  mechanicsBusy: boolean;
  mechanicsError: string | null;
  timeline: EncounterDamageTimeline | null;
  timelineGen: number;
  /** Ids with marks in `timeline` from this generation. */
  loaded: ReadonlySet<number>;
  inflight: ReadonlySet<number>;
  /** An id-less timeline request (pulls and rows, no marks) is in flight. */
  skeletonBusy: boolean;
  skeletonError: string | null;
  failed: ReadonlyMap<number, string>;
  selected: Set<number>;
  /** Selection is settled (the caller set it, or the defaults were applied); defaults never replace it. */
  seeded: boolean;
}

const NO_MECHANICS: DamageMechanic[] = [];
const errMsg = (e: unknown) => (e instanceof Error ? e.message : String(e));
const union = (a: ReadonlySet<number>, ids: number[]) => new Set([...a, ...ids]);
const minus = (a: ReadonlySet<number>, ids: number[]) => new Set([...a].filter((id) => !ids.includes(id)));
const byMark = (a: DamageTakenMark, b: DamageTakenMark) => a.offsetMs - b.offsetMs || a.abilityId - b.abilityId;

/** Next list's order and membership; a victim count the next list omits carries over. */
function mergeMechanics(prev: DamageMechanic[] | null | undefined, next: DamageMechanic[]): DamageMechanic[] {
  const old = new Map(prev?.map((m) => [m.abilityId, m]));
  return next.map((m) => {
    const victimCount = m.victimCount ?? old.get(m.abilityId)?.victimCount;
    return victimCount === m.victimCount ? m : { ...m, victimCount };
  });
}

/**
 * Lay a response carrying marks for `ids` over the shown timeline. The response's pulls and rows win;
 * marks for other ids carry over by pull and actor, so the result does not depend on fetch order.
 */
function mergeTimeline(
  base: EncounterDamageTimeline | null,
  next: EncounterDamageTimeline,
  ids: ReadonlySet<number>,
): EncounterDamageTimeline {
  const basePulls = new Map(base?.pulls.map((p) => [p.pullId, p]));
  return {
    ...next,
    mechanics: mergeMechanics(base?.mechanics, next.mechanics),
    pulls: next.pulls.map((pull) => {
      const kept = new Map<number, PlayerPullDamage>();
      for (const p of basePulls.get(pull.pullId)?.players ?? []) {
        const marks = p.marks.filter((m) => !ids.has(m.abilityId));
        if (marks.length) kept.set(p.actorId, { ...p, marks });
      }
      const players = pull.players.map((p) => {
        const carried = kept.get(p.actorId)?.marks ?? [];
        kept.delete(p.actorId);
        return { ...p, marks: [...carried, ...p.marks].sort(byMark) };
      });
      // A row that exists only through carried marks (not in this response's roster) stays.
      if (kept.size) {
        players.push(...kept.values());
        players.sort((a, b) => a.name.localeCompare(b.name));
      }
      return { ...pull, players };
    }),
  };
}

function initialState(): State {
  return {
    gen: 0,
    fresh: false,
    mechanics: null,
    mechanicsGen: -1,
    mechanicsBusy: false,
    mechanicsError: null,
    timeline: null,
    timelineGen: -1,
    loaded: new Set(),
    inflight: new Set(),
    skeletonBusy: false,
    skeletonError: null,
    failed: new Map(),
    selected: new Set(),
    seeded: false,
  };
}

const busy = (s: State) => s.mechanicsBusy || s.skeletonBusy || s.inflight.size > 0;

/** All damage-taken state for one report encounter at one difficulty. */
function createStore(code: string, encounter: EncounterRef, reportEnd: number) {
  let state = initialState();
  let controller = new AbortController();
  let attached = false;
  let dead = false;
  const listeners = new Set<() => void>();

  const set = (next: State) => {
    if (dead || next === state) return;
    state = next;
    for (const l of listeners) l();
  };
  /** Apply a response only while its generation is current. */
  const land = (gen: number, fn: (s: State) => State) => {
    if (state.gen === gen) set(fn(state));
  };

  function requestMechanics() {
    const { gen, fresh } = state;
    set({ ...state, mechanicsBusy: true });
    api.damageMechanics(code, encounter, { fresh, signal: controller.signal }).then(
      (res) =>
        land(gen, (s) => ({
          ...s,
          mechanics: mergeMechanics(s.mechanics, res.mechanics),
          mechanicsGen: gen,
          mechanicsBusy: false,
          ...(!s.seeded && { selected: new Set(defaultDamageIds(res.mechanics)), seeded: true }),
        })),
      (e) => land(gen, (s) => ({ ...s, mechanicsBusy: false, mechanicsError: errMsg(e) })),
    );
  }

  function requestTimeline(ids: number[]) {
    const { gen, fresh } = state;
    const skeleton = ids.length === 0;
    set({ ...state, inflight: union(state.inflight, ids), skeletonBusy: state.skeletonBusy || skeleton });
    api.damageTimeline(code, encounter, ids, { fresh, signal: controller.signal }).then(
      (tl) =>
        land(gen, (s) => ({
          ...s,
          timeline: mergeTimeline(s.timeline, tl, new Set(ids)),
          timelineGen: gen,
          loaded: union(s.loaded, ids),
          inflight: minus(s.inflight, ids),
          skeletonBusy: skeleton ? false : s.skeletonBusy,
        })),
      (e) =>
        land(gen, (s) => ({
          ...s,
          inflight: minus(s.inflight, ids),
          // An id deselected while in flight just stays unloaded: no error to show, nothing to retry.
          failed: new Map([...s.failed, ...ids.filter((id) => s.selected.has(id)).map((id) => [id, errMsg(e)] as const)]),
          ...(skeleton && { skeletonBusy: false, skeletonError: errMsg(e) }),
        })),
    );
  }

  return {
    get: () => state,
    subscribe(l: () => void) {
      listeners.add(l);
      return () => listeners.delete(l);
    },
    /** Start whatever the active view lacks. Idempotent: a failure waits for retry, never re-requests. */
    sync(active: boolean) {
      if (!active || dead) return;
      if (state.mechanicsGen !== state.gen && !state.mechanicsBusy && !state.mechanicsError) requestMechanics();
      // The timeline waits for a settled selection, so the defaults are never fetched just to be replaced.
      if (!state.seeded) return;
      const s = state;
      const missing = [...s.selected]
        .filter((id) => !s.loaded.has(id) && !s.inflight.has(id) && !s.failed.has(id))
        .sort((a, b) => a - b);
      if (missing.length) requestTimeline(missing);
      else if (s.timelineGen !== s.gen && !s.inflight.size && !s.skeletonBusy && !s.skeletonError && !s.failed.size)
        requestTimeline([]);
    },
    select(action: SetStateAction<Set<number>>) {
      const selected = typeof action === 'function' ? action(state.selected) : action;
      // Dropping a failed id clears its error; selecting it again is a fresh attempt.
      const failed = new Map([...state.failed].filter(([id]) => selected.has(id)));
      set({ ...state, selected, seeded: true, failed });
    },
    retry() {
      set({ ...state, mechanicsError: null, skeletonError: null, failed: new Map() });
    },
    invalidate(fresh: boolean) {
      controller.abort();
      controller = new AbortController();
      set({
        ...state,
        gen: state.gen + 1,
        // A superseded Refresh still owes the caller uncached data.
        fresh: fresh || (state.fresh && busy(state)),
        mechanicsBusy: false,
        mechanicsError: null,
        loaded: new Set(),
        inflight: new Set(),
        skeletonBusy: false,
        skeletonError: null,
        failed: new Map(),
      });
    },
    reportEnd,
    attach() {
      attached = true;
    },
    /** Deferred so React StrictMode's simulated unmount does not cancel the requests it re-adopts. */
    detach() {
      attached = false;
      queueMicrotask(() => {
        if (attached) return;
        dead = true;
        controller.abort();
      });
    },
  };
}

/**
 * The Damage taken section's data: the mechanic list, the selection and a per-id session cache of
 * marks. Loads only while `active`; a moved `reportEnd` reloads with plain reads.
 */
export function useEncounterDamage(
  code: string,
  encounter: EncounterRef,
  active: boolean,
  reportEnd: number,
): EncounterDamage {
  const { encounterID, difficulty } = encounter;
  // Keyed on values, so an equivalent `encounter` object reuses the cache.
  const store = useMemo(() => createStore(code, { encounterID, difficulty }, reportEnd), [code, encounterID, difficulty]);
  const s = useSyncExternalStore(store.subscribe, store.get);

  useEffect(() => {
    store.attach();
    return () => store.detach();
  }, [store]);

  useEffect(() => {
    if (store.reportEnd === reportEnd) return;
    store.reportEnd = reportEnd;
    store.invalidate(false);
  }, [store, reportEnd]);

  useEffect(() => store.sync(active), [store, active, s]);

  const setSelectedDmg = useCallback<Dispatch<SetStateAction<Set<number>>>>((a) => store.select(a), [store]);
  const retryDamage = useCallback(() => store.retry(), [store]);
  // Only the section on screen reloads uncached; otherwise the next visit reads plainly.
  const refreshDamage = useCallback(() => store.invalidate(active), [store, active]);

  const mechanics = s.mechanics ?? s.timeline?.mechanics;
  const unlistedDmg = useMemo(() => {
    if (!mechanics) return [];
    const listed = new Set(mechanics.map((m) => m.abilityId));
    return [...s.selected].filter((id) => !listed.has(id)).sort((a, b) => a - b);
  }, [mechanics, s.selected]);

  const failedSelected = [...s.selected].sort((a, b) => a - b).find((id) => s.failed.has(id));
  return {
    mechanics: mechanics ?? NO_MECHANICS,
    selectedDmg: s.selected,
    setSelectedDmg,
    damageTimeline: s.timeline,
    damageLoading: s.mechanicsBusy || s.skeletonBusy || [...s.selected].some((id) => s.inflight.has(id)),
    damageError:
      s.mechanicsError ?? s.skeletonError ?? (failedSelected != null ? s.failed.get(failedSelected)! : null),
    retryDamage,
    refreshDamage,
    unlistedDmg,
  };
}
