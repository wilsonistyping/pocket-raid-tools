import { useCallback, useEffect, useMemo, useSyncExternalStore } from 'react';
import type { DeathReport, EncounterDeaths } from '@raid/core';
import { api, type EncounterRef } from '../api.js';
import { analysisDiagnostic, isMissingDeath, lostConnection } from '../analysisError.js';
import { reuse } from '../reuse.js';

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
  /** A plain read was lost with the connection. A failed Refresh waits for its Retry button. */
  lost: boolean;
  retryLost: () => void;
}

/** Only a full Refresh extends to other deaths opened while it is pending. */
type ReadMode = 'cached' | 'refresh' | 'freshRetry';
const uncached = (mode: ReadMode | null | undefined) => mode === 'refresh' || mode === 'freshRetry';

/**
 * One generation is one view of the report: a moved report end or a Refresh starts the next, and a
 * response from an older generation is dropped. Loaded data carries over until it is replaced.
 */
interface State {
  gen: number;
  list: EncounterDeaths | null;
  listGen: number;
  listRequest: ReadMode | null;
  listError: { message: string; fresh: boolean } | null;
  /** Confirmed absences are cacheable lookup results, unlike transient failures. */
  details: ReadonlyMap<string, { report: DeathReport; gen: number } | { report: null; gen: number; error: string }>;
  inflight: ReadonlyMap<string, ReadMode>;
  failed: ReadonlyMap<string, string>;
  selected: string | null;
  /** A failed Refresh keeps Retry uncached for this selection, even across failed plain polls. */
  retrySelectedFresh: boolean;
  /** The row the caller opened, shown until the list or the detail carries the key. */
  opened: DeathReport | null;
}

const lostList = (s: State) => !s.listError?.fresh && lostConnection(s.listError?.message);
const lostDetail = (s: State) =>
  s.selected != null && !s.retrySelectedFresh && lostConnection(s.failed.get(s.selected));

const without = <K, V>(m: ReadonlyMap<K, V>, k: K) => new Map([...m].filter(([key]) => key !== k));

function createStore(code: string, encounter: EncounterRef, snapshot: string | number) {
  let state: State = {
    gen: 0,
    list: null,
    listGen: -1,
    listRequest: null,
    listError: null,
    details: new Map(),
    inflight: new Map(),
    failed: new Map(),
    selected: null,
    retrySelectedFresh: false,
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

  function requestList(mode: ReadMode) {
    const { gen } = state;
    const fresh = uncached(mode);
    set({ ...state, listRequest: mode, listError: null });
    api.encounterDeaths(code, encounter, { fresh, signal: controller.signal }).then(
      (list) => land(gen, (s) => ({ ...s, list: reuse(s.list, list), listGen: gen, listRequest: null })),
      (e) => land(gen, (s) => ({ ...s, listRequest: null, listError: { message: analysisDiagnostic(e), fresh } })),
    );
  }

  function requestDetail(key: string, mode: ReadMode) {
    const { gen } = state;
    const fresh = uncached(mode);
    set({ ...state, inflight: new Map(state.inflight).set(key, mode) });
    const finish = (s: State, retryable: boolean) => ({
      ...s,
      inflight: without(s.inflight, key),
      retrySelectedFresh: s.selected === key ? retryable && (fresh || s.retrySelectedFresh) : s.retrySelectedFresh,
    });
    api.deathDetail(code, encounter, key, { fresh, signal: controller.signal }).then(
      (report) =>
        land(gen, (s) => ({ ...finish(s, false), details: new Map(s.details).set(key, { report, gen }) })),
      (e) => land(gen, (s) => {
        const error = analysisDiagnostic(e);
        if (isMissingDeath(error)) {
          const details = new Map(s.details).set(key, { report: null, gen, error });
          return { ...finish(s, false), details };
        }
        return { ...finish(s, true), failed: new Map(s.failed).set(key, error) };
      }),
    );
  }

  /** Start whatever is needed and missing. Idempotent: a failure waits for a retry. */
  function sync(listMode: ReadMode = 'cached', detailMode?: ReadMode) {
    if (dead) return;
    const s = state;
    // An open death needs the list too, for its pull's other deaths.
    if ((active || s.selected) && s.listGen !== s.gen && !s.listRequest && !s.listError) requestList(listMode);
    const key = state.selected;
    if (key && state.details.get(key)?.gen !== state.gen && !state.inflight.has(key) && !state.failed.has(key)) {
      const joining = state.listRequest === 'refresh' || [...state.inflight.values()].includes('refresh');
      requestDetail(key, detailMode ?? (joining ? 'refresh' : 'cached'));
    }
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
      const retrySelectedFresh = state.selected === key && state.retrySelectedFresh;
      set({ ...state, selected: key, opened, retrySelectedFresh, failed: without(state.failed, key) });
      sync('cached', retrySelectedFresh ? 'freshRetry' : undefined);
    },
    close() {
      set({ ...state, selected: null, opened: null, retrySelectedFresh: false });
    },
    retryList() {
      const { list, listError, listRequest } = state;
      const partial = list && list.totalDeaths > list.deaths.length;
      if (dead || (!active && !state.selected) || listRequest || (!listError && !partial)) return;
      // Keep the displayed list's generation until its replacement confirms which deaths exist.
      requestList(listError && !listError.fresh ? 'cached' : 'freshRetry');
    },
    retryDetail() {
      if (state.selected) this.open(state.selected, null);
    },
    retryLost() {
      if (lostList(state)) this.retryList();
      if (lostDetail(state)) this.retryDetail();
    },
    invalidate(fresh: boolean) {
      // A poll replaces interrupted reads in kind. Completed reads and failures start over normally.
      const listMode = state.listRequest ?? 'cached';
      const detailMode = (state.selected && state.inflight.get(state.selected)) || 'cached';
      controller.abort();
      controller = new AbortController();
      set({
        ...state,
        gen: state.gen + 1,
        listRequest: null,
        listError: null,
        inflight: new Map(),
        failed: new Map(),
      });
      sync(fresh ? 'refresh' : listMode, fresh ? 'refresh' : detailMode);
    },
    /** A Refresh reloads uncached what is on screen: the section, or a death opened from anywhere. */
    refresh(sectionActive: boolean) {
      this.invalidate(sectionActive || state.selected != null);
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
 * Deaths for one report encounter at one difficulty: the list tier, loaded while `active` or while a
 * death is open, and a per-death session cache of the detail tier. A changed `snapshot` reloads with
 * plain reads and keeps the open death.
 */
export function useEncounterDeaths(
  code: string,
  encounter: EncounterRef,
  active: boolean,
  snapshot: string | number,
): EncounterDeathsState {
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

  useEffect(() => store.setActive(active), [store, active]);

  const retryDeaths = useCallback(() => store.retryList(), [store]);
  // Only what is on screen reloads uncached; otherwise the next read is plain.
  const refreshDeaths = useCallback(() => store.refresh(active), [store, active]);
  const openDeath = useCallback((d: DeathReport) => store.open(d.key, d), [store]);
  const openDeathKey = useCallback((key: string) => store.open(key, null), [store]);
  const closeDeath = useCallback(() => store.close(), [store]);
  const retryDetail = useCallback(() => store.retryDetail(), [store]);
  const retryLost = useCallback(() => store.retryLost(), [store]);

  const key = s.selected;
  let deathDetail: DeathReport | null = null;
  let detailError: string | null = null;
  if (key != null) {
    const detail = s.details.get(key);
    deathDetail = detail?.report ?? null;
    // Only a newer list can confirm a key that a detail lookup ruled out.
    if (!detail || (detail.report === null && s.listGen > detail.gen)) {
      deathDetail = s.list?.deaths.find((d) => d.key === key) ?? (!detail && s.opened?.key === key ? s.opened : null);
    }
    detailError = detail?.report === null && detail.gen === s.gen ? detail.error : (s.failed.get(key) ?? null);
  }
  return {
    deaths: s.list,
    deathsLoading: s.listRequest != null,
    deathsRefreshing: ((active || key != null) && uncached(s.listRequest)) || (key != null && uncached(s.inflight.get(key))),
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
    lost: ((active || key != null) && lostList(s)) || lostDetail(s),
    retryLost,
  };
}
