import { useEffect, useRef, useState } from 'react';
import type { ReportMeta } from '@raid/core';
import { findEncounterGroup } from '@raid/core';
import { SHOW_MPLUS } from './flags.js';
import { analysisDiagnostic, lostConnection } from './analysisError.js';
import { api, UNAUTHORIZED_EVENT, type EncounterRef } from './api.js';
import { recordReport } from './history.js';
import { reuse } from './reuse.js';
import { lastTapCheck, REPORT_CHECK_EVENT, type ReportCheck } from './reportMemory.js';
import { AccessGate } from './components/AccessGate.js';
import { EncounterView, type EncounterRouteNav, type EncounterRouteSub } from './components/EncounterView.js';
import { Landing } from './components/Landing.js';
import { Overview } from './components/Overview.js';
import { Sheet } from './components/Sheet.js';
import { TopbarSlotContext } from './components/LayoutShell.js';
import { PlayerSummaryView } from './components/PlayerSummaryView.js';
import { CompareView } from './components/CompareView.js';
import {
  parseReportCode,
  parseAppPath,
  routePath,
  isComparePath,
  parseCompareRoute,
  compareRoutePath,
  type AppRoute,
  type CompareRoute,
} from './format.js';
import { useBreakpoint } from './responsive.js';
import { PatchNotesView } from './components/PatchNotesView.js';
import { LegalView } from './components/LegalView.js';
import { PrivacyView } from './components/PrivacyView.js';
import { SITE_PAGES, sitePageAt, type SitePage } from './sitePages.js';

type View = 'overview' | 'encounter' | 'player' | 'compare' | SitePage;
type Section = NonNullable<EncounterRouteSub['section']>;

// A WCL report has no upload-complete flag. Poll only plausible current-session reports; every
// poll rides the server's shared one-minute revalidation TTL, so multiple viewers remain cheap.
const LIVE_REPORT_POLL_MS = 60_000;
const MAX_LIVE_SESSION_MS = 24 * 60 * 60 * 1000;
// Any response keeps the Railway site awake, so a page nobody is using has to stop asking. Raids
// rarely pause this long, and a touch, key or wake starts the time over.
const QUIET_MS = 30 * 60_000;
// The server's REPORT_CATCH_UP_MS: checking again sooner than this could only return the same copy.
const CATCH_UP_GAP_MS = 20_000;
// After a lost connection. Once these run out, the ordinary poll is the retry.
const RETRY_MS = [5_000, 15_000, 30_000];
const PRESENCE_EVENTS = ['pointerdown', 'keydown', 'wheel'] as const;

function isPotentiallyLive(report: ReportMeta, now = Date.now()): boolean {
  const age = now - report.startTime;
  return age >= 0 && age < MAX_LIVE_SESSION_MS;
}

/**
 * Strip keystone encounters when M+ is gated off, at the one point a report enters state.
 *
 * A single filter here beats a `SHOW_MPLUS &&` at every consumer: routing, the overview, deep links
 * and the recents history all read `meta.encounters`, so they agree there is nothing there instead
 * of disagreeing about it. Returns the original object when nothing was removed, so a raid report
 * keeps referential identity.
 */
function visibleMeta(meta: ReportMeta): ReportMeta {
  if (SHOW_MPLUS) return meta;
  const encounters = meta.encounters.filter((e) => e.kind !== 'dungeon');
  return encounters.length === meta.encounters.length ? meta : { ...meta, encounters };
}

function errMsg(e: unknown): string {
  return e instanceof Error ? e.message : String(e);
}

export function App() {
  const [reportCode, setReportCode] = useState('');
  const [report, setReport] = useState<ReportMeta | null>(null);
  const [view, setView] = useState<View>('overview');
  // Landing mounts before the initial route effect, even for a deep link.
  const [routeReady, setRouteReady] = useState(false);
  // The open encounter group: encounterID AND difficulty (WCL shares the id across difficulties).
  const [selectedEncounter, setSelectedEncounter] = useState<EncounterRef | null>(null);
  // M4.0 Player Summary page: which actor's summary is open (view === 'player').
  const [summaryActorId, setSummaryActorId] = useState<number | null>(null);
  // Encounter entry from the player page: preselect this player in the by-player view.
  const [entryActorId, setEntryActorId] = useState<number | null>(null);
  // How the encounter was entered — replayed as EncounterView's initial section/pull on mount.
  const [entry, setEntry] = useState<{ section: Section; pullId: number | null }>({ section: 'byPlayer', pullId: null });
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<{ message: string; code: string; route?: AppRoute } | null>(null);
  // Phone: the "⋯" sheet is the Keystone Compare entry (RESPONSIVE.md #4.1). Loading a report,
  // guilds and recents are the home page's job now, so nothing else lives behind it.
  const tier = useBreakpoint();
  const [moreOpen, setMoreOpen] = useState(false);
  useEffect(() => setMoreOpen(false), [tier]);
  // Phone: LayoutShell portals the context content (back, switcher, meta) into this topbar slot,
  // folding what was a second chrome row into the brand row (callback-ref state; null off-phone).
  const [topbarSlot, setTopbarSlot] = useState<HTMLElement | null>(null);
  // Initial deep link and subsequent history replays within a mounted encounter.
  const [routeNav, setRouteNav] = useState<EncounterRouteNav | null>(null);
  const routeSeq = useRef(0);
  const returningToDeaths = useRef(false);
  // Keystone Compare (docs/SPEC-MPLUS-COMPARE.md): a report-independent mode. Its selection lives in
  // `/compare?…`; the view is entered directly, not off a loaded report.
  const [compareRoute, setCompareRoute] = useState<CompareRoute | null>(null);
  // The popstate handler is registered once on mount; refs keep it reading current state.
  const reportRef = useRef<ReportMeta | null>(null);
  reportRef.current = report;
  // Monotonic id of the latest loadReport call; late responses from superseded loads are dropped.
  const loadSeqRef = useRef(0);
  const pollRequest = useRef<AbortController | null>(null);
  // An open encounter's lost reads share the report poll's timer, so they stop whenever it does.
  const [rechecks, setRechecks] = useState(0);
  const retrySoon = useRef<(() => void) | null>(null);
  // Locked deployment: any 401 raises the full-screen access-key gate (see api.ts).
  const [locked, setLocked] = useState(false);
  useEffect(() => {
    const onUnauthorized = () => setLocked(true);
    window.addEventListener(UNAUTHORIZED_EVENT, onUnauthorized);
    return () => window.removeEventListener(UNAUTHORIZED_EVENT, onUnauthorized);
  }, []);
  // A boss reopened from memory is checked behind the page. Refused, it comes off the screen; uploaded
  // again, the open boss reloads as it does after a live poll.
  useEffect(() => {
    const onCheck = (e: Event) => {
      const { detail } = e as CustomEvent<ReportCheck>;
      const current = reportRef.current;
      if (current?.code !== detail.code) return;
      if ('refused' in detail) {
        const route = parseAppPath(window.location.pathname, { recoverAnalysis: true }) ?? undefined;
        setReport(null);
        setError({ message: detail.refused, code: detail.code, route });
      } else if (detail.report.snapshot !== current.snapshot) {
        const meta = reuse(current, visibleMeta(detail.report));
        setReport(meta);
        recordReport(meta);
      }
    };
    window.addEventListener(REPORT_CHECK_EVENT, onCheck);
    return () => window.removeEventListener(REPORT_CHECK_EVENT, onCheck);
  }, []);

  /** Apply a parsed route to the view state (the report itself is already loaded). */
  function applyRouteState(route: AppRoute, meta?: ReportMeta) {
    if (route.view === 'encounter' && route.encounterID != null) {
      // Fight IDs are unique in a report. A legacy raid link with a fight already identifies
      // its difficulty, even when progression later moved to another one.
      const groups = (meta ?? reportRef.current)?.encounters ?? [];
      const fightId = route.pullId ?? (route.deathKey ? Number(route.deathKey.split(':')[0]) : undefined);
      const byFight = route.difficulty == null && fightId != null
        ? groups.find((g) => g.kind === 'raid' && g.encounterID === route.encounterID && g.pulls.some((f) => f.id === fightId))
        : undefined;
      const group = byFight ?? findEncounterGroup(groups, route.encounterID, route.difficulty);
      if (route.section) {
        // A stale raid link must never activate analysis in another kind of encounter.
        if (group?.kind !== 'raid') {
          setRouteNav(null);
          setView('overview');
          window.history.replaceState(null, '', routePath({ code: route.code, view: 'overview' }));
          return;
        }
        const canonical = routePath({ ...route, difficulty: group.difficulty ?? undefined });
        if (!route.invalidTarget && window.location.pathname !== canonical) window.history.replaceState(null, '', canonical);
      }
      const byPull = route.pullId != null || (route.actorId == null && group?.kind === 'dungeon');
      const section: Section = route.section ?? (byPull ? 'byPull' : 'byPlayer');
      setEntry({ section, pullId: route.pullId ?? null });
      setEntryActorId(route.actorId ?? null);
      setSelectedEncounter({
        encounterID: route.encounterID,
        difficulty: group?.difficulty ?? route.difficulty ?? null,
      });
      setView('encounter');
      // Steer an already-mounted EncounterView (same encounter) without a remount.
      setRouteNav({
        seq: ++routeSeq.current,
        section,
        actorId: route.actorId,
        pullId: route.pullId,
        deathKey: route.deathKey,
        invalidTarget: route.invalidTarget,
        abilityIds: route.abilityIds,
      });
    } else if (route.view === 'player' && route.actorId != null) {
      setSummaryActorId(route.actorId);
      setView('player');
    } else {
      setView('overview');
    }
  }

  async function loadReport(input: string, opts: { fresh?: boolean; route?: AppRoute; keepCompare?: boolean } = {}) {
    const code = parseReportCode(input);
    if (!code) return;
    // Leaving compare for an ordinary report load unmounts the compare view. A DRILL-IN keeps it
    // mounted (keepCompare) so browser Back restores its board/pin/lane/focus with no refetch (§6).
    if (!opts.keepCompare) setCompareRoute(null);
    // Stale-response guard: a slow load of report A must not clobber a faster, newer load of B
    // (or teleport the user back to A and push a bogus history entry). Only the latest sequence
    // number is allowed to touch state.
    const seq = ++loadSeqRef.current;
    pollRequest.current?.abort();
    // Collapse a pasted full WCL URL back to its bare code in the field.
    if (code !== reportCode) setReportCode(code);
    setLoading(true);
    setError(null);
    setReport(null);
    // Land on the deep-linked page once loaded; show the neutral overview meanwhile — a stale
    // encounter must not flash on the new report.
    setView('overview');
    setSummaryActorId(null);
    setSelectedEncounter(null);
    setRouteNav(null);
    try {
      // The first timeline brings back the roster. A direct player link needs it immediately.
      const raw = await api.report(code, {
        fresh: opts.fresh, overview: opts.route?.view !== 'player',
      });
      if (seq !== loadSeqRef.current) return;
      const meta = visibleMeta(raw);
      setReport(meta);
      if (opts.route) applyRouteState(opts.route, meta);
      // Mirror the open report into the URL path (comments.md #52) so the address bar is a
      // shareable deep link and back/forward walks report opens. Skipped when the path already
      // matches (initial deep-link load, popstate replays) so history gains no duplicate entries.
      const wanted = routePath(opts.route ?? { code: meta.code, view: 'overview' });
      // Raid analysis paths are canonicalized in place by applyRouteState after checking the group.
      if (!opts.route?.section && window.location.pathname !== wanted) {
        // Replaying a shared link already owns a history entry, even if its spelling changes.
        if (opts.route && !opts.keepCompare) window.history.replaceState(null, '', wanted);
        else window.history.pushState(null, '', wanted);
      }
      // Remember the open in this browser's history (per-user; the server keeps no record).
      recordReport(meta);
      if (meta.encounters.length === 0) {
        setError({
          code, route: opts.route,
          // Distinguish "we hid them" from "there are none": a keystone-only log is a complete,
          // healthy report, so telling the user to refresh it would send them in circles.
          message: raw.encounters.length > 0
            ? 'This report only contains Mythic+ runs. Mythic+ analysis is not available yet.'
            : // A live log opened mid-upload caches as an empty snapshot; offer a cache-bypassing reload.
              opts.fresh
              ? 'This report has no boss encounters yet.'
              : 'No boss encounters found. If this is a live log, refresh to re-pull from WCL.',
        });
      }
    } catch (e) {
      if (seq !== loadSeqRef.current) return;
      setError({ message: errMsg(e), code, route: opts.route });
      setReport(null);
    } finally {
      if (seq === loadSeqRef.current) setLoading(false);
    }
  }

  /** Update an open report in place: no loading flash, route reset, or error banner for a poll. */
  async function revalidateOpenReport(
    current: ReportMeta, signal: AbortSignal, catchUp: boolean,
  ): Promise<'unchanged' | 'lost' | undefined> {
    const seq = loadSeqRef.current;
    try {
      const poll = current.playersDeferred ? api.pollOverview : api.pollReport;
      const raw = current.snapshot
        ? await poll(current.code, current.snapshot, signal, catchUp)
        : await api.report(current.code, { overview: current.playersDeferred, signal });
      // A timeline may have supplied the full report while this lightweight poll was in flight.
      if (signal.aborted || seq !== loadSeqRef.current || reportRef.current !== current) return;
      // A fight can finish or be re-exported without moving the last event timestamp.
      if (raw === null || (current.snapshot ?? current.endTime) === (raw.snapshot ?? raw.endTime)) return 'unchanged';
      const meta = reuse(current, visibleMeta(raw));
      // An overdue catch-up can start in finally before React renders this update.
      reportRef.current = meta;
      setReport(meta);
      setError(null);
      recordReport(meta);
    } catch (e) {
      // Background polling is best-effort. Keep the last good snapshot and the manual Refresh path.
      if (!signal.aborted && lostConnection(analysisDiagnostic(e))) return 'lost';
    }
  }

  /** Push a route onto history (skipped when the path already matches — popstate replays). */
  function pushRoute(route: Omit<AppRoute, 'code'>) {
    if (!report) return;
    const path = routePath({ code: report.code, ...route });
    if (window.location.pathname !== path) window.history.pushState(null, '', path);
  }

  /** Drill from the overview into an encounter (boss panel → across-pulls; pull card → by-pull). */
  function openEncounter(enc: EncounterRef, section: 'byPull' | 'byPlayer', pullId?: number, actorId?: number) {
    // The current raid already owns its history entry, including any open or pending death.
    if (view === 'encounter' && selectedEncounter?.encounterID === enc.encounterID &&
        selectedEncounter.difficulty === enc.difficulty &&
        findEncounterGroup(report?.encounters ?? [], enc.encounterID, enc.difficulty)?.kind === 'raid') return;
    setRouteNav(null);
    setEntry({ section, pullId: pullId ?? null });
    setEntryActorId(actorId ?? null);
    setSelectedEncounter(enc);
    setView('encounter');
    pushRoute({
      view: 'encounter',
      encounterID: enc.encounterID,
      difficulty: enc.difficulty ?? undefined,
      pullId: section === 'byPull' ? pullId : undefined,
      actorId: section === 'byPlayer' ? actorId : undefined,
    });
  }

  /** Enter Keystone Compare (report-independent). Drops any open report; the field keeps its code. */
  function openCompare(route: CompareRoute = {}) {
    loadSeqRef.current++; // supersede any in-flight report load
    setReport(null);
    setLoading(false);
    setError(null);
    setSelectedEncounter(null);
    setCompareRoute(route);
    setView('compare');
    const path = compareRoutePath(route);
    if (window.location.pathname + window.location.search !== path) window.history.pushState(null, '', path);
  }

  /**
   * Drill a compare board row into the built single-run view (§6): load that run's report and open
   * its encounter by-pull at the run's fight. `keepCompare` leaves CompareView mounted (hidden), so
   * browser Back restores the exact board, pin, lane and focus window without a refetch storm.
   */
  function drillIntoRun(code: string, encounterID: number, fightID: number) {
    void loadReport(code, {
      route: { code, view: 'encounter', encounterID, pullId: fightID },
      keepCompare: true,
    });
  }

  /**
   * CompareView echoes its selection here. App is the SINGLE owner of the compare route: update
   * both the state the view reads AND the URL, so the two can never drift.
   */
  function syncCompareRoute(route: CompareRoute, mode: 'push' | 'replace') {
    setCompareRoute(route);
    const path = compareRoutePath(route);
    if (window.location.pathname + window.location.search === path) return;
    if (mode === 'push') window.history.pushState(null, '', path);
    else window.history.replaceState(null, '', path);
  }

  /** Open a player's report-wide summary page (M4.0), mirrored into the URL as a deep link. */
  function openPlayer(actorId: number) {
    // An early timeline already has a clickable roster. Its full report is still in transit.
    if (report?.playersDeferred) {
      pushRoute({ view: 'player', actorId });
      void loadReport(report.code, { route: { code: report.code, view: 'player', actorId } });
      return;
    }
    setSummaryActorId(actorId);
    setView('player');
    pushRoute({ view: 'player', actorId });
  }

  /** Player page → overview (breadcrumb; browser back retraces the actual arrival path). */
  function closePlayer() {
    setView('overview');
    pushRoute({ view: 'overview' });
  }

  /**
   * A mounted EncounterView reports its canonical sub-route as its selection changes, keeping the
   * URL a truthful deep link: 'replace' for ordinary selection changes, 'push' for the deliberate
   * cross-view jump (by-pull player label → by-player) so the browser Back button retraces it.
   */
  function syncEncounterRoute(sub: EncounterRouteSub, mode: 'push' | 'replace') {
    if (!report || selectedEncounter == null) return;
    const section = sub.section === 'damage' || sub.section === 'deaths' ? sub.section : undefined;
    if (section) {
      const { encounterID, difficulty } = selectedEncounter;
      if (findEncounterGroup(report.encounters, encounterID, difficulty)?.kind !== 'raid') return;
    }
    const path = routePath({
      code: report.code,
      view: 'encounter',
      encounterID: selectedEncounter.encounterID,
      difficulty: selectedEncounter.difficulty ?? undefined,
      section,
      actorId: section || sub.section === 'byPlayer' ? sub.actorId : undefined,
      pullId: section === 'damage' || sub.section === 'byPull' ? sub.pullId : undefined,
      deathKey: sub.deathKey,
      abilityIds: sub.abilityIds,
    });
    if (window.location.pathname === path) return;
    // Only a drawer opened from the list owns a Back step. Retain it when
    // switching victims, but never send a direct link back to another site.
    const drawer = section === 'deaths' && sub.deathKey != null;
    if (mode === 'push') window.history.pushState(drawer ? { fromDeathList: true } : null, '', path);
    else window.history.replaceState(drawer ? window.history.state : null, '', path);
  }

  function returnToDeathList(): boolean {
    if (!window.history.state?.fromDeathList) return false;
    if (!returningToDeaths.current) {
      returningToDeaths.current = true;
      window.history.back();
    }
    return true;
  }

  /**
   * A site page (footer link). Report-independent and read-only: an open report stays loaded
   * underneath so Back returns to its overview without a refetch.
   */
  function openSitePage(page: SitePage) {
    const { path } = SITE_PAGES[page];
    setView(page);
    if (window.location.pathname !== path) window.history.pushState(null, '', path);
  }

  /** Site page → wherever the reader came from in the app: the open report's overview, or home. */
  function closeSitePage() {
    if (report) {
      setView('overview');
      pushRoute({ view: 'overview' });
    } else {
      goHome();
    }
  }

  /** Brand mark → back to the landing page (drops the open report; the field keeps its code). */
  function goHome() {
    loadSeqRef.current++; // supersede any in-flight load so it can't repopulate the landing page
    setLoading(false);
    setReport(null);
    setView('overview');
    setSelectedEncounter(null);
    setCompareRoute(null);
    setError(null);
    // Path-match guard as in loadReport: popstate back to "/" lands here with the path already home.
    if (window.location.pathname !== '/') window.history.pushState(null, '', '/');
  }

  // Deep link + history (comments.md #52): "/<code>" straight after the domain loads that report.
  // Mount reads the initial path; popstate replays back/forward between "/" and report paths.
  useEffect(() => {
    const initialPage = sitePageAt(window.location.pathname);
    if (SHOW_MPLUS && isComparePath(window.location.pathname)) {
      setCompareRoute(parseCompareRoute(window.location.search));
      setView('compare');
    } else if (initialPage) {
      setView(initialPage);
    } else {
      const initial = parseAppPath(window.location.pathname, { recoverAnalysis: true });
      if (initial) void loadReport(initial.code, { route: initial });
    }
    setRouteReady(true);
    const onPop = () => {
      returningToDeaths.current = false;
      if (SHOW_MPLUS && isComparePath(window.location.pathname)) {
        // Back/forward into or within compare: replay the URL selection, no report involved.
        setReport(null);
        setCompareRoute(parseCompareRoute(window.location.search));
        setView('compare');
        return;
      }
      const page = sitePageAt(window.location.pathname);
      if (page) {
        setView(page);
        return;
      }
      const parsed = parseAppPath(window.location.pathname, { recoverAnalysis: true });
      if (!parsed) {
        goHome();
      } else if (reportRef.current?.code === parsed.code &&
                 !(parsed.view === 'player' && reportRef.current.playersDeferred)) {
        // Same report: back/forward is pure view-state replay, no refetch/flash.
        applyRouteState(parsed);
      } else {
        void loadReport(parsed.code, { route: parsed });
      }
    };
    window.addEventListener('popstate', onPop);
    return () => window.removeEventListener('popstate', onPop);
    // eslint-disable-next-line react-hooks/exhaustive-deps -- mount-only; handlers use setters, not state
  }, []);

  // Keep a currently-uploading report moving without requiring the analyst to press Refresh.
  // Initial load already revalidates, so the first poll waits one full interval.
  useEffect(() => {
    if (!report || !isPotentiallyLive(report)) return;
    const code = report.code;
    let checkedAt = Date.now();
    let nextPollAt = checkedAt + LIVE_REPORT_POLL_MS;
    let timer: number | undefined;
    let hiddenWhileLive = false;
    let version = report.snapshot ?? report.endTime;
    let quietAt = Date.now() + QUIET_MS;
    let quietReconnect = false;
    let catchUp = false;
    let lost = false;
    let retries = 0;
    let readsLost = false;

    function restartQuiet() {
      quietAt = Date.now() + QUIET_MS;
      quietReconnect = false;
    }

    function schedule() {
      window.clearTimeout(timer);
      const current = reportRef.current;
      if (current?.code !== code) return;
      if (version !== (current.snapshot ?? current.endTime)) {
        version = current.snapshot ?? current.endTime;
        restartQuiet();
      }
      const now = Date.now();
      const live = isPotentiallyLive(current, now);
      // Only a tab that crossed the 24-hour cutoff while hidden gets one final check.
      if (live) hiddenWhileLive = document.hidden;
      if (document.hidden || !navigator.onLine || pollRequest.current || (!live && !hiddenWhileLive)) return;
      if (now >= quietAt) return;
      // Going back to an opened boss may have checked since. A wake still catches up, and a retry keeps its time.
      const tapped = lastTapCheck(code);
      if (tapped > checkedAt) {
        checkedAt = tapped;
        if (!lost) nextPollAt = tapped + (catchUp ? CATCH_UP_GAP_MS : LIVE_REPORT_POLL_MS);
      }
      if (now < nextPollAt) {
        timer = window.setTimeout(schedule, nextPollAt - now);
        return;
      }

      hiddenWhileLive = false;
      checkedAt = now;
      nextPollAt = now + LIVE_REPORT_POLL_MS;
      if (!lost) retries = 0;
      lost = false;
      const controller = new AbortController();
      pollRequest.current = controller;
      void revalidateOpenReport(current, controller.signal, catchUp).then((result) => {
        if (pollRequest.current !== controller) return;
        pollRequest.current = null;
        if (result === 'lost') return onLost();
        catchUp = false;
        if (result === 'unchanged' && readsLost) {
          readsLost = false;
          setRechecks((n) => n + 1);
        }
        schedule();
      });
    }

    function onLost() {
      // Requests dropped together share one retry.
      if (!lost) {
        lost = true;
        const wait = RETRY_MS[retries++];
        if (wait != null) nextPollAt = Math.min(nextPollAt, Date.now() + wait);
      }
      schedule();
    }

    /** Check now, or as soon as the server could have a newer copy. Locking and unlocking can't outrun it. */
    function catchUpNow() {
      catchUp = true;
      nextPollAt = Math.min(nextPollAt, checkedAt + CATCH_UP_GAP_MS);
      schedule();
    }

    function onPresence() {
      restartQuiet();
      schedule();
    }
    function onVisibility() {
      if (document.hidden) return schedule();
      restartQuiet();
      catchUpNow();
    }
    function onPageShow(e: PageTransitionEvent) {
      // Back from another site, Safari can restore the page without a visibilitychange.
      if (e.persisted) onVisibility();
    }
    function onOnline() {
      // Flaky Wi-Fi can reconnect all night with nobody there. A quiet page checks once, not every time.
      if (Date.now() >= quietAt && !quietReconnect) {
        quietReconnect = true;
        quietAt = Date.now() + LIVE_REPORT_POLL_MS;
      }
      // A check sent over the old connection can hang until it times out.
      pollRequest.current?.abort();
      pollRequest.current = null;
      catchUpNow();
    }

    retrySoon.current = () => {
      readsLost = true;
      onLost();
    };
    schedule();
    document.addEventListener('visibilitychange', onVisibility);
    window.addEventListener('pageshow', onPageShow);
    window.addEventListener('online', onOnline);
    for (const type of PRESENCE_EVENTS) window.addEventListener(type, onPresence, { capture: true, passive: true });
    return () => {
      window.clearTimeout(timer);
      document.removeEventListener('visibilitychange', onVisibility);
      window.removeEventListener('pageshow', onPageShow);
      window.removeEventListener('online', onOnline);
      for (const type of PRESENCE_EVENTS) window.removeEventListener(type, onPresence, { capture: true });
      retrySoon.current = null;
      pollRequest.current?.abort();
      pollRequest.current = null;
    };
    // The timer follows report identity; reportRef supplies the latest snapshot without resetting it.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [report?.code]);

  function onSubmitReport(e: React.FormEvent) {
    e.preventDefault();
    void loadReport(reportCode);
  }

  const inEncounter = view === 'encounter' && report && selectedEncounter != null;
  const inCompare = view === 'compare';

  if (locked) return <AccessGate />;

  return (
    <TopbarSlotContext.Provider value={topbarSlot}>
    <div className="app">
      <header className="topbar">
        <button type="button" className="brand" onClick={goHome} aria-label="Home">
          <span className="brand-mark">◢◤</span>
          <span className="brand-name">
            <span className="brand-pocket">pocket</span> raid tools
          </span>
        </button>
        {tier === 'phone' && <div className="topbar-context" ref={setTopbarSlot} />}
        {/* The bar is the wordmark (a home button) and nothing else: loading a report, guilds and
            recents all live on the home page, so a second copy up here was duplicate chrome.
            Compare is the one cross-report destination, so it stays — behind ⋯ on phone. */}
        {SHOW_MPLUS && (
          <div className="topbar-actions">
            {tier === 'phone' ? (
              <button
                type="button"
                className="topbar-more"
                onClick={() => setMoreOpen(true)}
                aria-label="Report tools"
                aria-haspopup="dialog"
              >
                ⋯
              </button>
            ) : (
              <button
                type="button"
                className={`topbar-link${inCompare ? ' is-active' : ''}`}
                aria-current={inCompare ? 'page' : undefined}
                // No-op when already in Compare. Otherwise REOPEN the preserved route (e.g. while
                // drilled into a run): a bare openCompare() would wipe the hidden view's selection,
                // board, pin, lane and focus — the Compare button is the obvious alternative to Back.
                onClick={() => { if (!inCompare) openCompare(compareRoute ?? {}); }}
              >
                Compare
              </button>
            )}
          </div>
        )}
      </header>

      {SHOW_MPLUS && moreOpen && (
        <Sheet label="Report tools" onClose={() => setMoreOpen(false)}>
          <div className="more-sheet">
            <button
              type="button"
              className="more-sheet-link"
              onClick={() => {
                setMoreOpen(false);
                if (!inCompare) openCompare(compareRoute ?? {}); // reopen the preserved route (see desktop)
              }}
            >
              Keystone Compare
            </button>
          </div>
        </Sheet>
      )}

      {error && (
        <div className="banner error">
          <span>{error.message}</span>
          {/* Plain retry rides the cache (free, and the natural response to a rate-limit
              banner); the WCL re-pull costs 5x in the rate limit, so it stays the second,
              deliberate choice. */}
          <button
            type="button"
            className="banner-action"
            onClick={() => void loadReport(error.code, { route: error.route, fresh: false })}
            disabled={loading}
          >
            Try again
          </button>
          <button
            type="button"
            className="banner-action"
            onClick={() => void loadReport(error.code, { route: error.route, fresh: true })}
            disabled={loading}
          >
            <span className={loading ? 'spin' : ''}>⟳</span> Refresh from WCL
          </button>
        </div>
      )}

      {/* CompareView stays MOUNTED (hidden) once entered, so a drill-in into a run and browser Back
          restore its board, pin, lane and focus with no refetch (§6 drill-in + restoration). */}
      {SHOW_MPLUS && compareRoute !== null && (
        <div className="compare-host" hidden={!inCompare}>
          <CompareView route={compareRoute} onRoute={syncCompareRoute} onDrillIn={drillIntoRun} />
        </div>
      )}
      {view === 'patchNotes' && <PatchNotesView onBack={closeSitePage} onSitePage={openSitePage} />}
      {view === 'privacy' && <PrivacyView onBack={closeSitePage} onSitePage={openSitePage} />}
      {view === 'legal' && <LegalView onBack={closeSitePage} onSitePage={openSitePage} />}
      {!inCompare &&
        !(view in SITE_PAGES) &&
        (inEncounter ? (
        <EncounterView
          key={`${report!.code}:${selectedEncounter!.encounterID}:${selectedEncounter!.difficulty ?? ''}`}
          report={report!}
          encounter={selectedEncounter!}
          onReport={(next) => {
            if (reportRef.current !== report || next.code !== report?.code) return;
            const meta = reuse(report, visibleMeta(next));
            setReport(meta);
            if (meta.endTime !== report.endTime) recordReport(meta);
          }}
          onLost={() => retrySoon.current?.()}
          rechecks={rechecks}
          initialSection={entry.section}
          initialPullId={entry.pullId}
          initialActorId={entryActorId}
          routeNav={routeNav}
          onRouteSync={syncEncounterRoute}
          onReturnToDeaths={returnToDeathList}
          onOpenPlayer={openPlayer}
          onSelectEncounter={(enc) =>
            openEncounter(
              enc,
              findEncounterGroup(report?.encounters ?? [], enc.encounterID, enc.difficulty)?.kind === 'dungeon'
                ? 'byPull'
                : 'byPlayer',
            )
          }
          onBack={() => {
            setView('overview');
            pushRoute({ view: 'overview' });
          }}
        />
      ) : view === 'player' && report && summaryActorId != null ? (
        <PlayerSummaryView
          key={summaryActorId}
          report={report}
          actorId={summaryActorId}
          onSelectPlayer={openPlayer}
          onBack={closePlayer}
        />
      ) : report ? (
        <Overview
          report={report}
          onOpenEncounter={openEncounter}
          onRefresh={() => void loadReport(report.code, { fresh: true })}
          refreshing={loading}
          onSitePage={openSitePage}
        />
      ) : (
        <Landing
          isHome={routeReady && !loading}
          code={reportCode}
          onCode={setReportCode}
          onSubmit={onSubmitReport}
          loading={loading}
          onPick={(code) => void loadReport(code)}
          onSitePage={openSitePage}
        />
      ))}
    </div>
    </TopbarSlotContext.Provider>
  );
}
