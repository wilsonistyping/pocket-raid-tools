import { useCallback, useEffect, useMemo, useSyncExternalStore } from 'react';
import type { Dispatch, SetStateAction } from 'react';
import type {
  DamageMechanic,
  DamageTakenMark,
  EncounterDamageTimeline,
  PlayerPullDamage,
} from '@raid/core';
import { api, type EncounterRef } from '../api.js';
import { analysisDiagnostic, lostConnection } from '../analysisError.js';
import { defaultDamageIds } from '../components/DamageMechanicBar.js';

export interface EncounterDamage {
  /** The picker list: Tier 1, or the timeline payload's copy while Tier 1 is missing. */
  mechanics: DamageMechanic[];
  selectedDmg: Set<number>;
  /** Defaults or an explicit selection (including none) are ready to share. */
  selectionReady: boolean;
  setSelectedDmg: Dispatch<SetStateAction<Set<number>>>;
  /** An omitted abilities segment restores defaults, waiting for the list if necessary. */
  resetDamageDefaults: () => void;
  /** Marks for every id loaded this session; the caller filters to `selectedDmg`. */
  damageTimeline: EncounterDamageTimeline | null;
  /** Only a timeline from this report generation can confirm a pending link. */
  timelineCurrent: boolean;
  /** The displayed pulls have a result for every selection, even during a refresh. */
  hasSelectionData: boolean;
  damageLoading: boolean;
  damageRefreshing: boolean;
  damageError: string | null;
  /** A plain read was lost with the connection. A failed Refresh waits for its Retry button. */
  damageLost: boolean;
  retryDamage: () => void;
  refreshDamage: () => void;
  /** Selected ids missing from the mechanic list. The server omits their marks. Empty until the list loads. */
  unlistedDmg: number[];
}

/**
 * One generation is one view of the report: a moved report end or a Refresh starts the next, and a
 * response from an older generation is dropped. The shown list and the selected marks carry over until
 * the new generation replaces them, so a live poll never blanks the view. Marks (and headcounts) of an
 * id that is neither selected nor loaded this generation are dropped, so picking it again never shows
 * an older report.
 */
interface State {
  gen: number;
  /**
   * A Refresh bypasses the server cache until the list and timeline have both loaded successfully.
   */
  fresh: boolean;
  mechanics: DamageMechanic[] | null;
  mechanicsGen: number;
  mechanicsBusy: boolean;
  mechanicsError: string | null;
  timeline: EncounterDamageTimeline | null;
  timelineGen: number;
  timelineRequest: number;
  /** Ids covering every displayed pull at its current duration, including results with no hits. */
  loaded: ReadonlySet<number>;
  /** One automatic catch-up per id until the selection is complete again. */
  catchingUp: ReadonlySet<number>;
  inflight: ReadonlySet<number>;
  /** Waiting for an id-less timeline request to supply the pulls and rows. */
  skeletonBusy: boolean;
  skeletonError: string | null;
  failed: ReadonlyMap<number, string>;
  selected: Set<number>;
  /** Selection is settled (the caller set it, or the defaults were applied); defaults never replace it. */
  seeded: boolean;
}

const NO_MECHANICS: DamageMechanic[] = [];
const NO_IDS: ReadonlySet<number> = new Set();
const currentLoaded = (s: State) => s.timelineGen === s.gen ? s.loaded : NO_IDS;
const union = (a: ReadonlySet<number>, ids: number[]) => new Set([...a, ...ids]);
const minus = (a: ReadonlySet<number>, ids: number[]) => new Set([...a].filter((id) => !ids.includes(id)));
const byMark = (a: DamageTakenMark, b: DamageTakenMark) => a.offsetMs - b.offsetMs || a.abilityId - b.abilityId;

/**
 * The next list's order and membership. Victim counts are `next`'s own for the ids it loaded (none
 * means nobody was hit) and `prev`'s for the rest.
 */
function mergeMechanics(
  prev: DamageMechanic[] | null | undefined,
  next: DamageMechanic[],
  loaded: ReadonlySet<number>,
): DamageMechanic[] {
  const old = new Map(prev?.map((m) => [m.abilityId, m.victimCount]));
  return next.map((m) => {
    const victimCount = loaded.has(m.abilityId) ? m.victimCount : old.get(m.abilityId);
    return victimCount === m.victimCount ? m : withCount(m, victimCount);
  });
}

function withCount(m: DamageMechanic, victimCount: number | undefined): DamageMechanic {
  const { victimCount: _, ...rest } = m;
  return victimCount == null ? rest : { ...rest, victimCount };
}

/** Drop marks and victim counts for ids outside `keep`. Returns `tl` itself when nothing goes. */
function pruneTimeline(tl: EncounterDamageTimeline | null, keep: (id: number) => boolean) {
  if (!tl) return tl;
  const stale = (id: number) => !keep(id);
  const marksGo = tl.pulls.some((p) => p.players.some((pl) => pl.marks.some((m) => stale(m.abilityId))));
  const countsGo = tl.mechanics.some((m) => m.victimCount != null && stale(m.abilityId));
  if (!marksGo && !countsGo) return tl;
  return {
    ...tl,
    mechanics: countsGo
      ? tl.mechanics.map((m) => (m.victimCount != null && stale(m.abilityId) ? withCount(m, undefined) : m))
      : tl.mechanics,
    pulls: marksGo
      ? tl.pulls.map((pull) => ({
          ...pull,
          players: pull.players.map((p) =>
            p.marks.some((m) => stale(m.abilityId)) ? { ...p, marks: p.marks.filter((m) => keep(m.abilityId)) } : p,
          ),
        }))
      : tl.pulls,
  };
}

const busy = (s: State) => s.mechanicsBusy || s.skeletonBusy || s.inflight.size > 0;
const errored = (s: State) => s.mechanicsError != null || s.skeletonError != null || s.failed.size > 0;
/** The first list can resolve before the timeline request for its defaults even starts. */
function settled(s: State): State {
  if (s.timelineGen !== s.gen || ![...s.selected].every((id) => s.loaded.has(id))) return s;
  const fresh = s.fresh && (busy(s) || errored(s));
  return s.catchingUp.size || fresh !== s.fresh ? { ...s, fresh, catchingUp: NO_IDS } : s;
}

/** Drop stale marks and stop forcing fresh reads if the only failure just left the selection.
 * A visible error still keeps Retry uncached. */
function reconcileSelection(s: State): State {
  const loaded = s.timelineGen === s.gen ? s.loaded : new Set([...s.loaded].filter((id) => s.selected.has(id)));
  const timeline = pruneTimeline(s.timeline, (id) => s.selected.has(id) || loaded.has(id));
  return settled({ ...s, loaded, timeline });
}

/** Bound retries even if two reads keep returning different snapshots of a live pull. */
function catchUp(s: State, missing: ReadonlySet<number>): State {
  const catchingUp = new Set(s.catchingUp);
  const failed = new Map(s.failed);
  for (const id of missing) {
    if (!s.selected.has(id)) continue;
    if (catchingUp.has(id)) failed.set(id, 'Damage timeline changed during loading');
    else catchingUp.add(id);
  }
  return { ...s, catchingUp, failed };
}

/** A timeline response covers whole pulls. Only matching pulls can share cached marks. */
function mergeTimeline(
  s: State,
  next: EncounterDamageTimeline,
  ids: ReadonlySet<number>,
  request: number,
): State {
  const base = s.timeline;
  const basePulls = new Map(base?.pulls.map((p) => [p.pullId, p]));
  const same = basePulls.size === next.pulls.length &&
    next.pulls.every((p) => basePulls.get(p.pullId)?.durationMs === p.durationMs);
  if (!same && s.timelineGen === s.gen) {
    // Prefer longer reports regardless of arrival order. Break ties on replaced ids by request order.
    const shorter = next.pulls.length < basePulls.size ||
      next.pulls.some((p) => p.durationMs < (basePulls.get(p.pullId)?.durationMs ?? 0));
    const replaced = next.pulls.length === basePulls.size && next.pulls.some((p) => !basePulls.has(p.pullId));
    if (shorter || (replaced && request < s.timelineRequest)) return catchUp(s, ids);
  }
  const timeline = {
    ...next,
    mechanics: same ? mergeMechanics(base?.mechanics, next.mechanics, ids) : next.mechanics,
    pulls: next.pulls.map((pull) => {
      const previous = basePulls.get(pull.pullId);
      if (previous?.durationMs !== pull.durationMs) return pull;
      const kept = new Map<number, PlayerPullDamage>();
      for (const p of previous.players) {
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
  const loaded = currentLoaded(s);
  return {
    ...(same ? s : catchUp(s, loaded)),
    timeline,
    timelineGen: s.gen,
    timelineRequest: Math.max(request, s.timelineRequest),
    loaded: same ? union(loaded, [...ids]) : ids,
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
    timelineRequest: 0,
    loaded: new Set(),
    catchingUp: NO_IDS,
    inflight: new Set(),
    skeletonBusy: false,
    skeletonError: null,
    failed: new Map(),
    selected: new Set(),
    seeded: false,
  };
}

/** All damage-taken state for one report encounter at one difficulty. */
function createStore(code: string, encounter: EncounterRef, snapshot: string | number) {
  let state = initialState();
  let timelineRequest = 0;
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
        land(gen, (s) =>
          settled({
            ...s,
            mechanics: res.mechanics,
            mechanicsGen: gen,
            mechanicsBusy: false,
            ...(!s.seeded && { selected: new Set(defaultDamageIds(res.mechanics)), seeded: true }),
          }),
        ),
      (e) => land(gen, (s) => ({ ...s, mechanicsBusy: false, mechanicsError: analysisDiagnostic(e) })),
    );
  }

  function requestTimeline(ids: number[]) {
    const { gen, fresh } = state;
    const request = ++timelineRequest;
    const skeleton = ids.length === 0;
    // Every timeline includes the rows. Once they land, an older rows-only response is obsolete.
    const landTimeline = (fn: (s: State) => State) => {
      if (skeleton && state.timelineGen === gen) return;
      land(gen, fn);
    };
    set({ ...state, inflight: union(state.inflight, ids), skeletonBusy: state.skeletonBusy || skeleton });
    api.damageTimeline(code, encounter, ids, { fresh, signal: controller.signal }).then(
      (tl) =>
        landTimeline((s) =>
          settled(mergeTimeline({
            ...s,
            inflight: minus(s.inflight, ids),
            skeletonBusy: false,
            skeletonError: null,
          }, tl, new Set(ids), request)),
        ),
      (e) => {
        const message = analysisDiagnostic(e);
        landTimeline((s) =>
          reconcileSelection({
            ...s,
            inflight: minus(s.inflight, ids),
            // An id deselected while in flight just stays unloaded: no error to show, nothing to retry.
            failed: new Map([...s.failed, ...ids.filter((id) => s.selected.has(id)).map((id) => [id, message] as const)]),
            ...(skeleton && { skeletonBusy: false, skeletonError: s.selected.size ? null : message }),
          }),
        );
      },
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
      const loaded = currentLoaded(s);
      const missing = [...s.selected]
        .filter((id) => !loaded.has(id) && !s.inflight.has(id) && !s.failed.has(id))
        .sort((a, b) => a - b);
      if (missing.length) requestTimeline(missing);
      else if (s.timelineGen !== s.gen && !s.inflight.size && !s.skeletonBusy && !s.skeletonError && !s.failed.size)
        requestTimeline([]);
    },
    select(action?: SetStateAction<Set<number>>) {
      const mechanics = state.mechanics ?? state.timeline?.mechanics;
      const seeded = action != null || mechanics != null;
      const selected = typeof action === 'function' ? action(state.selected)
        : action ?? new Set(defaultDamageIds(mechanics ?? NO_MECHANICS));
      // Dropping a failed id clears its error; selecting it again is a fresh attempt.
      const failed = new Map([...state.failed].filter(([id]) => selected.has(id)));
      const catchingUp = new Set([...state.catchingUp].filter((id) => selected.has(id)));
      set(reconcileSelection({
        ...state, selected, seeded, failed, catchingUp, skeletonError: !seeded || selected.size ? null : state.skeletonError,
      }));
    },
    retry() {
      set({ ...state, mechanicsError: null, skeletonError: null, failed: new Map(), catchingUp: NO_IDS });
    },
    invalidate(fresh: boolean) {
      controller.abort();
      controller = new AbortController();
      set(reconcileSelection({
        ...state,
        gen: state.gen + 1,
        // An unpaid Refresh (pending, failed or superseded) still owes the caller uncached data.
        fresh: fresh || state.fresh,
        mechanicsBusy: false,
        mechanicsError: null,
        inflight: new Set(),
        catchingUp: NO_IDS,
        skeletonBusy: false,
        skeletonError: null,
        failed: new Map(),
      }));
    },
    snapshot,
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
 * marks. Loads only while `active`; a changed `snapshot` reloads with plain reads.
 */
export function useEncounterDamage(
  code: string,
  encounter: EncounterRef,
  active: boolean,
  snapshot: string | number,
): EncounterDamage {
  const { encounterID, difficulty } = encounter;
  // Keyed on values, so an equivalent `encounter` object reuses the cache.
  const store = useMemo(() => createStore(code, { encounterID, difficulty }, snapshot), [code, encounterID, difficulty]);
  const s = useSyncExternalStore(store.subscribe, store.get);

  useEffect(() => {
    store.attach();
    return () => store.detach();
  }, [store]);

  useEffect(() => {
    if (store.snapshot === snapshot) return;
    store.snapshot = snapshot;
    store.invalidate(false);
  }, [store, snapshot]);

  useEffect(() => store.sync(active), [store, active, s]);

  const setSelectedDmg = useCallback<Dispatch<SetStateAction<Set<number>>>>((a) => store.select(a), [store]);
  const resetDamageDefaults = useCallback(() => store.select(), [store]);
  const retryDamage = useCallback(() => store.retry(), [store]);
  // Only the section on screen reloads uncached; otherwise the next visit reads plainly.
  const refreshDamage = useCallback(() => store.invalidate(active), [store, active]);

  // Tier 1 carries no headcounts (WCL's ability table caps its targets); they come from loaded marks.
  const mechanics = useMemo(() => {
    if (!s.mechanics) return s.timeline?.mechanics;
    return s.timeline ? mergeMechanics(s.timeline.mechanics, s.mechanics, new Set()) : s.mechanics;
  }, [s.mechanics, s.timeline]);
  const unlistedDmg = useMemo(() => {
    if (!mechanics) return [];
    const listed = new Set(mechanics.map((m) => m.abilityId));
    return [...s.selected].filter((id) => !listed.has(id)).sort((a, b) => a - b);
  }, [mechanics, s.selected]);

  const failedSelected = [...s.selected].sort((a, b) => a - b).find((id) => s.failed.has(id));
  const damageLoading = s.mechanicsBusy || s.skeletonBusy || [...s.selected].some((id) => s.inflight.has(id));
  const damageError =
    s.mechanicsError ?? s.skeletonError ?? (failedSelected != null ? s.failed.get(failedSelected)! : null);
  return {
    mechanics: mechanics ?? NO_MECHANICS,
    selectedDmg: s.selected,
    selectionReady: s.seeded,
    setSelectedDmg,
    resetDamageDefaults,
    damageTimeline: s.timeline,
    timelineCurrent: store.snapshot === snapshot && s.timelineGen === s.gen,
    hasSelectionData: s.seeded && s.timeline != null && [...s.selected].every((id) => s.loaded.has(id)),
    damageLoading,
    // Even a deselected mechanic's pending request can supply the refreshed pull rows.
    damageRefreshing: s.fresh && busy(s),
    damageError,
    damageLost: !s.fresh && lostConnection(damageError),
    retryDamage,
    refreshDamage,
    unlistedDmg,
  };
}
