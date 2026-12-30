import { useCallback, useEffect, useLayoutEffect, useMemo, useSyncExternalStore } from 'react';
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
import { heldDamageSets } from '../reportMemory.js';
import { reuse } from '../reuse.js';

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
  /** The pull in view, or every pull when none is given, has a result for every selection, even during a refresh. */
  hasSelectionData: boolean;
  /** Pulls whose hits are unknown for a selected mechanic that other pulls do have. */
  unreadPulls: ReadonlySet<number>;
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
  /** The only pull on screen, or undefined when the view compares every pull. */
  pull: number | undefined;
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
  /**
   * For each displayed pull at its current duration, the ids that have a result (even no hits) and the
   * generation it came from. A mark is kept only while its id is in here.
   */
  loaded: ReadonlyMap<number, ReadonlyMap<number, number>>;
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

/** Every pull the view needs has a result for this id. `current` asks for this generation's. */
function covers(s: State, id: number, current: boolean): boolean {
  const pulls = s.timeline?.pulls;
  if (!pulls || (current && s.timelineGen !== s.gen)) return false;
  // The report has no such pull (yet), so there is nothing to read.
  if (s.pull != null && s.timelineGen === s.gen && !s.loaded.has(s.pull)) return true;
  return (s.pull != null ? [s.pull] : pulls.map((p) => p.pullId)).every((pull) => {
    const gen = s.loaded.get(pull)?.get(id);
    return gen != null && (!current || gen === s.gen);
  });
}

/**
 * Ids that were read for the same pulls go in one request. Their stored pages belong to that exact set,
 * so mixing in another id would read those pulls again.
 */
function byPullsRead(s: State, ids: number[]): number[][] {
  const groups = new Map<string, number[]>();
  for (const id of ids) {
    const read = [...s.loaded].filter(([, of]) => of.get(id) === s.gen).map(([pull]) => pull).join();
    const group = groups.get(read);
    if (group) group.push(id);
    else groups.set(read, [id]);
  }
  return [...groups.values()];
}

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

/** Drop marks (asked per pull) and victim counts outside `keep`. Returns `tl` itself when nothing goes. */
function pruneTimeline(tl: EncounterDamageTimeline | null, keep: (id: number, pull?: number) => boolean) {
  if (!tl) return tl;
  const marksGo = tl.pulls.some((p) => p.players.some((pl) => pl.marks.some((m) => !keep(m.abilityId, p.pullId))));
  const countsGo = tl.mechanics.some((m) => m.victimCount != null && !keep(m.abilityId));
  if (!marksGo && !countsGo) return tl;
  return {
    ...tl,
    mechanics: countsGo
      ? tl.mechanics.map((m) => (m.victimCount != null && !keep(m.abilityId) ? withCount(m, undefined) : m))
      : tl.mechanics,
    pulls: marksGo
      ? tl.pulls.map((pull) => ({
          ...pull,
          players: pull.players.map((p) =>
            p.marks.every((m) => keep(m.abilityId, pull.pullId)) ? p
              : { ...p, marks: p.marks.filter((m) => keep(m.abilityId, pull.pullId)) },
          ),
        }))
      : tl.pulls,
  };
}

const busy = (s: State) => s.mechanicsBusy || s.skeletonBusy || s.inflight.size > 0;
const errored = (s: State) => s.mechanicsError != null || s.skeletonError != null || s.failed.size > 0;
/** The first list can resolve before the timeline request for its defaults even starts. */
function settled(s: State): State {
  if (s.timelineGen !== s.gen || ![...s.selected].every((id) => covers(s, id, true))) return s;
  const fresh = s.fresh && (busy(s) || errored(s));
  return s.catchingUp.size || fresh !== s.fresh ? { ...s, fresh, catchingUp: NO_IDS } : s;
}

/** Drop stale marks and stop forcing fresh reads if the only failure just left the selection.
 * A visible error still keeps Retry uncached. */
function reconcileSelection(s: State): State {
  const loaded = new Map([...s.loaded].map(([pull, ids]) =>
    [pull, new Map([...ids].filter(([id, gen]) => s.selected.has(id) || gen === s.gen))] as const));
  const timeline = pruneTimeline(s.timeline, (id, pull) =>
    pull != null ? !!loaded.get(pull)?.has(id) : s.selected.has(id) || [...loaded.values()].some((ids) => ids.has(id)));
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
  { readyPullIds, ...next }: EncounterDamageTimeline,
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
  const loaded = new Map<number, ReadonlyMap<number, number>>();
  const timeline = {
    ...next,
    mechanics: same ? mergeMechanics(base?.mechanics, next.mechanics, ids) : next.mechanics,
    pulls: next.pulls.map((pull) => {
      const previous = basePulls.get(pull.pullId);
      const matches = previous?.durationMs === pull.durationMs;
      // The answer says nothing about a pull it did not read, so what is known about that one stays.
      const read = !readyPullIds || readyPullIds.includes(pull.pullId) ? ids : NO_IDS;
      loaded.set(pull.pullId, new Map([
        ...(matches ? s.loaded.get(pull.pullId) ?? [] : []), ...[...read].map((id) => [id, s.gen] as const),
      ]));
      if (!matches) return pull;
      const kept = new Map<number, PlayerPullDamage>();
      for (const p of previous!.players) {
        const marks = p.marks.filter((m) => !read.has(m.abilityId));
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
  const merged = { ...s, timeline: reuse(base, timeline), timelineGen: s.gen, timelineRequest: Math.max(request, s.timelineRequest), loaded };
  // A changed pull, or an answer that skipped the pull it was asked for, leaves ids to read again.
  return catchUp(merged, new Set([...s.selected].filter((id) =>
    (ids.has(id) || covers(s, id, true)) && !covers(merged, id, true))));
}

function initialState(): State {
  return {
    gen: 0,
    pull: undefined,
    fresh: false,
    mechanics: null,
    mechanicsGen: -1,
    mechanicsBusy: false,
    mechanicsError: null,
    timeline: null,
    timelineGen: -1,
    timelineRequest: 0,
    loaded: new Map(),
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
  /** Hit reads have their own, since they end when another pull comes into view. */
  let hits = new AbortController();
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
            mechanics: reuse(s.mechanics, res.mechanics),
            mechanicsGen: gen,
            mechanicsBusy: false,
            ...(!s.seeded && { selected: new Set(defaultDamageIds(res.mechanics)), seeded: true }),
          }),
        ),
      (e) => land(gen, (s) => ({ ...s, mechanicsBusy: false, mechanicsError: analysisDiagnostic(e) })),
    );
  }

  function requestTimeline(ids: number[]) {
    const { gen, fresh, pull } = state;
    const request = ++timelineRequest;
    const skeleton = ids.length === 0;
    const { signal } = skeleton ? controller : hits;
    // Every timeline includes the rows. Once they land, an older rows-only response is obsolete.
    const landTimeline = (fn: (s: State) => State) => {
      if (signal.aborted || (skeleton && state.timelineGen === gen)) return;
      land(gen, fn);
    };
    set({ ...state, inflight: union(state.inflight, ids), skeletonBusy: state.skeletonBusy || skeleton });
    api.damageTimeline(code, encounter, ids, { fresh, signal, forPull: skeleton ? undefined : pull }).then(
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
    /** Show one pull, or all of them. Reads for the previous view stop; the server keeps what they fetched. */
    show(pull: number | undefined) {
      if (pull === state.pull) return;
      hits.abort();
      hits = new AbortController();
      // Another pull is a new attempt, so an error from the last one goes with it.
      set(settled({ ...state, pull, inflight: NO_IDS, failed: new Map(), catchingUp: NO_IDS }));
    },
    /** Start whatever the active view lacks. Idempotent: a failure waits for retry, never re-requests. */
    sync(active: boolean) {
      if (!active || dead) return;
      if (state.mechanicsGen !== state.gen && !state.mechanicsBusy && !state.mechanicsError) requestMechanics();
      // The timeline waits for a settled selection, so the defaults are never fetched just to be replaced.
      if (!state.seeded) return;
      const s = state;
      const missing = [...s.selected]
        .filter((id) => !covers(s, id, true) && !s.inflight.has(id) && !s.failed.has(id))
        .sort((a, b) => a - b);
      if (missing.length) {
        const groups = byPullsRead(s, missing);
        const sets = s.fresh ? groups
          : groups.flatMap((ids) => heldDamageSets(code, encounter.encounterID, encounter.difficulty, ids));
        sets.forEach(requestTimeline);
      } else if (s.timelineGen !== s.gen && !s.inflight.size && !s.skeletonBusy && !s.skeletonError && !s.failed.size)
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
      hits.abort();
      controller = new AbortController();
      hits = new AbortController();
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
        hits.abort();
      });
    },
  };
}

/**
 * The Damage taken section's data: the mechanic list, the selection and a session cache of marks per
 * pull and id. Loads only while `active`; a changed `snapshot` reloads with plain reads. With `pull`,
 * only the hits that pull needs are read.
 */
export function useEncounterDamage(
  code: string,
  encounter: EncounterRef,
  active: boolean,
  snapshot: string | number,
  pull?: number,
): EncounterDamage {
  const { encounterID, difficulty } = encounter;
  // Keyed on values, so an equivalent `encounter` object reuses the cache.
  const store = useMemo(() => createStore(code, { encounterID, difficulty }, snapshot), [code, encounterID, difficulty]);
  const shown = useSyncExternalStore(store.subscribe, store.get);
  // The store learns the new pull right after this render, which must not pass off the old one's state.
  const s = useMemo(() => shown.pull === pull ? shown : { ...shown, pull }, [shown, pull]);

  useEffect(() => {
    store.attach();
    return () => store.detach();
  }, [store]);

  useEffect(() => {
    if (store.snapshot === snapshot) return;
    store.snapshot = snapshot;
    store.invalidate(false);
  }, [store, snapshot]);

  useLayoutEffect(() => store.show(pull), [store, pull]);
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

  const unreadPulls = useMemo(() => {
    const read = [...s.selected].filter((id) => [...s.loaded.values()].some((ids) => ids.has(id)));
    return new Set([...s.loaded].filter(([, ids]) => read.some((id) => !ids.has(id))).map(([id]) => id));
  }, [s.selected, s.loaded]);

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
    hasSelectionData: s.seeded && s.timeline != null && [...s.selected].every((id) => covers(s, id, false)),
    unreadPulls,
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
