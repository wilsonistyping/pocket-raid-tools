import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import type {
  CooldownUse,
  DeathReport,
  EncounterGroup,
  EncounterCooldownPreview,
  EncounterCooldownTimeline,
  EncounterDamageTimeline,
  DamageTakenMark,
  PullDamageTimeline,
  ReportMeta,
  Role,
  AbilityDef,
  AbilityCategory,
  TimelinePull,
  ReviewIndex,
} from '@raid/core';
import { CATEGORY_TO_LANE, DEFAULT_HIDDEN_CATEGORIES, findEncounterGroup, reviewToolsFor } from '@raid/core';
import { SHOW_REVIEW } from '../flags.js';
import { ReviewView, type PlayerInfo, type PullInfo } from './ReviewView.js';
import type { FetchReviewWindow } from '../reviewStore.js';
import { api, type EncounterRef } from '../api.js';
import { analysisDiagnostic, analysisError, lostConnection } from '../analysisError.js';
import { RosterSidebar, type RosterMember } from './RosterSidebar.js';
import { PullSidebar } from './PullSidebar.js';
import { PlayerHeader, type TrackedAbility } from './PlayerHeader.js';
import { SpellFilter, CategoryTabs, PULL_TABS, type PullTab } from './SpellFilter.js';
import { SpellIcon } from './SpellIcon.js';
import { useEncounterDeaths } from '../hooks/useEncounterDeaths.js';
import { useEncounterDamage } from '../hooks/useEncounterDamage.js';
import { DeathsView, type DeathsViewMemory } from './DeathsView.js';
import { DeathDrawer } from './DeathDrawer.js';
import { DamageMechanicBar, DamageSummary, defaultDamageIds } from './DamageMechanicBar.js';
import { ContextMenu, type MenuItem } from './ContextMenu.js';
import { Timeline, useKey, type TimelineBand, type TimelineRow } from './Timeline.js';
import { LayoutShell } from './LayoutShell.js';
import { FilterSlot } from './FilterSlot.js';
import type { SectionDef } from './SectionNav.js';
import { useBreakpoint, usePointerKind } from '../responsive.js';
import { BossIcon } from './BossIcon.js';
import { healthPct, mmss, pct2sf, progressPct } from '../format.js';
import { alignedRow, bossReference, comparePulls, phaseOptions, type Alignment, type PhaseOption } from '../align.js';
import { atlasUrl, bossPctColor, classColor, classOrder, difficultyLabel, keystoneResultColor, keystoneResultLabel, playerIconSlug, talentBackgroundAtlas } from '../wow.js';
import { ICON, COLOR } from '../tokens.js';

/** Per-encounter sections: per-player (across pulls), raid-wide (by pull), deaths, damage-taken,
    and the assignment review tools (only where the review index loads; SPEC-ULATEK-REVIEW). */
type Section = 'byPlayer' | 'byPull' | 'deaths' | 'damage' | 'review';
/** Damage-taken sub-mode: by pull (rows = players) or by player (rows = pulls). */
type DamageMode = 'byPull' | 'byPlayer';

// Slack around a dungeon segment's window when attributing enemy casts to it: WCL's pull
// boundaries trail the actual engage/disengage by a beat, so edge casts stay with their pack.
const SEG_GRACE_MS = 1500;

function RaidPullTitle({ pull }: { pull: TimelinePull | PullDamageTimeline }) {
  const hp = healthPct(pull);
  const color = bossPctColor(progressPct(pull), pull.kill);
  return (
    <span className="bypull-title">
      Pull {pull.pullNumber} — {pull.kill ? (
        <span className="bypull-pct" style={{ color }}>Kill</span>
      ) : (
        <>Wipe{hp != null && <span className="bypull-pct" style={{ color }}> ({hp}%)</span>}</>
      )}
    </span>
  );
}

const ROLE_ORDER: Record<Role, number> = { tank: 0, healer: 1, dps: 2 };
const ROLE_LABEL: Record<Role, string> = { tank: 'Tanks', healer: 'Healers', dps: 'DPS' };

// The by-player view opens on the category this role actually presses (#26's spirit, folded into
// the single-select tabs): tanks on Defensive, healers and DPS on Cooldowns (Healer/DPS CDs).
const defaultTabForRole = (role?: Role): PullTab => (role === 'tank' ? 'defensive' : 'cooldowns');

// Small monochrome glyphs for the phone bottom tab bar (RESPONSIVE.md #4.2). Inline SVG with
// currentColor, not unicode: several candidate glyphs render as color emoji on some platforms,
// which would put arbitrary color in chrome.
const glyph = (d: string, filled = false): ReactNode => (
  <svg
    width="15"
    height="15"
    viewBox="0 0 16 16"
    aria-hidden
    fill={filled ? 'currentColor' : 'none'}
    stroke={filled ? 'none' : 'currentColor'}
    strokeWidth="1.5"
    strokeLinecap="square"
  >
    <path d={d} />
  </svg>
);
const SECTION_GLYPHS: Record<Section, ReactNode> = {
  byPlayer: glyph('M10.5 4.7a2.5 2.5 0 1 1-5 0 2.5 2.5 0 0 1 5 0ZM2.8 14c0-3.2 2.3-4.6 5.2-4.6s5.2 1.4 5.2 4.6'),
  byPull: glyph('M2.5 4h11M2.5 8h11M2.5 12h11'),
  deaths: glyph('M3.5 3.5l9 9M12.5 3.5l-9 9'),
  damage: glyph('M9.5 1.5 4.5 9h3l-1 5.5L11.5 7h-3Z', true),
  // A square map frame with a crosshair: the top-down position map.
  review: glyph('M2.5 2.5h11v11h-11ZM8 2.5v3.5M8 10v3.5M2.5 8H6M10 8h3.5'),
};

/** Route steering for a mounted EncounterView (popstate replay; `seq` marks each navigation). */
export interface EncounterRouteNav extends EncounterRouteSub {
  seq: number;
  invalidTarget?: boolean;
}

/** The canonical sub-route of the current selection, reported back for the URL. */
export interface EncounterRouteSub {
  section?: 'byPlayer' | 'byPull' | 'deaths' | 'damage';
  actorId?: number;
  pullId?: number;
  deathKey?: string;
  abilityIds?: number[];
}

/** A partial live report can omit attendance even when it already lists the pull. */
function raidAttendees(pull: EncounterGroup['pulls'][number]): number[] {
  return Array.isArray(pull.friendlyPlayers) ? pull.friendlyPlayers : [];
}

/** A link can outlive a re-upload. Never attribute its data to the default healer or first pull. */
function missingRaidTarget(
  nav: Omit<EncounterRouteNav, 'seq'>, group: EncounterGroup,
  refreshed?: EncounterCooldownTimeline | EncounterDamageTimeline,
) {
  if (nav.section !== 'deaths' && nav.section !== 'damage') return;
  if (nav.invalidTarget) return 'This link is incomplete or invalid.';
  const [deathPull, victim] = nav.deathKey?.split(':').map(Number) ?? [];
  const pullId = nav.pullId ?? deathPull;
  const actorId = nav.actorId ?? victim;
  // Encounter timelines can confirm a fight and its attendees before the report poll.
  if (refreshed?.pulls.some((p) => (pullId == null || p.pullId === pullId) &&
      (actorId == null || p.players.some((player) => player.actorId === actorId)))) return;
  const pulls = pullId == null ? group.pulls : group.pulls.filter((pull) => pull.id === pullId);
  if (!pulls.length) return 'The linked pull isn’t in this encounter.';
  if (actorId != null && !pulls.some((p) => raidAttendees(p).includes(actorId))) {
    if (pulls.some((p) => !raidAttendees(p).length)) return 'The log hasn’t confirmed this player’s attendance.';
    return deathPull ? 'The linked player wasn’t on this pull.' : 'The linked player isn’t in this encounter.';
  }
}

export interface EncounterViewProps {
  report: ReportMeta;
  /** Full report returned alongside the initial timeline or a manual refresh. */
  onReport?: (report: ReportMeta) => void;
  /** A read was lost with the connection. The parent decides when to try again. */
  onLost?: () => void;
  /** Counts the checks that reached the server and found nothing new: time to repeat a lost read. */
  rechecks?: number;
  /** The encounter group being viewed (id + difficulty). EncounterView is keyed on this by its
      parent, so a switch remounts it — every selection/filter/death cache resets without manual
      bookkeeping. */
  encounter: EncounterRef;
  /** Switch to another encounter group (parent re-keys → remount). */
  onSelectEncounter: (encounter: EncounterRef) => void;
  /** Section to open on mount (e.g. 'byPull' when a specific pull was clicked in the overview). */
  initialSection?: Section;
  /** Pull (fight id) to preselect once the timeline loads — for the by-pull deep link. */
  initialPullId?: number | null;
  /** Player to preselect in the by-player view (entry from the M4.0 Player Summary page). */
  initialActorId?: number | null;
  /** Back/forward replay within this encounter (URL routes — see App.applyRouteState). */
  routeNav?: EncounterRouteNav | null;
  /** Report the canonical sub-route as selections change ('replace'), or on a deliberate
      cross-view jump ('push': by-pull player label → by-player). */
  onRouteSync?: (sub: EncounterRouteSub, mode: 'push' | 'replace') => void;
  /** Consume the list's history entry when closing a drawer opened from it. */
  onReturnToDeaths?: () => boolean;
  /** Open a player's report-wide summary page (the by-player identity block). */
  onOpenPlayer?: (actorId: number) => void;
  /** Return to the overview (boss panels). */
  onBack?: () => void;
}

/** The same reference, alignment and pinned placement for cooldown and damage comparisons. */
function withBoss(
  rows: TimelineRow[], pulls: (TimelinePull | PullDamageTimeline)[], encounterID: number,
  name: string, alignment?: Alignment | null, preview?: EncounterCooldownPreview,
): TimelineRow[] {
  const pending = (pull: TimelinePull | PullDamageTimeline) =>
    !!preview && (!preview.bossRowSource || !preview.readyPullIds.includes(pull.pullId));
  const ref = bossReference(pulls, alignment ?? null, pending);
  if (!ref) return rows;
  const boss: TimelineRow = {
    id: 'boss', sticky: true, pending: pending(ref),
    labelMain: (
      <span className="row-player">
        <BossIcon encounterID={encounterID} name={name} size={ICON.xs} />
        <span>{alignment === undefined ? name : `Boss, pull ${ref.pullNumber}`}</span>
      </span>
    ),
    ...alignedRow(ref, alignment ?? null, ref.bossUses),
  };
  return [boss, ...rows];
}

/**
 * The full per-encounter analysis surface: the context bar (section tabs + encounter switcher),
 * the left rail (roster or pull list), and the cooldown / deaths views. Owns all encounter-scoped
 * state and fetches its own timeline on mount; the parent only chooses which encounter is shown.
 */
export function EncounterView({
  report,
  onReport,
  onLost,
  rechecks = 0,
  encounter,
  onSelectEncounter,
  initialSection,
  initialPullId,
  initialActorId,
  routeNav,
  onRouteSync,
  onReturnToDeaths,
  onOpenPlayer,
  onBack,
}: EncounterViewProps) {
  const { encounterID } = encounter;
  const group = findEncounterGroup(report.encounters, encounterID, encounter.difficulty);
  const snapshot = report.snapshot ?? report.endTime;
  const [loaded, setLoaded] = useState<
    | { timeline: EncounterCooldownPreview; partial: true }
    | { timeline: EncounterCooldownTimeline; partial: false; refreshedAt?: string | number }
  >();
  const timeline = loaded?.timeline ?? null;
  const refreshed = loaded && !loaded.partial && loaded.refreshedAt === snapshot ? loaded.timeline : undefined;
  const preview = loaded?.partial ? loaded.timeline : undefined;
  const readyPullIds = preview?.readyPullIds;
  const [loading, setLoading] = useState(true);
  const [manualRefresh, setManualRefresh] = useState(false);
  const [polling, setPolling] = useState(false);
  const refreshing = manualRefresh || polling;
  const [error, setError] = useState<string | null>(null);
  const [timelineLost, setTimelineLost] = useState(false);

  // Keystone runs (SPEC-MPLUS): the group's kind branches labels (run vs pull), the result
  // color channel, segment bands, and the by-run default section.
  const isDungeon = group?.kind === 'dungeon';
  const showAnalysis = group?.kind === 'raid' || (isDungeon && import.meta.env.DEV);
  const [appliedSeq, setAppliedSeq] = useState<number | null>(null);
  const replay = routeNav && routeNav.seq !== appliedSeq ? routeNav : null;
  const metadataError = useMemo(() => replay && group ? missingRaidTarget(replay, group, refreshed) : undefined,
    [replay, group, refreshed]);
  const [section, setSection] = useState<Section>(() => {
    // A dungeon's primary lens is the run itself (rows = the 5 players); across-runs is secondary.
    const s = initialSection ?? (isDungeon ? 'byPull' : 'byPlayer');
    return !showAnalysis && (s === 'deaths' || s === 'damage') ? 'byPlayer' : s;
  });
  // The report, cooldowns and damage can advance independently. Only a fight ID identifies
  // the same pull across all three snapshots, including a pull first seen in Deaths.
  const [selectedPullId, setSelectedPullId] = useState(initialPullId);
  const pullId = selectedPullId ?? group?.pulls[0]?.id ?? timeline?.pulls[0]?.pullId;
  const selectedPullIdx = timeline?.pulls.findIndex((p) => p.pullId === pullId) ?? -1;
  // Focused run segment (dungeon by-run view): zooms the timeline to the segment and shows its
  // boss/lieutenant cast row. Null = the full run. Reset when the run or section changes.
  const [focusSegId, setFocusSegId] = useState<number | null>(null);
  useEffect(() => setFocusSegId(null), [selectedPullIdx, section]);
  // The player someone chose, or the default once it is settled. `selectedActorId` adds an open default.
  const [settledActorId, setSelectedActorId] = useState<number | null>(initialActorId ?? null);
  // Across-pulls phase alignment (comments.md #10): null = align to pull start (the default),
  // otherwise the phase and visit every visible pull is shifted to share.
  const [alignPhase, setAlignPhase] = useState<string | null>(null);
  const [hiddenAbilities, setHiddenAbilities] = useState<Set<number>>(new Set());
  // By-player mirrors the by-pull single-select tabs (filter behavior parity): one category at a
  // time; `hiddenAbilities` is derived to hide every other. The tab is the sticky part — it carries
  // across player switches (#user's sticky-lane intent, folded into the tab model). Null until
  // seeded from the first selected player's role.
  const [activePlayerTab, setActivePlayerTab] = useState<PullTab | null>(null);
  // The by-pull view filters the whole raid (not one player), so it gets its own hidden set rather
  // than sharing the by-player one — otherwise a player's role defaults would leak across, and vice
  // versa. Seeded below to show only Healer CDs + Defensives by default.
  const [hiddenPullAbilities, setHiddenPullAbilities] = useState<Set<number>>(new Set());
  // By-pull is a single-select tab strip (one category at a time): this is the active tab. The
  // timeline shows exactly this tab's lane(s); `hiddenPullAbilities` is derived to hide every other.
  // A tab may span several lanes — Cooldowns (Healer + DPS), Externals & DR, Misc (see `PULL_TABS`).
  const [activePullTab, setActivePullTab] = useState<PullTab>('defensive');
  // Full tracked taxonomy, so the player header can show a class's whole kit (apparent it's tracked)
  // even for abilities not cast this encounter. `taxReady` gates the role-based default below.
  const [taxonomy, setTaxonomy] = useState<AbilityDef[]>([]);
  const [taxReady, setTaxReady] = useState(false);
  const [selectedAbilities, setSelectedAbilities] = useState<Set<number>>(new Set());
  const [abilityMenu, setAbilityMenu] = useState<{
    x: number;
    y: number;
    targets: number[];
    title: string;
  } | null>(null);
  const [selectedUse, setSelectedUse] = useState<CooldownUse | null>(null);

  const [deathPlayer, setDeathPlayer] = useState<number | null>(initialSection === 'deaths' ? initialActorId ?? null : null);
  const deathsViewMemory = useRef<DeathsViewMemory | null>(null);
  const {
    deaths, deathsLoading, deathsRefreshing, deathsError, retryDeaths, refreshDeaths,
    selectedDeathKey, deathDetail, detailLoading, detailError, openDeath, openDeathKey, closeDeath, retryDetail,
    lost: deathsLost, retryLost: retryLostDeaths,
  } = useEncounterDeaths(report.code, encounter, section === 'deaths' && !metadataError, snapshot);

  // Back can return to a death from a newer encounter response than the report poll.
  // Only an exact key from this encounter can override missing attendance or a missing pull.
  const confirmedDeath = metadataError && replay?.deathKey && !replay.invalidTarget && !deathsError &&
    deaths?.deaths.some((death) => death.key === replay.deathKey);
  // A legacy cooldown link can supply an actor before any roster has loaded. Validate
  // the inherited filter just as we would if the reader opened its Deaths URL directly.
  const filterError = useMemo(() => {
    if (replay || section !== 'deaths' || deathPlayer == null || group?.kind !== 'raid' ||
        deaths?.deaths.some((death) => death.actorId === deathPlayer)) return;
    return missingRaidTarget({ section: 'deaths', actorId: deathPlayer }, group, timeline ?? undefined);
  }, [replay, section, deathPlayer, group, deaths, timeline]);
  const [dmgMode, setDmgMode] = useState<DamageMode>(
    initialSection === 'damage' && initialActorId != null ? 'byPlayer' : 'byPull',
  );
  const [comparedDeath, setComparedDeath] = useState<{ key: string; actorId: number; abilityId: number }>();
  const {
    mechanics, selectedDmg, setSelectedDmg, resetDamageDefaults, selectionReady, damageTimeline, damageLoading,
    timelineCurrent, hasSelectionData, unreadPulls, damageRefreshing, damageError, damageLost, retryDamage, refreshDamage, unlistedDmg,
    // Until a link is applied, `pullId` is still the previous pull.
  } = useEncounterDamage(report.code, encounter, section === 'damage' && !replay, snapshot,
    dmgMode === 'byPull' ? pullId : undefined);

  // Back can target a pull first seen in Damage taken. A timeline retained across a
  // report change can still be displayed while loading, but cannot validate a new link.
  const confirmedDamage = metadataError && replay?.section === 'damage' && group && timelineCurrent &&
    damageTimeline && !missingRaidTarget(replay, group, damageTimeline);
  const linkError = confirmedDeath || confirmedDamage ? undefined : metadataError ?? filterError;
  const leaveMissingLink = () => {
    if (linkError && replay) setAppliedSeq(replay.seq);
    if (filterError) setDeathPlayer(null);
  };

  // Compare reveals the lethal hit once. Returning to a previous selection is ordinary browsing.
  useEffect(() => {
    if (!comparedDeath) return;
    if (section !== 'damage' || dmgMode !== 'byPlayer' || settledActorId !== comparedDeath.actorId ||
        selectedDmg.size !== 1 || !selectedDmg.has(comparedDeath.abilityId)) setComparedDeath(undefined);
  }, [section, dmgMode, settledActorId, selectedDmg, comparedDeath]);

  // ---- Review tools state (docs/SPEC-ULATEK-REVIEW.md) --------------------
  // Only encounters with registered tools ask the server at all; the section is listed only once
  // the index loads (a 404, or any failure, leaves it unlisted with no error text).
  const reviewDef = SHOW_REVIEW
    ? reviewToolsFor(encounterID, group?.difficulty ?? encounter.difficulty)
    : undefined;
  const [reviewIndex, setReviewIndex] = useState<ReviewIndex | null>(null);
  // Bumped by Refresh: the Review section drops its window cache and refetches fresh.
  const [reviewRefreshSeq, setReviewRefreshSeq] = useState(0);

  // The player we last applied the category tab for; lets per-ability filter toggles persist while
  // on the same player, and re-derives the tab's hidden set when a different player is selected.
  const [defaultedFor, setDefaultedFor] = useState<number | null>(null);
  // Seed the by-pull filter's lane defaults exactly once (the first time pull abilities are known),
  // so manual toggles persist across pull switches thereafter.
  const [pullDefaulted, setPullDefaulted] = useState(false);
  // The scrolling content column; we publish the sticky player-header's height as --tl-axis-top on
  // it so the (also sticky) timeline ruler pins flush *below* the header rather than under it.
  const mainRef = useRef<HTMLElement>(null);
  // Layout tier: the filter slot swaps between inline chrome and the collapsed bar on crossings.
  const tier = useBreakpoint();
  // Input class: coarse pointers reach filter ops via long-press and fill the batch selection
  // through the context menu's "Select for batch" (no shift key on touch).
  const pointerKind = usePointerKind();

  // Pull identity text shared by the by-player row labels and the phone selector chip. The dense
  // phone tier folds the boss % to 2 significant figures ("92.08%" -> "92%") so the one-line
  // label's identity half leaves room for its time · phase sub in the 108px column.
  const pullPct = (kill: boolean | null | undefined, pct: number | null | undefined): string =>
    kill ? 'Kill' : pct == null ? '—' : tier === 'phone' ? `${pct2sf(pct)}%` : `${pct}%`;

  // ---- Data loading -------------------------------------------------------
  const loadedSnapshot = useRef(snapshot);
  const timelineRequest = useRef<{ controller: AbortController; fresh: boolean } | null>(null);
  async function loadTimeline(manual: boolean, initial = false) {
    // A live poll that supersedes a manual read still owes an uncached timeline.
    const fresh = manual || !!timelineRequest.current?.fresh;
    timelineRequest.current?.controller.abort();
    const request = new AbortController();
    timelineRequest.current = { controller: request, fresh };
    setError(null);
    setTimelineLost(false);
    if (!timeline) setLoading(true);
    let hasPreview = readyPullIds != null;
    try {
      const { report: full, ...tl } = await api.encounterCooldowns(report.code, encounter, {
        fresh, includeReport: fresh || report.playersDeferred, signal: request.signal,
        // Never replace a complete timeline with a partial one on a poll or manual refresh.
        pullId: initial ? initialPullId ?? undefined : undefined,
        onPreview: initial && !isDungeon ? (early) => {
          if (request.signal.aborted) return;
          hasPreview = true;
          setLoaded({ timeline: early, partial: true });
          setLoading(false);
        } : undefined,
      });
      if (request.signal.aborted) return;
      const version = full ? full.snapshot ?? full.endTime : snapshot;
      setLoaded({ timeline: tl, partial: false, refreshedAt: fresh ? version : undefined });
      if (full) {
        // Advancing the app's report from this very response must not reload the same timeline.
        loadedSnapshot.current = version;
        onReport?.(full);
      }
    } catch (e) {
      if (!request.signal.aborted) {
        const diagnostic = analysisDiagnostic(e);
        setError(analysisError(diagnostic, hasPreview ? 'the remaining pulls' : 'the cooldown timeline'));
        setTimelineLost(!fresh && lostConnection(diagnostic));
      }
    } finally {
      if (timelineRequest.current?.controller === request && !request.signal.aborted) {
        timelineRequest.current = null;
        setLoading(false);
        setPolling(false);
      }
    }
  }

  useEffect(() => {
    // Don't start a paid request for Strict Mode's throwaway mount.
    let mounted = true;
    queueMicrotask(() => {
      if (mounted && !timelineRequest.current) void loadTimeline(false, true);
    });
    return () => {
      mounted = false;
      timelineRequest.current?.controller.abort();
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // App polls live metadata. Follow new pulls and corrections without remounting the view.
  useEffect(() => {
    if (loadedSnapshot.current === snapshot) return;
    loadedSnapshot.current = snapshot;
    setPolling(true);
    void loadTimeline(false);
    // New pulls join the review index too (cached rows for the old ones).
    void loadReviewIndex(false);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [snapshot]);

  // The report has already moved on, so no later poll would ask for a lost read again.
  const lost = timelineLost || deathsLost || damageLost;
  useEffect(() => {
    if (lost) onLost?.();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [lost]);
  useEffect(() => {
    if (timelineLost) void loadTimeline(false);
    if (deathsLost) retryLostDeaths();
    if (damageLost) retryDamage();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [rechecks]);

  // Load the full taxonomy once, for the class-kit overlay in the player header.
  useEffect(() => {
    api
      .abilities()
      .then(setTaxonomy)
      .catch(() => {})
      .finally(() => setTaxReady(true));
  }, []);

  /** Load the review index. A failure on first load leaves the section unlisted; a failed
      refresh keeps the index already shown. */
  async function loadReviewIndex(fresh: boolean): Promise<void> {
    if (!reviewDef) return;
    try {
      setReviewIndex(await api.reviewIndex(report.code, encounter, { fresh }));
    } catch {
      /* unlisted: no tools here, the gate is off, or the server failed */
    }
  }

  async function refresh() {
    setManualRefresh(true);
    refreshDeaths();
    refreshDamage();
    await loadTimeline(true);
    if (reviewDef) {
      await loadReviewIndex(true);
      // The Review section drops its window cache and refetches what it shows, fresh.
      setReviewRefreshSeq((n) => n + 1);
    }
    setManualRefresh(false);
  }

  // ---- Derived ------------------------------------------------------------
  // Analysis has its own roster. An unrelated slow or failed cooldown load must not turn
  // a real player into an empty comparison or leave the phone selector blank.
  const analyzingRaid = group?.kind === 'raid' && (section === 'deaths' || section === 'damage');
  const rosterPulls = (analyzingRaid && section === 'damage' ? damageTimeline?.pulls : null) ?? timeline?.pulls;
  const roster: RosterMember[] = useMemo(() => {
    const map = new Map<number, RosterMember>();
    // The report and death list can both lead the loaded timeline by a pull.
    // Include substitutes while the new marks are loading.
    if (analyzingRaid) {
      const attended = new Set(group.pulls.flatMap(raidAttendees));
      const roles = new Map(deaths?.deaths.map((d) => [d.actorId, d.role]));
      for (const actor of report.actors) {
        if (actor.type !== 'Player' || !attended.has(actor.id)) continue;
        map.set(actor.id, {
          actorId: actor.id, name: actor.name, class: actor.subType, spec: actor.spec,
          heroSpec: actor.heroSpec, role: roles.get(actor.id),
        });
      }
      for (const d of deaths?.deaths ?? []) {
        if (map.has(d.actorId)) continue;
        map.set(d.actorId, { actorId: d.actorId, name: d.name, class: d.class, spec: d.spec, role: d.role });
      }
    }
    for (const pull of rosterPulls ?? []) {
      for (const p of pull.players) {
        const ex = map.get(p.actorId);
        if (!ex)
          map.set(p.actorId, {
            actorId: p.actorId,
            name: p.name,
            class: p.class,
            spec: p.spec,
            heroSpec: p.heroSpec,
            role: p.role,
          });
        else {
          if (!ex.class && p.class) ex.class = p.class;
          if (!ex.spec && p.spec) ex.spec = p.spec;
          if (!ex.heroSpec && p.heroSpec) ex.heroSpec = p.heroSpec;
          if (!ex.role && p.role) ex.role = p.role;
        }
      }
    }
    return [...map.values()];
  }, [rosterPulls, analyzingRaid, group, deaths, report.actors]);

  const castSource = useMemo(() => {
    if (isDungeon) return undefined;
    const names = new Map(report.actors.map((actor) => [actor.id, actor.name]));
    // The preview has player names before the full report arrives.
    for (const member of roster) if (!names.has(member.actorId)) names.set(member.actorId, member.name);
    return (id: number) => names.get(id);
  }, [report.actors, roster, isDungeon]);

  const useCountByActor = useMemo(() => {
    const m = new Map<number, number>();
    for (const pull of timeline?.pulls ?? []) {
      for (const p of pull.players) m.set(p.actorId, (m.get(p.actorId) ?? 0) + p.uses.length);
    }
    return m;
  }, [timeline]);

  // Default selected player: the most-active healer (richest timeline), else most-active overall.
  // Null while an explicit choice, a link or an earlier default stands.
  const defaultActorId = useMemo(() => {
    if (roster.length === 0 || (replay?.actorId != null && !linkError)) return null;
    // A partial roster cannot invalidate the explicit victim of a comparison or link.
    if (settledActorId != null && (analyzingRaid || readyPullIds || roster.some((m) => m.actorId === settledActorId))) return null;
    const healers = roster.filter((m) => m.role === 'healer');
    const pool = healers.length ? healers : roster;
    return [...pool].sort(
      (a, b) => (useCountByActor.get(b.actorId) ?? 0) - (useCountByActor.get(a.actorId) ?? 0),
    )[0]!.actorId;
  }, [roster, settledActorId, useCountByActor, analyzingRaid, readyPullIds, replay, linkError]);
  const selectedActorId = defaultActorId ?? settledActorId;
  // Settled during render, so the first commit already draws this player. Analysis can open before
  // the cast counts that rank players: a default nobody sees yet stays open until they load or fail.
  const playerOnScreen = section === 'byPlayer' || (section === 'damage' && dmgMode === 'byPlayer');
  const countsPending = !error && loaded?.partial !== false;
  if (defaultActorId != null && (playerOnScreen || !analyzingRaid || !countsPending)) setSelectedActorId(defaultActorId);

  const selectedMember = useMemo(
    () => roster.find((m) => m.actorId === selectedActorId) ?? null,
    [roster, selectedActorId],
  );

  // Review tools resolve actor ids and pull identity through the data this view already has.
  const reviewPlayers = useMemo(() => {
    const m = new Map<number, PlayerInfo>();
    for (const a of report.actors)
      if (a.type === 'Player') m.set(a.id, { name: a.name, class: a.subType, spec: a.spec });
    for (const r of roster) {
      const prev = m.get(r.actorId);
      m.set(r.actorId, { name: r.name, class: r.class ?? prev?.class, spec: r.spec ?? prev?.spec });
    }
    return m;
  }, [report.actors, roster]);
  const reviewAbilityIcons = useMemo(
    () => new Map(report.abilities.flatMap((a) => (a.icon ? [[a.gameID, a.icon] as const] : []))),
    [report.abilities],
  );
  const reviewPullInfo = useMemo(
    () => new Map<number, PullInfo>((timeline?.pulls ?? []).map((p) => [p.pullId, p])),
    [timeline],
  );

  // A route can arrive on mount or via browser history. Do not replace its URL with the
  // previous render's selection during replay, or request defaults before an explicit selection.
  useLayoutEffect(() => {
    if (!replay) return;
    // A live upload may still supply a missing player or pull. Until then only an
    // explicit recovery action can replace that link with the fallback selection.
    if (!linkError) setAppliedSeq(replay.seq);
    if (replay.section) setSection(replay.section);
    if (replay.actorId != null) setSelectedActorId(linkError ? null : replay.actorId);
    if (replay.pullId != null) setSelectedPullId(replay.pullId);
    if (replay.section === 'deaths') setDeathPlayer(linkError ? null : replay.actorId ?? null);
    if (replay.deathKey && !linkError) openDeathKey(replay.deathKey);
    else if (selectedDeathKey) closeDeath();
    if (replay.section === 'damage') {
      setDmgMode(replay.actorId != null && !linkError ? 'byPlayer' : 'byPull');
      if (linkError) setSelectedPullId(null);
      if (replay.abilityIds) setSelectedDmg(new Set(replay.abilityIds));
      else resetDamageDefaults();
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps -- apply a waiting link when its target appears
  }, [replay, linkError]);

  // Replace ordinary selection changes. Drilling into a death or across timelines pushes a step.
  useEffect(() => {
    if (!onRouteSync || replay) return;
    if (section === 'deaths') {
      onRouteSync({ section, actorId: deathPlayer ?? undefined, deathKey: selectedDeathKey ?? undefined }, 'replace');
    } else if (section === 'damage') {
      const lens = dmgMode === 'byPlayer' ? { actorId: selectedActorId ?? undefined } : { pullId };
      // No selection yet means the defaults are loading. An explicit empty filter means no marks.
      const abilityIds = selectionReady ? [...selectedDmg] : undefined;
      onRouteSync({ section, ...lens, abilityIds }, 'replace');
    } else if (section === 'byPlayer' && selectedActorId != null) {
      onRouteSync({ section, actorId: selectedActorId }, 'replace');
    } else if (section === 'byPull') {
      onRouteSync({ section, pullId }, 'replace');
    } else {
      onRouteSync({}, 'replace');
    }
  }, [onRouteSync, replay, section, selectedActorId, pullId, deathPlayer, selectedDeathKey,
      dmgMode, selectedDmg, selectionReady]);

  function selectDeath(d: DeathReport) {
    openDeath(d);
    onRouteSync?.({ section: 'deaths', actorId: deathPlayer ?? undefined, deathKey: d.key },
      selectedDeathKey ? 'replace' : 'push');
  }

  function dismissDeath() {
    if (section === 'deaths' && onReturnToDeaths?.()) return;
    closeDeath();
  }

  /** A player jump must keep its originating pull visible, even after an earlier phase comparison. */
  function openPlayerView(actorId: number, pull: TimelinePull | PullDamageTimeline, target: 'damage' | 'byPlayer') {
    closeDeath();
    setAlignPhase((key) => key && phaseOptions([pull]).some((phase) => phase.key === key) ? key : null);
    setSelectedActorId(actorId);
    if (target === 'damage') {
      setDmgMode('byPlayer');
      onRouteSync?.({ section: 'damage', actorId, abilityIds: [...selectedDmg] }, 'push');
    } else {
      setSection('byPlayer');
      onRouteSync?.({ section: 'byPlayer', actorId }, 'push');
    }
  }

  // The review index decides whether the section is listed at all, so it loads with the view (only
  // for encounters with registered tools). The waves window is lazy: fetched on entry, per pull.
  useEffect(() => {
    void loadReviewIndex(false);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const reviewAvailable = reviewDef != null && reviewIndex != null && reviewIndex.tools.includes('waves');
  const reviewPullId = timeline?.pulls[selectedPullIdx]?.pullId ?? reviewIndex?.pulls[0]?.pullId ?? null;
  // Windows load lazily inside the Review section (per tool, pull and incident).
  const fetchReviewWindow = useCallback<FetchReviewWindow>(
    (pullId, tool, opts) => api.reviewWindow(report.code, encounter, pullId, tool, opts),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [report.code, encounter.encounterID, encounter.difficulty],
  );

  // Never strand the view on an unlisted section.
  useEffect(() => {
    if (section === 'review' && !reviewAvailable) setSection('byPull');
  }, [section, reviewAvailable]);

  // Click anywhere that isn't an ability icon / lane label / the context menu → clear the
  // shift-selection (standard "click empty space to deselect"). Only active while a selection
  // exists; shift-clicking an icon keeps it (the target is inside .ph-ability/.tl-cast).
  // Sheets and the batch action bar are chrome, not empty space: a tap inside them (e.g. the
  // long-press menu's "Select for batch", which CREATES the selection) must not clear it.
  useEffect(() => {
    if (selectedAbilities.size === 0) return;
    const onDocClick = (e: MouseEvent) => {
      const t = e.target as HTMLElement | null;
      if (t?.closest('.tl-cast, .ph-ability, .ph-inline-head, .ph-classgroup-label, .ctxmenu, .ctxmenu-backdrop, .sheet, .filter-batch')) return;
      setSelectedAbilities(new Set());
    };
    document.addEventListener('click', onDocClick);
    return () => document.removeEventListener('click', onDocClick);
  }, [selectedAbilities.size]);

  const playerAbilities = useMemo<TrackedAbility[]>(() => {
    if (!timeline || selectedActorId == null) return [];
    const taxById = new Map(taxonomy.map((a) => [a.id, a]));
    const map = new Map<number, TrackedAbility>();
    const cls = selectedMember?.class;
    const spc = selectedMember?.spec;
    // The ability's effective category for this player, honoring a per-spec override (#26: e.g.
    // Divine Toll is a healer CD for Holy) then a per-class override (#30: Healthstone is a
    // defensive for Warlocks, a consumable for everyone else).
    const effCat = (base: AbilityCategory, def?: AbilityDef): AbilityCategory =>
      (spc && def?.specCategory?.[spc]) || (cls && def?.classCategory?.[cls]) || base;
    // An ability the taxonomy hides from this spec (e.g. an interrupt excluded from a healer spec)
    // is dropped even if it was cast, so the section truly disappears for that spec.
    const excludedForSpec = (def?: AbilityDef): boolean =>
      !!(def?.excludeSpecs && spc && def.excludeSpecs.includes(spc));
    // Hero-talent gate for the uncast-kit overlay (#35): an ability tagged with a `heroSpec` is shown
    // only if this player's detected hero spec matches. When the player's hero spec is unknown (older
    // logs without WCL talent data) the gate is skipped, so the class/spec rules approximate it. Cast
    // abilities always show regardless — pressing one proves the tree.
    const heroSpc = selectedMember?.heroSpec;
    const heroOk = (def?: AbilityDef): boolean => !def?.heroSpec || !heroSpc || def.heroSpec === heroSpc;

    for (const pull of timeline.pulls) {
      const pl = pull.players.find((p) => p.actorId === selectedActorId);
      if (!pl) continue;
      for (const u of pl.uses) {
        if (map.has(u.abilityId)) continue;
        const def = taxById.get(u.abilityId);
        if (excludedForSpec(def)) continue;
        const category = effCat(u.category, def);
        map.set(u.abilityId, {
          abilityId: u.abilityId,
          abilityName: u.abilityName,
          category,
          lane: CATEGORY_TO_LANE[category],
          // Consumables fold many variant icons under one entry — the filter shows the canonical
          // representative icon, not whichever variant happened to be cast (markers keep the variant).
          icon: def?.category === 'consumable' && def.icon ? def.icon : u.icon,
          used: true,
        });
      }
    }
    // Overlay the rest of this class's tracked kit (not cast this encounter), flagged `used: false`.
    // The "Full kit" toggle (#29) decides whether these reach the filter; they carry no timeline
    // markers either way. Class-less consumables + shared defensives (Healthstone, health/power pots)
    // overlay onto every player (#26/#30); their effective category may shift per class (e.g.
    // Healthstone is a Warlock defensive).
    for (const a of taxonomy) {
      if (map.has(a.id)) continue;
      const shared =
        !a.class &&
        (a.category === 'defensive_personal' ||
          a.category === 'immunity' ||
          a.category === 'consumable');
      const classMatch =
        !!cls && a.class === cls && (!a.spec || a.spec === spc) && !excludedForSpec(a);
      if (!classMatch && !shared) continue;
      if (!heroOk(a)) continue; // hero-tree ability the player doesn't run (when hero spec is known)
      const category = effCat(a.category, a);
      map.set(a.id, {
        abilityId: a.id,
        abilityName: a.name,
        category,
        lane: CATEGORY_TO_LANE[category],
        icon: a.icon,
        used: false,
      });
    }
    return [...map.values()].sort(
      (a, b) => a.lane.localeCompare(b.lane) || a.abilityName.localeCompare(b.abilityName),
    );
  }, [timeline, selectedActorId, selectedMember, taxonomy]);

  // What the filter actually lists: only abilities actually cast this encounter.
  const visiblePlayerAbilities = useMemo(
    () => playerAbilities.filter((a) => a.used !== false),
    [playerAbilities],
  );

  // Apply the active category tab each time a new player is selected (after the kit is loaded, so
  // the new player's ability ids derive a fresh hidden set). The tab is the sticky choice (#user):
  // seeded once from the first player's role, then carried across players. Re-runs only on player
  // change (the `defaultedFor` guard), so per-ability filter toggles within a player aren't
  // disturbed. Falls back to the first category the player has when the sticky one is empty for them.
  // Set during render, so no commit draws a player through an empty or a previous player's filter.
  if (taxReady && selectedActorId != null && playerAbilities.length > 0 && defaultedFor !== selectedActorId) {
    setDefaultedFor(selectedActorId);
    const wanted = activePlayerTab ?? defaultTabForRole(selectedMember?.role);
    const present = new Set(playerAbilities.map((a) => a.lane));
    const tab =
      PULL_TABS.find((t) => t.key === wanted && t.lanes.some((l) => present.has(l)))?.key ??
      PULL_TABS.find((t) => t.lanes.some((l) => present.has(l)))?.key ??
      wanted;
    selectPlayerTab(tab);
  }

  // Publish the sticky filter chrome's height to --tl-axis-top so the sticky timeline ruler pins
  // just below it. On touch tiers the collapsed .filter-bar is the sticky element (the full header
  // lives in a sheet, portaled out of .main); on desktop it's the .player-header. 0 when there's
  // neither (deaths, or a phone view whose opener lives in the rail strip), so the ruler pins to
  // the top there. `selectedAbilities` is a dep because starting/clearing a batch selection is what
  // mounts/unmounts the bar on phone (it only renders to host tabs or batch actions).
  useLayoutEffect(() => {
    const main = mainRef.current;
    if (!main) return;
    const header = main.querySelector('.player-header, .filter-bar') as HTMLElement | null;
    if (!header) {
      // No sticky header — pin flush to the top, cancelling .main's 8px padding.
      main.style.setProperty('--tl-axis-top', '-8px');
      return;
    }
    const apply = () => main.style.setProperty('--tl-axis-top', `${header.offsetHeight}px`);
    apply();
    const ro = new ResizeObserver(apply);
    ro.observe(header);
    return () => ro.disconnect();
  }, [section, selectedActorId, playerAbilities, tier, selectedAbilities]);

  // The preview already reserves every row. Bring the newest ready row into view once,
  // leaving the scroll position alone when history arrives or the player changes.
  const previewPositioned = useRef(false);
  useLayoutEffect(() => {
    if (!readyPullIds || previewPositioned.current || section !== 'byPlayer' || !selectedMember) return;
    const main = mainRef.current;
    const row = main?.querySelector(`[data-timeline-row="${readyPullIds.at(-1)}"]`);
    if (!main || !row) return;
    const rect = row.getBoundingClientRect();
    const overflow = rect.bottom - main.getBoundingClientRect().bottom;
    if (overflow > 0) main.scrollTop += overflow + rect.height;
    previewPositioned.current = true;
  }, [readyPullIds, section, selectedMember]);

  const comparison = useMemo(
    () => comparePulls(timeline?.pulls ?? [], isDungeon ? null : selectedActorId, alignPhase),
    [timeline, selectedActorId, isDungeon, alignPhase],
  );
  const { alignment, options: alignOptions, maxMs } = comparison;

  // Boss-mechanic ids across the encounter. Boss-ability customization (the old BossAbilityBar
  // filter, comments.md #11) is paused — the boss row always shows every mechanic. This set only
  // routes right-clicks on boss casts away from the ally filter ops, so an "isolate" on a boss
  // cast can't wipe the ally filter.
  const bossAbilityIds = useMemo(() => {
    const ids = new Set<number>();
    for (const pull of timeline?.pulls ?? []) for (const u of pull.bossUses) ids.add(u.abilityId);
    return ids;
  }, [timeline]);

  const rows: TimelineRow[] = useMemo(() => {
    if (!timeline) return [];
    const hide = section === 'byPull' ? hiddenPullAbilities : hiddenAbilities;
    const pass = (u: CooldownUse) => !hide.has(u.abilityId);

    // Dungeon runs (SPEC-MPLUS §6): every segment is a marquee band — green for bosses, a
    // neutral wash for trash packs — so each pull's span (and the downtime between pulls)
    // reads at a glance. M+ has no phases; segments own the whole structural channel.
    const segBands = (pull: TimelinePull): TimelineBand[] =>
      (pull.segments ?? []).map((s) => ({
        key: s.id,
        name: s.name,
        startMs: s.startMs,
        endMs: s.endMs,
        active: s.id === focusSegId,
        trash: !s.boss,
        enemies: s.enemies,
      }));

    if (section === 'byPull') {
      const pull = timeline.pulls[selectedPullIdx];
      if (!pull) return [];
      const pending = readyPullIds && !readyPullIds.includes(pull.pullId);
      const bands = isDungeon ? segBands(pull) : undefined;
      const phases = isDungeon ? undefined : pull.phases;
      const playerRows: TimelineRow[] = [...pull.players]
        .sort(
          (a, b) =>
            (ROLE_ORDER[a.role ?? 'dps'] - ROLE_ORDER[b.role ?? 'dps']) ||
            classOrder(a.class).localeCompare(classOrder(b.class)) ||
            (a.spec ?? '').localeCompare(b.spec ?? '') ||
            a.name.localeCompare(b.name),
        )
        .map((p) => ({
          id: p.actorId,
          pending,
          group: ROLE_LABEL[p.role ?? 'dps'],
          labelMain: (
            <span className="row-player">
              <SpellIcon slug={playerIconSlug(p.class, p.spec)} size={ICON.xs} title={p.class} fallbackColor={classColor(p.class)} />
              <span style={{ color: classColor(p.class) }}>{p.name}</span>
            </span>
          ),
          durationMs: pull.durationMs,
          uses: p.uses.filter(pass),
          deaths: p.deaths,
          phases,
          bands,
          onLabelClick: () => openPlayerView(p.actorId, pull, 'byPlayer'),
        }));
      if (isDungeon) {
        // The enemy row is always on for a run (the M+ analog of the raid boss row): each
        // segment contributes its boss/lieutenant (namesake) casts clipped to its own window,
        // so lieutenant mechanics read across the whole run without focusing pack by pack.
        // Focusing a segment scopes the row to just that segment (and names it). Sticky so it
        // pins under the ruler like the raid boss row.
        const segs = pull.segments ?? [];
        const focused = segs.find((s) => s.id === focusSegId) ?? null;
        const seen = new Set<string>();
        const uses: CooldownUse[] = [];
        for (const s of focused ? [focused] : segs) {
          if (!s.enemyActorIds.length) continue;
          const enemySet = new Set(s.enemyActorIds);
          for (const u of pull.bossUses) {
            if (!enemySet.has(u.actorId)) continue;
            if (u.offsetMs < s.startMs - SEG_GRACE_MS || u.offsetMs > s.endMs + SEG_GRACE_MS) continue;
            const k = useKey(u);
            if (seen.has(k)) continue; // segment-window grace zones can overlap a neighbor
            seen.add(k);
            uses.push(u);
          }
        }
        uses.sort((a, b) => a.offsetMs - b.offsetMs);
        // Focused: keep the row even when empty ("this pack cast nothing tracked" is signal).
        // Unfocused: only when there is something to show.
        if (focused ? focused.enemyActorIds.length && pull.bossUses.length : uses.length) {
          const enemyRow: TimelineRow = {
            id: 'enemies',
            sticky: true,
            labelMain: (
              <span className="row-player">
                {focused?.boss && <BossIcon encounterID={focused.encounterID} name={focused.name} size={ICON.xs} />}
                <span>{focused ? focused.name : 'Enemies'}</span>
              </span>
            ),
            durationMs: pull.durationMs,
            uses,
            phases,
            bands,
          };
          return [enemyRow, ...playerRows];
        }
        return playerRows;
      }
      return withBoss(playerRows, [pull], encounterID, timeline.encounterName, undefined, preview);
    }

    const pulls = comparison.visible;
    const playerRows: TimelineRow[] = pulls.map((pull) => {
      const player = pull.players.find((p) => p.actorId === selectedActorId);
      const ks = pull.keystone;
      const col = ks ? keystoneResultColor(ks.result) : bossPctColor(progressPct(pull), pull.kill);
      const maxPhase = pull.phases.length ? pull.phases[pull.phases.length - 1]!.name : 'P1';
      const projected = alignedRow(pull, alignment, (player?.uses ?? []).filter(pass), player?.deaths);
      return {
        id: pull.pullId,
        pending: readyPullIds && !readyPullIds.includes(pull.pullId),
        labelMain: (
          <span className="pull-head">
            <span className="pull-num">#{pull.pullNumber}</span>
            <span className="pull-pct" style={{ color: col }}>
              {ks ? `+${ks.level}` : pullPct(pull.kill, healthPct(pull))}
            </span>
          </span>
        ),
        labelSub: (
          <span className="pull-meta">
            {mmss(pull.durationMs)} · {ks ? keystoneResultLabel(ks.result, ks.bonus) : maxPhase}
          </span>
        ),
        ...projected,
        phases: isDungeon ? undefined : projected.phases,
        bands: isDungeon ? segBands(pull) : undefined,
        accent: pull.kill ? COLOR.green : undefined,
      };
    });
    // Dungeon runs carry their mechanics context in the segment bands themselves; the raid boss
    // reference row (whitelist-driven) doesn't apply.
    if (isDungeon) return playerRows;
    return withBoss(playerRows, pulls, encounterID, timeline.encounterName, alignment, preview);
  }, [timeline, readyPullIds, preview, section, selectedPullIdx, selectedActorId, hiddenAbilities, hiddenPullAbilities, encounterID, tier, comparison, alignment, isDungeon, focusSegId]);

  const selectedPull = timeline?.pulls[selectedPullIdx] ?? null;
  const axisMax =
    section === 'byPull' ? (selectedPull?.durationMs ?? maxMs) : (alignment?.maxMs ?? maxMs);

  // Dungeon segment focus (SPEC-MPLUS §6): the selected run's segments feed the rail list and
  // the labeled axis bands; focusing one zooms the timeline and mounts its enemy cast row.
  const runSegments = isDungeon ? (selectedPull?.segments ?? []) : [];
  const focusedSeg = runSegments.find((s) => s.id === focusSegId) ?? null;
  const axisBands: TimelineBand[] | undefined =
    isDungeon && section === 'byPull' && runSegments.length
      ? runSegments.map((s) => ({
          key: s.id,
          name: s.name,
          startMs: s.startMs,
          endMs: s.endMs,
          active: s.id === focusSegId,
          trash: !s.boss,
          enemies: s.enemies,
        }))
      : undefined;
  const focusWindow =
    section === 'byPull' && focusedSeg ? { startMs: focusedSeg.startMs, endMs: focusedSeg.endMs } : null;
  const toggleFocusSeg = (key: string | number) =>
    setFocusSegId((prev) => (prev === Number(key) ? null : Number(key)));
  // Aligned mode labels the shared anchor in the ruler (the per-row green phase lines all meet it).
  const alignedAxisPhase = alignment ? [alignment.anchor] : undefined;
  const axisPhases = section === 'byPull' ? selectedPull?.phases : alignedAxisPhase;

  // ---- M3.1 damage-taken derived ------------------------------------------
  function toggleMechanic(abilityId: number) {
    setSelectedDmg((prev) => {
      const next = new Set([...prev].filter((id) => !unlistedDmg.includes(id)));
      next.has(abilityId) ? next.delete(abilityId) : next.add(abilityId);
      return next;
    });
  }

  // The report can already name a new pull while the damage response still covers the old pulls.
  const damageSelectedPull = damageTimeline?.pulls.find((pull) => pull.pullId === pullId);
  const damageComparison = useMemo(
    () => comparePulls(damageTimeline?.pulls ?? [], selectedActorId, alignPhase),
    [damageTimeline, selectedActorId, alignPhase],
  );
  const { alignment: dmgAlignment, options: dmgAlignOptions } = damageComparison;
  const damageReady = hasSelectionData && (dmgMode === 'byPull' ? !!damageSelectedPull : damageComparison.attended > 0);
  const damagePending = damageLoading && !damageReady;
  const damageAxisMax = dmgMode === 'byPull' ? (damageSelectedPull?.durationMs ?? 1) : damageComparison.maxMs;
  const damageAxisPhases = dmgMode === 'byPull' ? damageSelectedPull?.phases
    : dmgAlignment ? [dmgAlignment.anchor] : undefined;

  // Rows for the damage timeline: by pull (rows = players of the selected pull) or by player (rows =
  // pulls for the selected player). Marks are filtered to the selected mechanics; the boss-cast row,
  // phases, and deaths are reused exactly like the cooldown timeline.
  const damageRows: TimelineRow[] = useMemo(() => {
    if (!damageTimeline) return [];
    const markPass = (m: DamageTakenMark) => selectedDmg.has(m.abilityId);

    if (dmgMode === 'byPull') {
      const pull = damageSelectedPull;
      if (!pull) return [];
      const playerRows: TimelineRow[] = [...pull.players]
        .sort(
          (a, b) =>
            ((a.role ? ROLE_ORDER[a.role] : 3) - (b.role ? ROLE_ORDER[b.role] : 3)) ||
            classOrder(a.class).localeCompare(classOrder(b.class)) ||
            (a.spec ?? '').localeCompare(b.spec ?? '') ||
            a.name.localeCompare(b.name),
        )
        .map((p) => ({
          id: p.actorId,
          pending: unreadPulls.has(pull.pullId),
          group: p.role ? ROLE_LABEL[p.role] : 'Role unknown',
          labelMain: (
            <span className="row-player">
              <SpellIcon slug={playerIconSlug(p.class, p.spec)} size={ICON.xs} title={p.class} fallbackColor={classColor(p.class)} />
              <span style={{ color: classColor(p.class) }}>{p.name}</span>
            </span>
          ),
          durationMs: pull.durationMs,
          uses: p.marks.filter(markPass),
          deaths: p.deaths,
          phases: pull.phases,
          onLabelClick: () => openPlayerView(p.actorId, pull, 'damage'),
        }));
      return withBoss(playerRows, [pull], encounterID, damageTimeline.encounterName);
    }

    if (selectedActorId == null) return [];
    const pulls = damageComparison.visible;
    const playerRows: TimelineRow[] = pulls.map((pull) => {
      const player = pull.players.find((p) => p.actorId === selectedActorId);
      const col = bossPctColor(progressPct(pull), pull.kill);
      const maxPhase = pull.phases.length ? pull.phases[pull.phases.length - 1]!.name : 'P1';
      return {
        id: pull.pullId,
        pending: unreadPulls.has(pull.pullId),
        labelMain: (
          <span className="pull-head">
            <span className="pull-num">#{pull.pullNumber}</span>
            <span className="pull-pct" style={{ color: col }}>
              {pullPct(pull.kill, healthPct(pull))}
            </span>
          </span>
        ),
        labelSub: (
          <span className="pull-meta">
            {mmss(pull.durationMs)} · {maxPhase}
          </span>
        ),
        ...alignedRow(pull, dmgAlignment, (player?.marks ?? []).filter(markPass), player?.deaths),
        labelTitle: `View pull ${pull.pullNumber}`,
        onLabelClick: () => {
          closeDeath();
          setSelectedPullId(pull.pullId);
          setDmgMode('byPull');
          onRouteSync?.({ section: 'damage', pullId: pull.pullId, abilityIds: [...selectedDmg] }, 'push');
        },
        accent: pull.kill ? COLOR.green : undefined,
      };
    });
    return withBoss(playerRows, pulls, encounterID, damageTimeline.encounterName, dmgAlignment);
  }, [damageTimeline, unreadPulls, dmgMode, damageSelectedPull, selectedActorId, selectedDmg, encounterID, tier, dmgAlignment, damageComparison, onRouteSync, closeDeath]);

  // Distinct abilities cast in the selected pull (the by-pull spell-selection filter).
  const pullAbilities = useMemo<TrackedAbility[]>(() => {
    if (!selectedPull) return [];
    const taxById = new Map(taxonomy.map((a) => [a.id, a]));
    const map = new Map<number, TrackedAbility>();
    // Abilities actually cast this pull (used). Class/spec come from the taxonomy (casts don't
    // carry them) so the expanded filter can group them by class like the overlaid kit.
    for (const p of selectedPull.players) {
      for (const u of p.uses) {
        if (!map.has(u.abilityId)) {
          const def = taxById.get(u.abilityId);
          map.set(u.abilityId, {
            abilityId: u.abilityId,
            abilityName: u.abilityName,
            category: u.category,
            lane: u.lane,
            // Folded consumables show the canonical filter icon, not the variant that was cast.
            icon: def?.category === 'consumable' && def.icon ? def.icon : u.icon,
            used: true,
            class: def?.class,
            spec: def?.spec,
          });
        }
      }
    }
    // Overlay the ENTIRE tracked taxonomy — every class and spec, even ones not on this raid's roster
    // (#39 follow-up: the by-pull CD filter is a complete reference, not a roster mirror). All flagged
    // `used: false`, so they surface only when "Full kit" (#29) is on; an absent class simply has no
    // casts (no timeline markers) — it's just available to toggle. The spec breakdown in SpellFilter
    // splits each class's abilities into its specs, so no roster/spec gating is applied here.
    for (const a of taxonomy) {
      if (map.has(a.id)) continue;
      // Class-less consumables + shared defensives overlay for everyone (#26/#30); other class-less
      // entries aren't tied to a player kit, so skip them.
      if (!a.class) {
        if (
          a.category !== 'defensive_personal' &&
          a.category !== 'immunity' &&
          a.category !== 'consumable'
        )
          continue;
        map.set(a.id, {
          abilityId: a.id,
          abilityName: a.name,
          category: a.category,
          lane: CATEGORY_TO_LANE[a.category],
          icon: a.icon,
          used: false,
        });
        continue;
      }
      map.set(a.id, {
        abilityId: a.id,
        abilityName: a.name,
        category: a.category,
        lane: CATEGORY_TO_LANE[a.category],
        icon: a.icon,
        used: false,
        class: a.class,
        spec: a.spec,
      });
    }
    return [...map.values()].sort(
      (a, b) => a.lane.localeCompare(b.lane) || a.abilityName.localeCompare(b.abilityName),
    );
  }, [selectedPull, taxonomy]);

  const visiblePullAbilities = useMemo(
    () => pullAbilities.filter((a) => a.used !== false),
    [pullAbilities],
  );

  // By-pull default: open on the Defensives tab (the raid-wide read most analysts want first),
  // falling back to Cooldowns (Healer + DPS CDs) then whatever tab has casts. Seeded once when the
  // kit is known.
  if (taxReady && pullAbilities.length > 0 && !pullDefaulted) {
    setPullDefaulted(true);
    const present = new Set(pullAbilities.map((a) => a.lane));
    const tab: PullTab = present.has('defensive')
      ? 'defensive'
      : present.has('healer') || present.has('offensive')
        ? 'cooldowns'
        : (PULL_TABS.find((t) => t.lanes.some((l) => present.has(l)))?.key ?? 'defensive');
    selectPullTab(tab);
  }

  /** Pick the active by-pull category tab: show that tab's lane(s), hide every other (single-select).
   *  Entering a multi-lane tab (Cooldowns, Externals & DR, Misc) shows all its lanes — the group
   *  markers in the filter then narrow within. Default-hidden categories (rotational filler) start
   *  off even inside their own tab; their group still lists them dimmed, one click from visible. */
  function selectPullTab(tab: PullTab) {
    setActivePullTab(tab);
    const lanes = PULL_TABS.find((t) => t.key === tab)?.lanes ?? [];
    const hidden = new Set<number>();
    for (const a of pullAbilities)
      if (!lanes.includes(a.lane) || DEFAULT_HIDDEN_CATEGORIES.has(a.category)) hidden.add(a.abilityId);
    setHiddenPullAbilities(hidden);
  }

  /** Seed the by-player view on the picked category alone: show its lane(s) of the selected
   *  player's kit, hide every other. Only the per-player default runs this (one category visible
   *  to start). After that, the kit strip's group labels bulk show/hide categories independently
   *  (Lorrgs-style, no tab strip — #user: one player's kit fits whole; the single-select
   *  categorization stays a by-pull behavior). */
  function selectPlayerTab(tab: PullTab) {
    setActivePlayerTab(tab);
    const lanes = PULL_TABS.find((t) => t.key === tab)?.lanes ?? [];
    const hidden = new Set<number>();
    for (const a of playerAbilities)
      if (!lanes.includes(a.lane) || DEFAULT_HIDDEN_CATEGORIES.has(a.category)) hidden.add(a.abilityId);
    setHiddenAbilities(hidden);
  }

  // ---- Filter handlers (per-ability; lanes toggle a whole group) ----------
  // The by-pull view owns its own hidden set; route every filter op to the active section's set so
  // toggling in one view never disturbs the other.
  const setActiveHidden = section === 'byPull' ? setHiddenPullAbilities : setHiddenAbilities;
  function toggleAbility(abilityId: number) {
    setActiveHidden((prev) => {
      const next = new Set(prev);
      next.has(abilityId) ? next.delete(abilityId) : next.add(abilityId);
      return next;
    });
  }
  function toggleLane(abilityIds: number[], makeVisible: boolean) {
    setActiveHidden((prev) => {
      const next = new Set(prev);
      for (const id of abilityIds) (makeVisible ? next.delete(id) : next.add(id));
      return next;
    });
  }

  // The set of abilities the active section's filter can act on (for "isolate").
  const scopeAbilityIds = useMemo(
    () => (section === 'byPull' ? pullAbilities : playerAbilities).map((a) => a.abilityId),
    [section, pullAbilities, playerAbilities],
  );

  // ---- Right-click filter ops + shift multi-select ------------------------
  function toggleAbilitySelect(abilityId: number) {
    setSelectedAbilities((prev) => {
      const next = new Set(prev);
      next.has(abilityId) ? next.delete(abilityId) : next.add(abilityId);
      return next;
    });
  }
  /** Show only `ids` (hide the rest of the current scope). */
  function isolateAbilities(ids: number[]) {
    const keep = new Set(ids);
    setActiveHidden(new Set(scopeAbilityIds.filter((id) => !keep.has(id))));
  }
  function filterOutAbilities(ids: number[]) {
    setActiveHidden((prev) => {
      const next = new Set(prev);
      for (const id of ids) next.add(id);
      return next;
    });
  }

  // Right-click an ability: boss casts are ignored (boss-ability customization is paused; an ally
  // isolate from a boss id would wipe the ally filter). Ally acts on the whole shift-selection if
  // the clicked one is part of it.
  function openAbilityMenu(abilityId: number, name: string, x: number, y: number) {
    if (bossAbilityIds.has(abilityId)) return;
    const targets =
      selectedAbilities.has(abilityId) && selectedAbilities.size > 1
        ? [...selectedAbilities]
        : [abilityId];
    setAbilityMenu({ x, y, targets, title: targets.length > 1 ? `${targets.length} abilities` : name });
  }
  function openLaneMenu(ids: number[], label: string, x: number, y: number) {
    setAbilityMenu({ x, y, targets: ids, title: label });
  }
  const abilityMenuItems: MenuItem[] = useMemo(() => {
    if (!abilityMenu) return [];
    const t = abilityMenu.targets;
    const n = t.length;
    const items: MenuItem[] = [
      {
        label: n > 1 ? `Show only these ${n}` : 'Show only this',
        onClick: () => isolateAbilities(t),
      },
      {
        label: n > 1 ? `Hide these ${n}` : 'Hide this',
        onClick: () => filterOutAbilities(t),
      },
    ];
    // Touch multi-select entry point (RESPONSIVE.md #4.6): long-press → "Select for batch" starts
    // selection mode; while it's active, plain taps toggle membership and the filter bar carries
    // the batch actions. (Fine pointers shift-click instead.)
    if (pointerKind === 'coarse')
      items.push({
        label: n > 1 ? `Select these ${n} for batch` : 'Select for batch',
        onClick: () => {
          for (const id of t) toggleAbilitySelect(id);
        },
      });
    if (selectedAbilities.size > 0)
      items.push({ label: `Clear selection (${selectedAbilities.size})`, onClick: () => setSelectedAbilities(new Set()) });
    return items;
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [abilityMenu, hiddenAbilities, selectedAbilities, scopeAbilityIds, pointerKind]);

  // Keep unresolved link IDs in the URL and warning, out of the picker and hit counts.
  const listedDmg = unlistedDmg.length
    ? new Set([...selectedDmg].filter((id) => !unlistedDmg.includes(id)))
    : selectedDmg;
  const damagePicker = (
    <DamageMechanicBar
      mechanics={mechanics}
      selected={listedDmg}
      onToggle={toggleMechanic}
      onSelectOnly={(ids) => setSelectedDmg(new Set(ids))}
    />
  );
  const damageSummary = (
    <DamageSummary
      mechanics={mechanics}
      selected={listedDmg}
      rows={damageRows}
      byPlayer={dmgMode === 'byPlayer'}
      ready={damageReady}
    />
  );

  // A death skull on the cooldown timeline opens the same M2 detail drawer. The row id identifies
  // the pull (across-pulls) or the player (by-pull); the other comes from the current selection.
  function onTimelineDeathClick(rowId: string | number, offsetMs: number) {
    setComparedDeath(undefined);
    // The row id is a player id in the by-pull layouts (the pull is the selection) and a pull id in
    // the by-player layouts (the player is the selection) — same for cooldowns and damage-taken.
    const perPlayerRow = section === 'byPlayer' || (section === 'damage' && dmgMode === 'byPlayer');
    if (perPlayerRow) {
      if (selectedActorId == null) return;
      openDeathKey(`${rowId}:${selectedActorId}:${offsetMs}`);
    } else {
      const pull = section === 'damage' ? damageSelectedPull : selectedPull;
      if (pull) openDeathKey(`${pull.pullId}:${rowId}:${offsetMs}`);
    }
  }

  const relatedDeaths = useMemo(() => {
    const abilityId = deathDetail?.killingBlow?.abilityId;
    if (abilityId == null) return [];
    return deaths?.deaths.filter((d) =>
      d.actorId === deathDetail?.actorId && d.killingBlow?.abilityId === abilityId,
    ) ?? [];
  }, [deaths, deathDetail]);

  function compareDeath(death: DeathReport) {
    if (!death.killingBlow) return;
    closeDeath();
    setComparedDeath({ key: death.key, actorId: death.actorId, abilityId: death.killingBlow.abilityId });
    // A previous phase choice can otherwise hide the fatal pull entirely.
    setAlignPhase(null);
    setSelectedActorId(death.actorId);
    setSelectedDmg(new Set([death.killingBlow.abilityId]));
    setSelectedPullId(death.pullId);
    setDmgMode('byPlayer');
    setSection('damage');
    onRouteSync?.({ section: 'damage', actorId: death.actorId, abilityIds: [death.killingBlow.abilityId] }, 'push');
  }

  function changeDamageMode(next: DamageMode) {
    if (next === dmgMode) return;
    closeDeath();
    setDmgMode(next);
  }

  const difficulty = group?.difficulty;
  const refreshBusy = refreshing || deathsRefreshing || (section === 'damage' && damageRefreshing);

  // ---- Layout shell inputs (RESPONSIVE.md #2) ------------------------------
  /** Route section switches (the nav slot); entering Deaths seeds its player filter. */
  function selectSection(key: string) {
    const next = key as Section;
    leaveMissingLink();
    if (next === section) return;
    closeDeath();
    setSelectedUse(null);
    if (next === 'deaths') {
      const viewingPlayer = section === 'byPlayer' || (section === 'damage' && dmgMode === 'byPlayer');
      setDeathPlayer(viewingPlayer ? selectedActorId : null);
    }
    // Only choose a default for someone who has not selected a fight. Another view can
    // already know a pull that this preview does not contain.
    if (next === 'byPull' && section === 'byPlayer' && selectedPullId == null &&
        readyPullIds?.length && !readyPullIds.includes(pullId ?? -1)) {
      setSelectedPullId(readyPullIds.at(-1));
    }
    setSection(next);
  }

  const sections: SectionDef[] = [
    { key: 'byPull', label: isDungeon ? 'Run' : 'Pull', icon: SECTION_GLYPHS.byPull },
    { key: 'byPlayer', label: 'Player', icon: SECTION_GLYPHS.byPlayer },
    ...(reviewAvailable ? [{ key: 'review', label: 'Review', icon: SECTION_GLYPHS.review }] : []),
    ...(showAnalysis
      ? [
          { key: 'deaths', label: 'Deaths', icon: SECTION_GLYPHS.deaths },
          { key: 'damage', label: 'Damage taken', short: 'Damage', icon: SECTION_GLYPHS.damage },
        ]
      : []),
  ];

  // The rail is the selector for the active section: a pull list for the raid-wide by-pull views
  // (cooldowns, damage), the roster for the per-player / deaths views.
  const isPullRail =
    section === 'byPull' || section === 'review' || (section === 'damage' && dmgMode === 'byPull');
  const railPulls = (section === 'damage' ? damageTimeline?.pulls ?? timeline?.pulls : timeline?.pulls) ?? [];
  const railIndex = railPulls.findIndex((pull) => pull.pullId === pullId);
  function setSelectedPullIdx(index: number) {
    const next = railPulls[index];
    if (next) setSelectedPullId(next.pullId);
  }
  const railNode = isPullRail ? (
    <PullSidebar
      pulls={railPulls}
      selectedPullIdx={railIndex}
      onSelect={(index) => {
        leaveMissingLink();
        if (index !== railIndex) closeDeath();
        setSelectedPullIdx(index);
      }}
      // Dungeon by-run rail: the selected run's segments, for jump/focus (SPEC-MPLUS §6).
      segments={isDungeon && section === 'byPull' ? runSegments : undefined}
      focusSegmentId={focusSegId}
      onFocusSegment={setFocusSegId}
    />
  ) : (
    <RosterSidebar
      members={roster}
      raidAnalysis={analyzingRaid}
      // In Deaths the rail selects the list's player filter (with an "Everyone" entry);
      // elsewhere it selects the across-pulls timeline player.
      selectedActorId={section === 'deaths' ? deathPlayer : selectedActorId}
      allOption={section === 'deaths'}
      onSelect={(id) => {
        leaveMissingLink();
        closeDeath();
        if (section === 'deaths') {
          setDeathPlayer(id);
          if (id != null) setSelectedActorId(id); // keep By-player in sync for the next switch
        } else if (id != null) {
          setSelectedActorId(id);
        }
      }}
    />
  );

  // What the touch-tier selector chip shows while the rail sheet is closed.
  const chipPull = railPulls[railIndex];
  const chipKeystone = (chipPull as TimelinePull | null)?.keystone;
  const railSummary = isPullRail ? (
    chipPull ? (
      <span className="pull-head">
        <span className="pull-num">#{chipPull.pullNumber}</span>
        {chipKeystone ? (
          <span className="pull-pct" style={{ color: keystoneResultColor(chipKeystone.result) }}>
            +{chipKeystone.level}
          </span>
        ) : (
          <span className="pull-pct" style={{ color: bossPctColor(progressPct(chipPull), chipPull.kill) }}>
            {pullPct(chipPull.kill, healthPct(chipPull))}
          </span>
        )}
      </span>
    ) : isDungeon ? (
      'Runs'
    ) : (
      'Pulls'
    )
  ) : section === 'deaths' && deathPlayer == null ? (
    <span className="row-player">
      <span className="roster-all-ic" aria-hidden>
        ≡
      </span>
      <span>Everyone</span>
    </span>
  ) : selectedMember ? (
    <span className="row-player">
      <SpellIcon
        slug={playerIconSlug(selectedMember.class, selectedMember.spec)}
        size={ICON.xs}
        title={selectedMember.class}
        fallbackColor={classColor(selectedMember.class)}
      />
      <span style={{ color: classColor(selectedMember.class) }}>{selectedMember.name}</span>
    </span>
  ) : (
    'Roster'
  );

  // Touch tiers never render the PlayerHeader (FilterSlot's barDetail replaces it), so its
  // identity link to the report-wide player summary rides the rail strip instead — beside the
  // roster chip whose player it opens.
  const railAction =
    section === 'byPlayer' && onOpenPlayer && selectedActorId != null && selectedMember ? (
      <button
        type="button"
        className="rail-action"
        onClick={() => onOpenPlayer(selectedActorId)}
        title={`${selectedMember.name} — player summary`}
      >
        Summary ›
      </button>
    ) : undefined;

  // Batch-selection actions for the collapsed filter bar (RESPONSIVE.md #4.4). The selection is
  // filled by shift-click today and by the touch selection mode (M3).
  const filterBatch = {
    count: selectedAbilities.size,
    onIsolate: () => isolateAbilities([...selectedAbilities]),
    onHide: () => filterOutAbilities([...selectedAbilities]),
    onClear: () => setSelectedAbilities(new Set()),
  };

  // Compact category strips for the collapsed bars: switching category is the primary phone action,
  // so it stays reachable without opening the sheet (RESPONSIVE.md #4.4). Same state and handler as
  // the strip SpellFilter renders in the sheet; the bar variant collapses inactive tabs to icon-only
  // so the strip holds a single row.
  const pullTabStrip = (
    <CategoryTabs
      abilities={visiblePullAbilities}
      active={activePullTab}
      onSelect={selectPullTab}
      className="filter-bar-tabs"
    />
  );
  // The by-player view has no tab strip: its kit strip's group labels carry category toggling
  // (Lorrgs-style, #user: no redundant double labeling), so its filter bar hosts only the kit.

  // Hidden abilities within the ACTIVE tab only (the other tabs' lanes are hidden by the
  // single-select tab mechanism itself, which isn't a user filter). Shown on the by-pull sheet
  // opener so a filter stays visible while the sheet is closed; the by-player bar shows its icons
  // (and their dimmed state) inline, so it needs no count.
  const hiddenInTab = (tab: PullTab, abilities: TrackedAbility[], hidden: Set<number>) => {
    const lanes = PULL_TABS.find((t) => t.key === tab)?.lanes ?? [];
    return abilities.filter((a) => lanes.includes(a.lane) && hidden.has(a.abilityId)).length;
  };
  const pullHiddenCount = hiddenInTab(activePullTab, visiblePullAbilities, hiddenPullAbilities);

  const progress = readyPullIds && timeline ? { ready: readyPullIds.length, total: timeline.pulls.length } : undefined;
  return (
    <>
      <LayoutShell
        nav={{ items: sections, active: section, onSelect: selectSection }}
        contextLeft={
          onBack && (
            <button
              className="ctx-back"
              onClick={onBack}
              title="Back to the report overview"
              aria-label="Back to the report overview"
            >
              {/* The folded phone top bar has no room for the word; the chevron carries it. */}
              {tier === 'phone' ? '‹' : '‹ Overview'}
            </button>
          )
        }
        contextRight={
          <>
            <EncounterSwitcher
              report={report}
              encounter={encounter}
              name={timeline?.encounterName ?? report.title}
              onSelect={onSelectEncounter}
            />
            <div className="ctx-meta">
              {difficulty != null && <span className="ctx-diff">{difficultyLabel(difficulty)}</span>}
              {timeline && !progress && (
                <span>
                  {timeline.pulls.length} {isDungeon ? (timeline.pulls.length === 1 ? 'run' : 'runs') : 'pulls'}
                </span>
              )}
              <button
                type="button"
                className="refresh"
                onClick={() => void refresh()}
                disabled={refreshBusy}
                title="Re-fetch this encounter, bypassing the cache (for a live, in-progress report)"
              >
                <span className={refreshBusy ? 'spin' : ''}>⟳</span> <span className="refresh-label">Refresh</span>
              </button>
            </div>
          </>
        }
        banner={error ? (
          <div role="alert" className="banner error">
            {error}
            <button className="banner-action" onClick={() => void loadTimeline(false)}>Retry</button>
          </div>
        ) : undefined}
        rail={{
          node: railNode,
          summary: railSummary,
          label: isPullRail ? (isDungeon ? 'Pick a run' : 'Pick a pull') : 'Pick a player',
          action: railAction,
        }}
        inspector={
          selectedDeathKey
            ? {
                node: (
                  <DeathDrawer
                    death={deathDetail}
                    loading={detailLoading}
                    error={detailError}
                    onRetry={retryDetail}
                    onClose={dismissDeath}
                    related={relatedDeaths}
                    relatedFailure={section !== 'deaths' && deathsError
                      ? { error: deathsError, retry: retryDeaths } : undefined}
                    onRelated={openDeath}
                    onCompare={group?.kind === 'raid' ? compareDeath : undefined}
                  />
                ),
                onClose: dismissDeath,
                label: 'Death detail',
              }
            : null
        }
        mainRef={mainRef}
      >
          {section === 'byPlayer' && (
            <>
              {selectedMember && (
                <FilterSlot
                  label={`${selectedMember.name}: ability filters`}
                  batch={filterBatch}
                  // Touch: one player's per-tab kit is small enough to ride the bar itself — a
                  // second row of directly tappable icons instead of a sheet (#user: minimize
                  // menus; overview-first). The by-pull view keeps its sheet (30+ icons).
                  barDetail={
                    <SpellFilter
                      abilities={visiblePlayerAbilities}
                      hidden={hiddenAbilities}
                      onToggleAbility={toggleAbility}
                      onToggleLane={toggleLane}
                      selected={selectedAbilities}
                      onToggleSelect={toggleAbilitySelect}
                      onAbilityMenu={openAbilityMenu}
                      onLaneMenu={openLaneMenu}
                      inlineOnly
                      allTabs
                    />
                  }
                >
                  <PlayerHeader
                    member={selectedMember}
                    abilities={visiblePlayerAbilities}
                    hiddenAbilities={hiddenAbilities}
                    onToggleAbility={toggleAbility}
                    onToggleLane={toggleLane}
                    selected={selectedAbilities}
                    onToggleSelect={toggleAbilitySelect}
                    onAbilityMenu={openAbilityMenu}
                    onLaneMenu={openLaneMenu}
                    onIdentityClick={
                      onOpenPlayer && selectedActorId != null
                        ? () => onOpenPlayer(selectedActorId)
                        : undefined
                    }
                  />
                </FilterSlot>
              )}
              {/* Phase alignment (#10): shift every pull so a chosen transition shares one vertical.
                  Only offered when the encounter actually phases and there's more than one pull. */}
              {alignOptions.length > 0 && comparison.attended > 1 && (
                <AlignBar
                  options={alignOptions}
                  alignment={alignment}
                  alignPhase={alignPhase}
                  onPick={setAlignPhase}
                />
              )}
              {timeline ? (
                // The selected player's spec splash art (same atlas as the talent panes) washes
                // faintly behind their across-pulls timeline — identity, not chrome (#user ask).
                <div
                  className="tl-splashwrap"
                  style={(() => {
                    const atlas = talentBackgroundAtlas(selectedMember?.class, selectedMember?.spec);
                    return atlas
                      ? ({ '--tl-splash': `url(${atlasUrl(atlas)})` } as React.CSSProperties)
                      : undefined;
                  })()}
                >
                  <Timeline
                    castSource={castSource}
                    rows={rows}
                    progress={progress}
                    maxMs={axisMax}
                    axisPhases={axisPhases}
                    anchorMs={alignment?.anchorMs}
                    selectedUseKey={selectedUse ? useKey(selectedUse) : null}
                    onSelectUse={setSelectedUse}
                    onDeathClick={onTimelineDeathClick}
                    selectedAbilities={selectedAbilities}
                    onToggleSelect={toggleAbilitySelect}
                    onAbilityMenu={openAbilityMenu}
                  />
                </div>
              ) : (
                !error && <div className="banner">{loading ? 'Loading…' : 'No data.'}</div>
              )}
            </>
          )}

          {section === 'byPull' && (
            <>
              {selectedPull && (
                <div className="bypull-head">
                  {selectedPull.keystone
                    ? <span className="bypull-title">{selectedPull.label}</span>
                    : <RaidPullTitle pull={selectedPull} />}
                  {selectedPull.keystone && (
                    <span
                      className="bypull-pct"
                      style={{ color: keystoneResultColor(selectedPull.keystone.result) }}
                    >
                      {keystoneResultLabel(selectedPull.keystone.result, selectedPull.keystone.bonus)}
                    </span>
                  )}
                  <span className="bypull-meta">{mmss(selectedPull.durationMs)}</span>
                  {selectedPull.keystone && selectedPull.keystone.affixes.length > 0 && (
                    <span className="bypull-affixes">
                      {selectedPull.keystone.affixes.map((a) => (
                        <SpellIcon key={a.id} slug={a.icon} size={ICON.xs} title={a.name} />
                      ))}
                    </span>
                  )}
                </div>
              )}
              {visiblePullAbilities.length > 0 && (
                <FilterSlot
                  label="Ability filters"
                  bar={pullTabStrip}
                  batch={filterBatch}
                  hiddenCount={pullHiddenCount}
                  // Touch sheet: ability toggles only — same rationale as by-player.
                  sheet={
                    <SpellFilter
                      abilities={visiblePullAbilities}
                      hidden={hiddenPullAbilities}
                      onToggleAbility={toggleAbility}
                      onToggleLane={toggleLane}
                      selected={selectedAbilities}
                      onToggleSelect={toggleAbilitySelect}
                      onAbilityMenu={openAbilityMenu}
                      onLaneMenu={openLaneMenu}
                      sheetVariant
                      activeTab={activePullTab}
                      onSelectTab={selectPullTab}
                    />
                  }
                >
                  <div className="filter-card">
                    <SpellFilter
                      abilities={visiblePullAbilities}
                      hidden={hiddenPullAbilities}
                      onToggleAbility={toggleAbility}
                      onToggleLane={toggleLane}
                      selected={selectedAbilities}
                      onToggleSelect={toggleAbilitySelect}
                      onAbilityMenu={openAbilityMenu}
                      onLaneMenu={openLaneMenu}
                      activeTab={activePullTab}
                      onSelectTab={selectPullTab}
                    />
                  </div>
                </FilterSlot>
              )}
              {selectedPull ? (
                <Timeline
                  castSource={castSource}
                  rows={rows}
                  progress={progress}
                  maxMs={axisMax}
                  axisPhases={axisPhases}
                  axisBands={axisBands}
                  onBandClick={axisBands ? toggleFocusSeg : undefined}
                  focusWindow={focusWindow}
                  onResetFocus={() => setFocusSegId(null)}
                  selectedUseKey={selectedUse ? useKey(selectedUse) : null}
                  onSelectUse={setSelectedUse}
                  onDeathClick={onTimelineDeathClick}
                  selectedAbilities={selectedAbilities}
                  onToggleSelect={toggleAbilitySelect}
                  onAbilityMenu={openAbilityMenu}
                />
              ) : (
                !error && <div className="banner" role="status">
                  {loading || refreshing || preview ? 'Loading pull…' : 'No data.'}
                </div>
              )}
            </>
          )}

          {section === 'review' && reviewAvailable && reviewIndex && reviewPullId != null && (
            <ReviewView
              index={reviewIndex}
              selectedPullId={reviewPullId}
              onSelectPull={(pullId) => {
                const idx = timeline?.pulls.findIndex((p) => p.pullId === pullId) ?? -1;
                if (idx >= 0) setSelectedPullIdx(idx);
              }}
              fetchWindow={fetchReviewWindow}
              refreshSeq={reviewRefreshSeq}
              pulls={reviewPullInfo}
              players={reviewPlayers}
              abilityIcons={reviewAbilityIcons}
            />
          )}

          {linkError && (
            <div role="alert" className="banner error">
              {linkError}
              <button className="banner-action" onClick={leaveMissingLink}>
                {section === 'deaths' ? 'All deaths' : 'First pull'}
              </button>
            </div>
          )}
          {section === 'deaths' && !linkError && (
            <DeathsView
              memory={deathsViewMemory}
              deaths={deaths?.deaths ?? null}
              loading={deathsLoading}
              error={analysisError(deathsError, 'deaths')}
              latestPullId={deaths?.latestPullId ?? group?.pulls.at(-1)?.id}
              totalDeaths={deaths?.totalDeaths}
              onRetry={retryDeaths}
              playerFilter={deathPlayer}
              selectedDeathKey={selectedDeathKey}
              onSelectDeath={selectDeath}
            />
          )}

          {section === 'damage' && !linkError && (
            <>
              <div className="dmg-subnav">
                <div className="seg dmg-modeseg">
                  <button className={dmgMode === 'byPull' ? 'is-active' : ''} aria-pressed={dmgMode === 'byPull'} onClick={() => changeDamageMode('byPull')}>
                    Pull
                  </button>
                  <button className={dmgMode === 'byPlayer' ? 'is-active' : ''} aria-pressed={dmgMode === 'byPlayer'}
                    disabled={!selectedMember} onClick={() => changeDamageMode('byPlayer')}>
                    Player
                  </button>
                </div>
                {dmgMode === 'byPull' && damageSelectedPull && (
                  <div className="bypull-head dmg-pullhead" data-pull-id={damageSelectedPull.pullId}>
                    <RaidPullTitle pull={damageSelectedPull} />
                    <span className="bypull-meta">{mmss(damageSelectedPull.durationMs)}</span>
                  </div>
                )}
                {dmgMode === 'byPlayer' && selectedMember && (
                  <div className="dmg-playerhead" data-actor-id={selectedMember.actorId}>
                    <SpellIcon
                      slug={playerIconSlug(selectedMember.class, selectedMember.spec)}
                      size={ICON.sm}
                      title={selectedMember.class}
                      fallbackColor={classColor(selectedMember.class)}
                    />
                    <span style={{ color: classColor(selectedMember.class) }}>{selectedMember.name}</span>
                  </div>
                )}
                {mechanics.length > 0 && (tier === 'desktop' ? damageSummary : (
                  <FilterSlot label="Damage view options" trigger={damageSummary}>{damagePicker}</FilterSlot>
                ))}
              </div>
              {damageError && (
                <div role="alert" className="banner error">
                  {analysisError(damageError, 'damage taken')}{damageReady && ' Showing earlier results.'}
                  <button className="banner-action" onClick={retryDamage}>Retry</button>
                </div>
              )}
              {damagePending && (
                // An unread pull shows it on every row. A banner would push those rows down on each switch.
                <div className={damageSelectedPull && dmgMode === 'byPull' && unreadPulls.has(damageSelectedPull.pullId)
                  ? 'visually-hidden' : 'banner'} role="status">Loading damage…</div>
              )}
              {!!unlistedDmg.length && !damageError && !damagePending && (
                <div className="banner" role="status">
                  No matching damage for {unlistedDmg.map((id) =>
                    `${report.abilities.find((a) => a.gameID === id)?.name ?? 'spell'} #${id}`,
                  ).join(', ')}.
                  <button className="banner-action" onClick={() => setSelectedDmg(new Set(defaultDamageIds(mechanics)))}>
                    Defaults
                  </button>
                </div>
              )}
              {/* Phase alignment (#10) applies to the damage by-player view too. */}
              {dmgMode === 'byPlayer' && dmgAlignOptions.length > 0 && damageComparison.attended > 1 && (
                <AlignBar
                  options={dmgAlignOptions}
                  alignment={dmgAlignment}
                  alignPhase={alignPhase}
                  onPick={setAlignPhase}
                />
              )}
              {tier === 'desktop' && mechanics.length > 0 && damagePicker}
              {damageTimeline && !damageError && !damagePending && !mechanics.length && !unlistedDmg.length && (
                <div className="banner" role="status">No incoming damage recorded.</div>
              )}
              {damageTimeline ? (
                <Timeline
                  castSource={castSource}
                  rows={damageRows}
                  maxMs={damageAxisMax}
                  axisPhases={damageAxisPhases}
                  anchorMs={dmgMode === 'byPlayer' ? dmgAlignment?.anchorMs : undefined}
                  onDeathClick={onTimelineDeathClick}
                  onDamageDeath={(key) => {
                    setComparedDeath(undefined);
                    openDeathKey(key);
                  }}
                  revealDeathKey={comparedDeath?.key}
                  rowJump={{ mode: dmgMode, originId: dmgMode === 'byPull' ? damageSelectedPull?.pullId : selectedActorId }}
                  emptyLabel=""
                />
              ) : null}
            </>
          )}
      </LayoutShell>

      {abilityMenu && (
        <ContextMenu
          x={abilityMenu.x}
          y={abilityMenu.y}
          title={abilityMenu.title}
          items={abilityMenuItems}
          onClose={() => setAbilityMenu(null)}
        />
      )}

    </>
  );
}

// ---------------------------------------------------------------------------
// Align bar (#10) — Pull / per-phase seg buttons shifting every pull so a chosen phase transition
// shares one vertical. Used by the cooldown and damage-taken by-player views.
// ---------------------------------------------------------------------------
function AlignBar({
  options,
  alignment,
  alignPhase,
  onPick,
}: {
  options: PhaseOption[];
  alignment: Alignment | null;
  alignPhase: string | null;
  onPick: (id: string | null) => void;
}) {
  return (
    <div className="align-bar">
      <span className="align-label">Align</span>
      <div className="seg align-seg">
        <button
          className={alignment == null ? 'is-active' : ''}
          aria-pressed={!alignment}
          onClick={() => onPick(null)}
          title="Align pulls to their start"
        >
          Pull
        </button>
        {options.map((o) => (
          <button
            key={o.key}
            aria-pressed={!!alignment && alignPhase === o.key}
            className={alignment && alignPhase === o.key ? 'is-active' : ''}
            onClick={() => onPick(o.key)}
            title={`Align pulls to the start of ${o.name}`}
          >
            {o.name}
          </button>
        ))}
      </div>
      {alignment && alignment.aligned < alignment.total && (
        <span className="align-count">{alignment.aligned} of {alignment.total} pulls</span>
      )}
    </div>
  );
}

// ---------------------------------------------------------------------------
// Encounter switcher — a compact boss-icon dropdown replacing the old centered title pill +
// overflowing chip row (comments.md #18: "by-boss selection is colliding with the title").
// ---------------------------------------------------------------------------
function EncounterSwitcher({
  report,
  encounter,
  name,
  onSelect,
}: {
  report: ReportMeta;
  encounter: EncounterRef;
  name: string;
  onSelect: (encounter: EncounterRef) => void;
}) {
  const { encounterID } = encounter;
  const [menu, setMenu] = useState<{ x: number; y: number } | null>(null);
  // The portrait sets the trigger's height: 28px matches the desktop context bar; the compact
  // phone top bar steps it down with the rest of the chrome (dense-timeline parity).
  const tier = useBreakpoint();
  const many = report.encounters.length > 1;
  // A boss pulled on two difficulties lists twice; the difficulty tells the rows apart.
  const items: MenuItem[] = report.encounters.map((enc) => {
    const split = report.encounters.some((o) => o !== enc && o.encounterID === enc.encounterID);
    const diff = split && enc.difficulty != null ? ` ${difficultyLabel(enc.difficulty)}` : '';
    return {
      label: `${enc.name}${diff}  (${enc.pulls.length})`,
      icon: <BossIcon encounterID={enc.encounterID} name={enc.name} size={ICON.xl} />,
      onClick: () => onSelect({ encounterID: enc.encounterID, difficulty: enc.difficulty }),
    };
  });

  return (
    <>
      <button
        className="enc-switch"
        disabled={!many}
        onClick={(e) => {
          const r = (e.currentTarget as HTMLElement).getBoundingClientRect();
          setMenu({ x: r.left, y: r.bottom + 2 });
        }}
        title={many ? 'Switch encounter' : name}
      >
        <BossIcon encounterID={encounterID} name={name} size={tier === 'phone' ? 22 : 28} className="enc-switch-portrait" />
        <span className="enc-switch-name">{name}</span>
        {many && <span className="enc-switch-caret">▾</span>}
      </button>
      {menu && (
        <ContextMenu x={menu.x} y={menu.y} items={items} onClose={() => setMenu(null)} />
      )}
    </>
  );
}
