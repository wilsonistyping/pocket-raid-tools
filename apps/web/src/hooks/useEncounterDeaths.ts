import { useCallback, useEffect, useMemo, useSyncExternalStore } from 'react';
import type { DeathReport, EncounterDeaths } from '@raid/core';
import { api, type EncounterRef } from '../api.js';
import { analysisDiagnostic, isMissingDeath } from '../analysisError.js';

export interface EncounterDeathsState {
  /** The list tier, carried over a reload until the next list lands. */
  deaths: EncounterDeaths | null;
  deathsLoading: boolean;
  deathsRefreshing: boolean;
  deathsError: string | null;
  retryDeaths: () => void;
  refreshDeaths: () => void;
  selectedDeathKey: string | null;
  /** The detail tier or its list row, unless the detail lookup ruled out this key. */
  deathDetail: DeathReport | null;
  detailLoading: boolean;
  detailError: string | null;
  openDeath: (d: DeathReport) => void;
  /** Open by exact key (a timeline skull or a URL); never falls back to another death. */
  openDeathKey: (key: string) => void;
  closeDeath: () => void;
  retryDetail: () => void;
}

/**
 * One generation is one view of the report: a moved report end or a Refresh starts the next, and a
 * response from an older generation is dropped. Loaded data carries over until it is replaced.
 */
interface State {
  gen: number;
  /** Newly opened deaths join a refresh while its requests are in flight. */
  fresh: boolean;
  list: EncounterDeaths | null;
  listGen: number;
  listBusy: boolean;
  /** Only an explicit retry of a failed fresh list needs to bypass the cache again. */
  listError: { message: string; fresh: boolean } | null;
  /** Confirmed absences are cacheable lookup results, unlike transient failures. */
  details: ReadonlyMap<string, { report: DeathReport; gen: number } | { report: null; gen: number; error: string }>;
  inflight: ReadonlySet<string>;
  failed: ReadonlyMap<string, string>;
  selected: string | null;
  /** The row the caller opened, shown until the list or the detail carries the key. */
  opened: DeathReport | null;
}

const without = <K, V>(m: ReadonlyMap<K, V>, k: K) => new Map([...m].filter(([key]) => key !== k));
/** Recheck when a response lands or a failed detail leaves the screen. */
function settled(s: State): State {
  if (!s.fresh || (s.listGen !== s.gen && !s.listError) || s.inflight.size > 0) return s;
  if (s.selected != null && s.failed.has(s.selected)) return s;
  return { ...s, fresh: false };
}

function createStore(code: string, encounter: EncounterRef, reportEnd: number) {
  let state: State = {
    gen: 0,
    fresh: false,
    list: null,
    listGen: -1,
    listBusy: false,
    listError: null,
    details: new Map(),
    inflight: new Set(),
    failed: new Map(),
    selected: null,
    opened: null,
  };
  let controller = new AbortController();
  let active = false;
  let attached = false;
  let dead = false;
  const listeners = new Set<() => void>();

  const set = (next: State) => {
    if (dead || next === state) return;
    state = next;
    for (const l of listeners) l();
  };
  const land = (gen: number, fn: (s: State) => State) => {
    if (state.gen === gen) set(fn(state));
  };

  function requestList() {
    const { gen, fresh } = state;
    set({ ...state, listBusy: true });
    api.encounterDeaths(code, encounter, { fresh, signal: controller.signal }).then(
      (list) => land(gen, (s) => settled({ ...s, list, listGen: gen, listBusy: false })),
      (e) => land(gen, (s) => settled({ ...s, listBusy: false, listError: { message: analysisDiagnostic(e), fresh } })),
    );
  }

  function requestDetail(key: string) {
    const { gen, fresh } = state;
    set({ ...state, inflight: new Set([...state.inflight, key]) });
    const done = (s: State) => new Set([...s.inflight].filter((k) => k !== key));
    api.deathDetail(code, encounter, key, { fresh, signal: controller.signal }).then(
      (report) =>
        land(gen, (s) => settled({ ...s, details: new Map(s.details).set(key, { report, gen }), inflight: done(s) })),
      (e) => land(gen, (s) => {
        const error = analysisDiagnostic(e);
        if (isMissingDeath(error)) {
          const details = new Map(s.details).set(key, { report: null, gen, error });
          return settled({ ...s, details, inflight: done(s) });
        }
        return settled({ ...s, inflight: done(s), failed: new Map(s.failed).set(key, error) });
      }),
    );
  }

  /** Start whatever is needed and missing. Idempotent: a failure waits for a retry. */
  function sync() {
    if (dead) return;
    const s = state;
    // An open death needs the list too, for its pull's other deaths.
    if ((active || s.selected) && s.listGen !== s.gen && !s.listBusy && !s.listError) requestList();
    const key = state.selected;
    if (key && state.details.get(key)?.gen !== state.gen && !state.inflight.has(key) && !state.failed.has(key))
      requestDetail(key);
  }

  return {
    get: () => state,
    subscribe(l: () => void) {
      listeners.add(l);
      return () => listeners.delete(l);
    },
    setActive(next: boolean) {
      active = next;
      sync();
    },
    /** Reopening a failed death is a new attempt. */
    open(key: string, row: DeathReport | null) {
      const opened = row ?? (state.opened?.key === key ? state.opened : null);
      const next = { ...state, selected: key, opened, failed: without(state.failed, key) };
      set(state.selected === key ? next : settled(next));
      sync();
    },
    close() {
      set(settled({ ...state, selected: null, opened: null }));
    },
    retryList() {
      const { list, listError, listBusy } = state;
      const partial = list && list.totalDeaths > list.deaths.length;
      if (listBusy || (!listError && !partial)) return;
      // A partial response can already be cached. Reload just the list, keeping details intact.
      set({ ...state, fresh: listError?.fresh ?? true, listGen: -1, listError: null });
      sync();
    },
    retryDetail() {
      if (state.selected) set({ ...state, failed: without(state.failed, state.selected) });
      sync();
    },
    invalidate(fresh: boolean) {
      controller.abort();
      controller = new AbortController();
      set({
        ...state,
        gen: state.gen + 1,
        // A superseded refresh still owes the caller uncached data.
        fresh: fresh || state.fresh,
        listBusy: false,
        listError: null,
        inflight: new Set(),
        failed: new Map(),
      });
      sync();
    },
    /** A Refresh reloads uncached what is on screen: the section, or a death opened from anywhere. */
    refresh(sectionActive: boolean) {
      this.invalidate(sectionActive || state.selected != null);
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
 * Deaths for one report encounter at one difficulty: the list tier, loaded while `active` or while a
 * death is open, and a per-death session cache of the detail tier. A moved `reportEnd` reloads with
 * plain reads and keeps the open death.
 */
export function useEncounterDeaths(
  code: string,
  encounter: EncounterRef,
  active: boolean,
  reportEnd: number,
): EncounterDeathsState {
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

  useEffect(() => store.setActive(active), [store, active]);

  const retryDeaths = useCallback(() => store.retryList(), [store]);
  // Only what is on screen reloads uncached; otherwise the next read is plain.
  const refreshDeaths = useCallback(() => store.refresh(active), [store, active]);
  const openDeath = useCallback((d: DeathReport) => store.open(d.key, d), [store]);
  const openDeathKey = useCallback((key: string) => store.open(key, null), [store]);
  const closeDeath = useCallback(() => store.close(), [store]);
  const retryDetail = useCallback(() => store.retryDetail(), [store]);

  const key = s.selected;
  let deathDetail: DeathReport | null = null;
  let detailError: string | null = null;
  if (key != null) {
    const detail = s.details.get(key);
    deathDetail = detail
      ? detail.report
      : (s.list?.deaths.find((d) => d.key === key) ?? (s.opened?.key === key ? s.opened : null));
    detailError = detail?.report === null && detail.gen === s.gen ? detail.error : (s.failed.get(key) ?? null);
  }
  return {
    deaths: s.list,
    deathsLoading: s.listBusy,
    deathsRefreshing: s.fresh && (((active || key != null) && s.listBusy) || (key != null && s.inflight.has(key))),
    deathsError: s.listError?.message ?? null,
    retryDeaths,
    refreshDeaths,
    selectedDeathKey: key,
    deathDetail,
    detailLoading: key != null && s.inflight.has(key),
    detailError,
    openDeath,
    openDeathKey,
    closeDeath,
    retryDetail,
  };
}
