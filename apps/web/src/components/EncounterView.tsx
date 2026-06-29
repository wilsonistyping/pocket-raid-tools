import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import type {
  CooldownUse,
  DeathReport,
  EncounterCooldownTimeline,
  EncounterDeaths,
  ReportMeta,
  Role,
  LaneKind,
  AbilityDef,
  AbilityCategory,
} from '@raid/core';
import { CATEGORY_TO_LANE } from '@raid/core';
import { api } from '../api.js';
import { RosterSidebar, type RosterMember } from './RosterSidebar.js';
import { PullSidebar } from './PullSidebar.js';
import { PlayerHeader, type TrackedAbility } from './PlayerHeader.js';
import { SpellFilter } from './SpellFilter.js';
import { SpellIcon } from './SpellIcon.js';
import { DeathsView } from './DeathsView.js';
import { DeathDrawer } from './DeathDrawer.js';
import { ContextMenu, type MenuItem } from './ContextMenu.js';
import { Timeline, useKey, type TimelineRow } from './Timeline.js';
import { BossAbilityBar, type BossAbilityChip } from './BossAbilityBar.js';
import { BossIcon } from './BossIcon.js';
import { mmss } from '../format.js';
import { bossPctColor, classColor, difficultyLabel, playerIconSlug } from '../wow.js';

/** Per-encounter sections: per-player (across pulls), raid-wide (by pull), and deaths. */
type Section = 'byPlayer' | 'byPull' | 'deaths';

const ROLE_ORDER: Record<Role, number> = { tank: 0, healer: 1, dps: 2 };
const ROLE_LABEL: Record<Role, string> = { tank: 'Tanks', healer: 'Healers', dps: 'DPS' };

// Which lanes start hidden in the by-player filter, by role (#26): each role sees the cooldowns it
// actually presses. Tanks: personal/external/raid-DR defensives + their DPS CDs. Healers: externals,
// raid DR, and their healer CDs. DPS: just DPS CDs. Interrupt/utility/custom are always off by default.
const TANK_HIDDEN_LANES = new Set<LaneKind>(['healer', 'interrupt', 'utility', 'custom']);
const HEALER_HIDDEN_LANES = new Set<LaneKind>(['defensive', 'offensive', 'interrupt', 'utility', 'custom']);
const DPS_HIDDEN_LANES = new Set<LaneKind>([
  'defensive',
  'external',
  'raid_dr',
  'healer',
  'interrupt',
  'utility',
  'custom',
]);
const hiddenLanesForRole = (role?: Role): Set<LaneKind> =>
  role === 'tank' ? TANK_HIDDEN_LANES : role === 'healer' ? HEALER_HIDDEN_LANES : DPS_HIDDEN_LANES;

function errMsg(e: unknown): string {
  return e instanceof Error ? e.message : String(e);
}

export interface EncounterViewProps {
  report: ReportMeta;
  /** The encounter being viewed. EncounterView is keyed on this by its parent, so a switch
      remounts it — every selection/filter/death cache resets without manual bookkeeping. */
  encounterID: number;
  /** Switch to another encounter (parent re-keys → remount). */
  onSelectEncounter: (encounterID: number) => void;
  /** Section to open on mount (e.g. 'byPull' when a specific pull was clicked in the overview). */
  initialSection?: Section;
  /** Pull (fight id) to preselect once the timeline loads — for the by-pull deep link. */
  initialPullId?: number | null;
  /** Return to the overview (boss panels). */
  onBack?: () => void;
}

/**
 * The full per-encounter analysis surface: the context bar (section tabs + encounter switcher),
 * the left rail (roster or pull list), and the cooldown / deaths views. Owns all encounter-scoped
 * state and fetches its own timeline on mount; the parent only chooses which encounter is shown.
 */
export function EncounterView({
  report,
  encounterID,
  onSelectEncounter,
  initialSection,
  initialPullId,
  onBack,
}: EncounterViewProps) {
  const [timeline, setTimeline] = useState<EncounterCooldownTimeline | null>(null);
  const [loading, setLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const [section, setSection] = useState<Section>(initialSection ?? 'byPlayer');
  const [selectedPullIdx, setSelectedPullIdx] = useState(0);
  // Full-kit toggle (comments.md #29): on (default) lists the whole tracked kit — so a class's
  // defensives/healer CDs show even in a pull where they weren't pressed, and By pull and By player
  // stay at parity. Off narrows to only abilities actually cast. Either way icons are fully
  // saturated — no half-dimmed "unused" middle.
  const [showUnused, setShowUnused] = useState(true);
  // Boss-ability filter (which mechanics show on the boss row) + the boss-ability-bar sort order.
  // Kept separate from the player `hiddenAbilities` set so player switches / role defaults don't
  // reset it, and so it persists across By player / By pull.
  const [hiddenBossAbilities, setHiddenBossAbilities] = useState<Set<number>>(new Set());
  const [selectedActorId, setSelectedActorId] = useState<number | null>(null);
  const [hiddenAbilities, setHiddenAbilities] = useState<Set<number>>(new Set());
  // The by-pull view filters the whole raid (not one player), so it gets its own hidden set rather
  // than sharing the by-player one — otherwise a player's role defaults would leak across, and vice
  // versa. Seeded below to show only Healer CDs + Defensives by default.
  const [hiddenPullAbilities, setHiddenPullAbilities] = useState<Set<number>>(new Set());
  // Full tracked taxonomy, so the player header can show a class's whole kit (apparent it's tracked)
  // even for abilities not cast this encounter. `taxReady` gates the role-based default below.
  const [taxonomy, setTaxonomy] = useState<AbilityDef[]>([]);
  const [taxReady, setTaxReady] = useState(false);
  const [selectedAbilities, setSelectedAbilities] = useState<Set<number>>(new Set());
  // `scope` routes Isolate/Filter-out to the ally (`hiddenAbilities`) or boss (`hiddenBossAbilities`)
  // set, so filtering enemy mechanics never touches ally abilities and vice versa.
  const [abilityMenu, setAbilityMenu] = useState<{
    x: number;
    y: number;
    targets: number[];
    title: string;
    scope: 'ally' | 'boss';
  } | null>(null);
  const [selectedUse, setSelectedUse] = useState<CooldownUse | null>(null);

  // ---- M2 deaths state ----------------------------------------------------
  const [deaths, setDeaths] = useState<EncounterDeaths | null>(null);
  const [deathsLoading, setDeathsLoading] = useState(false);
  const [deathsError, setDeathsError] = useState<string | null>(null);
  const [deathPlayer, setDeathPlayer] = useState<number | null>(null); // deaths list player filter
  const [selectedDeathKey, setSelectedDeathKey] = useState<string | null>(null);
  const [deathDetail, setDeathDetail] = useState<DeathReport | null>(null);
  const [detailLoading, setDetailLoading] = useState(false);
  const [detailError, setDetailError] = useState<string | null>(null);
  const detailCache = useRef<Map<string, DeathReport>>(new Map());
  // Deep-link pull id is consumed once, after the timeline arrives.
  const pendingPullId = useRef<number | null | undefined>(initialPullId);
  // The player we last applied role-based filter defaults for; lets manual toggles persist while
  // on the same player, and re-applies defaults when a different player is selected.
  const defaultedFor = useRef<number | null>(null);
  // Seed the by-pull filter's lane defaults exactly once (the first time pull abilities are known),
  // so manual toggles persist across pull switches thereafter.
  const pullDefaulted = useRef(false);
  // The scrolling content column; we publish the sticky player-header's height as --tl-axis-top on
  // it so the (also sticky) timeline ruler pins flush *below* the header rather than under it.
  const mainRef = useRef<HTMLElement>(null);

  // ---- Data loading -------------------------------------------------------
  /** (Re)load the cooldown timeline for this encounter. `fresh` bypasses the cache (live report). */
  async function loadTimeline(fresh: boolean): Promise<void> {
    setError(null);
    try {
      const tl = await api.encounterCooldowns(report.code, encounterID, { fresh });
      setTimeline(tl);
      // Deaths are loaded lazily per encounter; reset so they refetch on demand.
      detailCache.current.clear();
      setDeaths(null);
      setDeathsError(null);
      setSelectedDeathKey(null);
      setDeathDetail(null);
    } catch (e) {
      setError(errMsg(e));
    }
  }

  // Fetch on mount. Keyed by encounterID upstream, so this runs once per encounter.
  useEffect(() => {
    setLoading(true);
    void loadTimeline(false).finally(() => setLoading(false));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // Load the full taxonomy once, for the class-kit overlay in the player header.
  useEffect(() => {
    api
      .abilities()
      .then(setTaxonomy)
      .catch(() => {})
      .finally(() => setTaxReady(true));
  }, []);

  /** Lazy-load the encounter's death list (list tier). Returns the loaded list (or null). */
  async function loadDeaths(opts: { fresh?: boolean } = {}): Promise<EncounterDeaths | null> {
    if (deaths && !opts.fresh) return deaths;
    setDeathsLoading(true);
    setDeathsError(null);
    try {
      const d = await api.encounterDeaths(report.code, encounterID, { fresh: opts.fresh });
      setDeaths(d);
      return d;
    } catch (e) {
      setDeathsError(errMsg(e));
      return null;
    } finally {
      setDeathsLoading(false);
    }
  }

  /** Open a death's detail drawer, lazily fetching + caching the detail tier. */
  async function openDeath(d: DeathReport) {
    setSelectedDeathKey(d.key);
    const cached = detailCache.current.get(d.key);
    if (cached) {
      setDeathDetail(cached);
      setDetailError(null);
      return;
    }
    // Show the list-tier report immediately while the detail loads.
    setDeathDetail(d);
    setDetailLoading(true);
    setDetailError(null);
    try {
      const full = await api.deathDetail(report.code, encounterID, d.key);
      detailCache.current.set(d.key, full);
      // Only apply if this death is still the selected one (avoid races on fast clicks).
      setSelectedDeathKey((cur) => {
        if (cur === d.key) setDeathDetail(full);
        return cur;
      });
    } catch (e) {
      setDetailError(errMsg(e));
    } finally {
      setDetailLoading(false);
    }
  }

  function closeDeath() {
    setSelectedDeathKey(null);
    setDeathDetail(null);
    setDetailError(null);
  }

  /** Open a death from a timeline skull: find the matching list death by (pull, actor, ~offset). */
  async function openDeathAt(pullId: number, actorId: number, offsetMs: number) {
    const list = deaths ?? (await loadDeaths());
    if (!list) return;
    const candidates = list.deaths.filter((d) => d.pullId === pullId && d.actorId === actorId);
    if (candidates.length === 0) return;
    // Nearest by offset (cooldown markers come from Deaths events; the list from the table —
    // same death moment, but match defensively rather than requiring an exact offset).
    const best = candidates.reduce((a, b) =>
      Math.abs(b.offsetMs - offsetMs) < Math.abs(a.offsetMs - offsetMs) ? b : a,
    );
    void openDeath(best);
  }

  async function refresh() {
    setRefreshing(true);
    await loadTimeline(true);
    // loadTimeline clears deaths; if we're on the deaths tab, re-fetch them fresh too.
    if (section === 'deaths') await loadDeaths({ fresh: true });
    setRefreshing(false);
  }

  // ---- Derived ------------------------------------------------------------
  const roster: RosterMember[] = useMemo(() => {
    const map = new Map<number, RosterMember>();
    for (const pull of timeline?.pulls ?? []) {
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
  }, [timeline]);

  const useCountByActor = useMemo(() => {
    const m = new Map<number, number>();
    for (const pull of timeline?.pulls ?? []) {
      for (const p of pull.players) m.set(p.actorId, (m.get(p.actorId) ?? 0) + p.uses.length);
    }
    return m;
  }, [timeline]);

  // Default selected player: the most-active healer (richest timeline), else most-active overall.
  useEffect(() => {
    if (roster.length === 0) return;
    if (selectedActorId != null && roster.some((m) => m.actorId === selectedActorId)) return;
    const healers = roster.filter((m) => m.role === 'healer');
    const pool = healers.length ? healers : roster;
    const best = [...pool].sort(
      (a, b) => (useCountByActor.get(b.actorId) ?? 0) - (useCountByActor.get(a.actorId) ?? 0),
    )[0]!;
    setSelectedActorId(best.actorId);
  }, [roster, selectedActorId, useCountByActor]);

  const selectedMember = useMemo(
    () => roster.find((m) => m.actorId === selectedActorId) ?? null,
    [roster, selectedActorId],
  );

  // Resolve the deep-linked pull (fight id) to its index once the timeline is in.
  useEffect(() => {
    if (!timeline || pendingPullId.current == null) return;
    const idx = timeline.pulls.findIndex((p) => p.pullId === pendingPullId.current);
    pendingPullId.current = null;
    if (idx >= 0) setSelectedPullIdx(idx);
  }, [timeline]);

  // Lazily load deaths the first time the Deaths section is opened for this encounter.
  useEffect(() => {
    if (section === 'deaths' && !deaths && !deathsLoading) void loadDeaths();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [section, deaths, deathsLoading]);

  // Click anywhere that isn't an ability icon / lane label / the context menu → clear the
  // shift-selection (standard "click empty space to deselect"). Only active while a selection
  // exists; shift-clicking an icon keeps it (the target is inside .ph-ability/.tl-cast).
  useEffect(() => {
    if (selectedAbilities.size === 0) return;
    const onDocClick = (e: MouseEvent) => {
      const t = e.target as HTMLElement | null;
      if (t?.closest('.tl-cast, .ph-ability, .ph-lane-label, .ctxmenu, .ctxmenu-backdrop')) return;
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

  // What the filter actually lists: only-cast by default, the full kit when "Full kit" is on (#29).
  // (Role-default lane hiding seeds off the full `playerAbilities`, so a kit ability revealed here
  // still respects its lane's default visibility.)
  const visiblePlayerAbilities = useMemo(
    () => (showUnused ? playerAbilities : playerAbilities.filter((a) => a.used !== false)),
    [playerAbilities, showUnused],
  );

  // Seed the by-player filter with role-based defaults each time a new player is selected (after the
  // kit is loaded so unused-but-tracked lanes are hidden too). Re-runs only on player change, so a
  // user's manual lane/ability toggles persist while they stay on that player.
  useEffect(() => {
    if (!taxReady || selectedActorId == null || playerAbilities.length === 0) return;
    if (defaultedFor.current === selectedActorId) return;
    defaultedFor.current = selectedActorId;
    const hide = hiddenLanesForRole(selectedMember?.role);
    const hidden = new Set<number>();
    for (const a of playerAbilities) if (hide.has(a.lane)) hidden.add(a.abilityId);
    setHiddenAbilities(hidden);
  }, [taxReady, selectedActorId, playerAbilities, selectedMember]);

  // Publish the sticky player-header's height to --tl-axis-top so the sticky timeline ruler pins
  // just below it. 0 when there's no header (by-pull / deaths), so the ruler pins to the top there.
  useLayoutEffect(() => {
    const main = mainRef.current;
    if (!main) return;
    const header = main.querySelector('.player-header') as HTMLElement | null;
    if (!header) {
      // No sticky header (by-pull / deaths) — pin flush to the top, cancelling .main's 8px padding.
      main.style.setProperty('--tl-axis-top', '-8px');
      return;
    }
    const apply = () => main.style.setProperty('--tl-axis-top', `${header.offsetHeight}px`);
    apply();
    const ro = new ResizeObserver(apply);
    ro.observe(header);
    return () => ro.disconnect();
  }, [section, selectedActorId, playerAbilities]);

  const maxMs = useMemo(
    () => Math.max(1, ...(timeline?.pulls ?? []).map((p) => p.durationMs)),
    [timeline],
  );

  // The distinct boss mechanics across the whole encounter — the chips in the boss-ability bar
  // (filter, comments.md #11). `firstMs` = earliest cast offset, ordering the chips chronologically.
  const bossAbilityList = useMemo<BossAbilityChip[]>(() => {
    const m = new Map<number, BossAbilityChip>();
    for (const pull of timeline?.pulls ?? []) {
      for (const u of pull.bossUses) {
        const ex = m.get(u.abilityId);
        if (ex) ex.firstMs = Math.min(ex.firstMs, u.offsetMs);
        else
          m.set(u.abilityId, {
            abilityId: u.abilityId,
            abilityName: u.abilityName,
            icon: u.icon,
            firstMs: u.offsetMs,
          });
      }
    }
    return [...m.values()];
  }, [timeline]);

  function toggleBossAbility(abilityId: number) {
    setHiddenBossAbilities((prev) => {
      const next = new Set(prev);
      next.has(abilityId) ? next.delete(abilityId) : next.add(abilityId);
      return next;
    });
  }
  function toggleBossLane(abilityIds: number[], makeVisible: boolean) {
    setHiddenBossAbilities((prev) => {
      const next = new Set(prev);
      for (const id of abilityIds) (makeVisible ? next.delete(id) : next.add(id));
      return next;
    });
  }

  const rows: TimelineRow[] = useMemo(() => {
    if (!timeline) return [];
    const hide = section === 'byPull' ? hiddenPullAbilities : hiddenAbilities;
    const pass = (u: CooldownUse) => !hide.has(u.abilityId);
    const bossPass = (u: CooldownUse) => !hiddenBossAbilities.has(u.abilityId);

    if (section === 'byPull') {
      const pull = timeline.pulls[selectedPullIdx] ?? timeline.pulls[0];
      if (!pull) return [];
      const playerRows: TimelineRow[] = [...pull.players]
        .sort(
          (a, b) =>
            (ROLE_ORDER[a.role ?? 'dps'] - ROLE_ORDER[b.role ?? 'dps']) ||
            a.name.localeCompare(b.name),
        )
        .map((p) => ({
          id: p.actorId,
          group: ROLE_LABEL[p.role ?? 'dps'],
          labelMain: (
            <span className="row-player">
              <SpellIcon slug={playerIconSlug(p.class, p.spec)} size={16} title={p.class} fallbackColor={classColor(p.class)} />
              <span style={{ color: classColor(p.class) }}>{p.name}</span>
            </span>
          ),
          durationMs: pull.durationMs,
          uses: p.uses.filter(pass),
          deaths: p.deaths,
          phases: pull.phases,
        }));
      // Boss mechanics row at the top (Lorrgs layout): the boss's major casts above the raid, so
      // player cooldowns read against the mechanic that prompted them. Only when tracked + enabled.
      if (pull.bossUses.length > 0) {
        const bossRow: TimelineRow = {
          id: 'boss',
          group: 'Boss',
          labelMain: (
            <span className="row-player">
              <BossIcon encounterID={encounterID} name={timeline.encounterName} size={16} />
              <span>{timeline.encounterName}</span>
            </span>
          ),
          durationMs: pull.durationMs,
          uses: pull.bossUses.filter(bossPass),
          phases: pull.phases,
        };
        return [bossRow, ...playerRows];
      }
      return playerRows;
    }

    // acrossPulls: rows are pulls, for the one selected player.
    const playerRows: TimelineRow[] = timeline.pulls.map((pull) => {
      const player = pull.players.find((p) => p.actorId === selectedActorId);
      const col = bossPctColor(pull.fightPercentage, pull.kill);
      const maxPhase = pull.phases.length ? pull.phases[pull.phases.length - 1]!.name : 'P1';
      return {
        id: pull.pullId,
        labelMain: (
          <span className="pull-head">
            <span className="pull-num">#{pull.pullNumber}</span>
            <span className="pull-pct" style={{ color: col }}>
              {pull.kill ? 'Kill' : pull.fightPercentage != null ? `${pull.fightPercentage}%` : '—'}
            </span>
          </span>
        ),
        labelSub: (
          <span className="pull-meta">
            {mmss(pull.durationMs)} · {maxPhase}
          </span>
        ),
        durationMs: pull.durationMs,
        uses: (player?.uses ?? []).filter(pass),
        deaths: player?.deaths,
        phases: pull.phases,
        accent: pull.kill ? '#48d17a' : undefined,
      };
    });
    // A single boss reference row at the very top (#11), drawn from the longest pull (fullest
    // mechanic coverage; spans the shared axis). Lets a player's per-pull cooldowns be scanned
    // against roughly when the boss acts; precise per-pull phase alignment is comments.md #10.
    if (timeline.pulls.length) {
      const ref = timeline.pulls.reduce((a, b) => (b.durationMs > a.durationMs ? b : a));
      const bossUses = ref.bossUses.filter(bossPass);
      if (bossUses.length) {
        const bossRow: TimelineRow = {
          id: 'boss',
          // Pinned below the ruler (no group header, which would scroll away); the boss icon +
          // name in the row label identify it.
          sticky: true,
          labelMain: (
            <span className="row-player">
              <BossIcon encounterID={encounterID} name={timeline.encounterName} size={16} />
              <span>{timeline.encounterName}</span>
            </span>
          ),
          durationMs: ref.durationMs,
          uses: bossUses,
          phases: ref.phases,
        };
        return [bossRow, ...playerRows];
      }
    }
    return playerRows;
  }, [timeline, section, selectedPullIdx, selectedActorId, hiddenAbilities, hiddenPullAbilities, hiddenBossAbilities, encounterID]);

  const selectedPull = timeline?.pulls[selectedPullIdx] ?? null;
  const axisMax = section === 'byPull' ? (selectedPull?.durationMs ?? maxMs) : maxMs;
  const axisPhases = section === 'byPull' ? selectedPull?.phases : undefined;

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
    // Overlay the full tracked kit for every class/spec on the encounter roster, flagged
    // `used: false`, so the "Full kit" toggle (#29) can list the complete set (e.g. every defensive)
    // consistently on every pull. Keyed on the roster (not just this pull's casters) so the list is stable
    // pull-to-pull. Class-scoped + spec-scoped, mirroring the by-player player-header overlay.
    const presentSpecs = new Map<string, Set<string | undefined>>();
    // Per class, the hero specs present on the roster (undefined = a member with no detected hero
    // spec). Drives the hero-tree gate below (#35).
    const presentHeroSpecs = new Map<string, Set<string | undefined>>();
    for (const m of roster) {
      if (!m.class) continue;
      const specs = presentSpecs.get(m.class) ?? new Set<string | undefined>();
      specs.add(m.spec);
      presentSpecs.set(m.class, specs);
      const heroes = presentHeroSpecs.get(m.class) ?? new Set<string | undefined>();
      heroes.add(m.heroSpec);
      presentHeroSpecs.set(m.class, heroes);
    }
    for (const a of taxonomy) {
      if (map.has(a.id)) continue;
      // Class-less consumables + shared defensives overlay onto every roster (#26/#30).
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
      const specs = presentSpecs.get(a.class);
      if (!specs) continue; // no player of this class on the roster
      if (a.spec && !specs.has(a.spec)) continue; // spec-scoped ability, that spec not present
      // Excluded-from-spec abilities (e.g. interrupts hidden from a healer spec): keep only if some
      // present spec of this class still has it.
      if (a.excludeSpecs?.length) {
        const someAllowed = [...specs].some((s) => !s || !a.excludeSpecs!.includes(s));
        if (!someAllowed) continue;
      }
      // Hero-tree gate (#35): keep a heroSpec-tagged ability only if some present member of its class
      // either runs that tree or has no detected hero spec (unknown -> approximate via class/spec).
      if (a.heroSpec) {
        const heroes = presentHeroSpecs.get(a.class) ?? new Set<string | undefined>();
        const someAllowed = [...heroes].some((h) => !h || h === a.heroSpec);
        if (!someAllowed) continue;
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
  }, [selectedPull, taxonomy, roster]);

  const visiblePullAbilities = useMemo(
    () => (showUnused ? pullAbilities : pullAbilities.filter((a) => a.used !== false)),
    [pullAbilities, showUnused],
  );

  // By-pull default: show only Healer CDs + Defensives (the raid-wide read most analysts want first);
  // every other lane starts hidden. Seeded once when the kit is known, so manual toggles then persist.
  useEffect(() => {
    if (!taxReady || pullAbilities.length === 0 || pullDefaulted.current) return;
    pullDefaulted.current = true;
    const hidden = new Set<number>();
    for (const a of pullAbilities) if (a.lane !== 'healer' && a.lane !== 'defensive') hidden.add(a.abilityId);
    setHiddenPullAbilities(hidden);
  }, [taxReady, pullAbilities]);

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

  // Boss-scoped Isolate/Filter-out — the same behavior on the enemy set, fully decoupled from the
  // ally abilities (a boss isolate hides only other boss mechanics, never ally cooldowns).
  const bossAbilityIds = useMemo(() => new Set(bossAbilityList.map((a) => a.abilityId)), [bossAbilityList]);
  function isolateBossAbilities(ids: number[]) {
    const keep = new Set(ids);
    setHiddenBossAbilities(new Set([...bossAbilityIds].filter((id) => !keep.has(id))));
  }
  function filterOutBossAbilities(ids: number[]) {
    setHiddenBossAbilities((prev) => {
      const next = new Set(prev);
      for (const id of ids) next.add(id);
      return next;
    });
  }

  // Right-click an ability: route by scope (boss ids are disjoint from ally ids, so membership
  // disambiguates). Ally acts on the whole shift-selection if the clicked one is part of it; boss
  // is single-target (the boss bar has no shift-selection).
  function openAbilityMenu(abilityId: number, name: string, x: number, y: number) {
    if (bossAbilityIds.has(abilityId)) {
      setAbilityMenu({ x, y, targets: [abilityId], title: name, scope: 'boss' });
      return;
    }
    const targets =
      selectedAbilities.has(abilityId) && selectedAbilities.size > 1
        ? [...selectedAbilities]
        : [abilityId];
    setAbilityMenu({ x, y, targets, title: targets.length > 1 ? `${targets.length} abilities` : name, scope: 'ally' });
  }
  function openLaneMenu(ids: number[], label: string, x: number, y: number) {
    setAbilityMenu({ x, y, targets: ids, title: label, scope: 'ally' });
  }
  const abilityMenuItems: MenuItem[] = useMemo(() => {
    if (!abilityMenu) return [];
    const t = abilityMenu.targets;
    const n = t.length;
    const isBoss = abilityMenu.scope === 'boss';
    const items: MenuItem[] = [
      {
        label: n > 1 ? `Show only these ${n}` : 'Show only this',
        onClick: () => (isBoss ? isolateBossAbilities(t) : isolateAbilities(t)),
      },
      {
        label: n > 1 ? `Hide these ${n}` : 'Hide this',
        onClick: () => (isBoss ? filterOutBossAbilities(t) : filterOutAbilities(t)),
      },
    ];
    if (!isBoss && selectedAbilities.size > 0)
      items.push({ label: `Clear selection (${selectedAbilities.size})`, onClick: () => setSelectedAbilities(new Set()) });
    return items;
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [abilityMenu, hiddenAbilities, hiddenBossAbilities, selectedAbilities, scopeAbilityIds, bossAbilityIds]);

  // A death skull on the cooldown timeline opens the same M2 detail drawer. The row id identifies
  // the pull (across-pulls) or the player (by-pull); the other comes from the current selection.
  function onTimelineDeathClick(rowId: string | number, offsetMs: number) {
    if (!timeline) return;
    if (section === 'byPlayer') {
      if (selectedActorId == null) return;
      void openDeathAt(Number(rowId), selectedActorId, offsetMs);
    } else if (section === 'byPull') {
      const pull = timeline.pulls[selectedPullIdx] ?? timeline.pulls[0];
      if (pull) void openDeathAt(pull.pullId, Number(rowId), offsetMs);
    }
  }

  const difficulty = report.encounters
    .find((e) => e.encounterID === encounterID)
    ?.pulls[0]?.difficulty;

  // The boss-ability sort/filter bar, shown above the timeline in both views when the boss row is on.
  const bossBar =
    bossAbilityList.length > 0 ? (
      <BossAbilityBar
        abilities={bossAbilityList}
        hidden={hiddenBossAbilities}
        onToggle={toggleBossAbility}
        onToggleAll={toggleBossLane}
        onAbilityMenu={openAbilityMenu}
      />
    ) : null;

  return (
    <>
      <div className="context-bar">
        {onBack && (
          <button className="ctx-back" onClick={onBack} title="Back to the report overview">
            ‹ Overview
          </button>
        )}
        {/* Top-level view nav — same hierarchy as the encounter context, not a detail control. */}
        <div className="seg ctx-tabs">
          <button className={section === 'byPlayer' ? 'is-active' : ''} onClick={() => setSection('byPlayer')}>
            By player
          </button>
          <button className={section === 'byPull' ? 'is-active' : ''} onClick={() => setSection('byPull')}>
            By pull
          </button>
          <button
            className={section === 'deaths' ? 'is-active' : ''}
            onClick={() => {
              // Default the deaths list to the player you were just looking at; only on entry,
              // so an explicit "Everyone" pick isn't clobbered by re-clicking the active tab.
              if (section !== 'deaths') setDeathPlayer(selectedActorId);
              setSection('deaths');
            }}
          >
            Deaths
          </button>
        </div>
        <EncounterSwitcher
          report={report}
          encounterID={encounterID}
          name={timeline?.encounterName ?? report.title}
          onSelect={onSelectEncounter}
        />
        <div className="ctx-meta">
          {difficulty != null && <span className="ctx-diff">{difficultyLabel(difficulty)}</span>}
          {timeline && <span>{timeline.pulls.length} pulls</span>}
          {section !== 'deaths' && (
            <label
              className="ctx-toggle"
              title="Show every tracked ability, including ones not cast (off lists only abilities actually used)"
            >
              <input type="checkbox" checked={showUnused} onChange={(e) => setShowUnused(e.target.checked)} />
              Full kit
            </label>
          )}
          <button
            type="button"
            className="refresh"
            onClick={() => void refresh()}
            disabled={refreshing}
            title="Re-fetch this encounter, bypassing the cache (for a live, in-progress report)"
          >
            <span className={refreshing ? 'spin' : ''}>⟳</span> Refresh
          </button>
        </div>
      </div>

      {error && <div className="banner error">{error}</div>}

      <div className="body">
        {/* The left rail is the selector for the active section: roster for player/deaths,
            pull list for the raid-wide by-pull view. */}
        {section === 'byPull' ? (
          <PullSidebar
            pulls={timeline?.pulls ?? []}
            selectedPullIdx={selectedPullIdx}
            onSelect={setSelectedPullIdx}
          />
        ) : (
          <RosterSidebar
            members={roster}
            // In Deaths the rail selects the list's player filter (with an "Everyone" entry);
            // elsewhere it selects the across-pulls timeline player.
            selectedActorId={section === 'deaths' ? deathPlayer : selectedActorId}
            allOption={section === 'deaths'}
            onSelect={(id) => {
              if (section === 'deaths') {
                setDeathPlayer(id);
                if (id != null) setSelectedActorId(id); // keep By-player in sync for the next switch
              } else if (id != null) {
                setSelectedActorId(id);
              }
            }}
          />
        )}

        <main className="main" ref={mainRef}>
          {section === 'byPlayer' && (
            <>
              {selectedMember && (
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
                />
              )}
              {bossBar}
              {timeline ? (
                <Timeline
                  rows={rows}
                  maxMs={axisMax}
                  selectedUseKey={selectedUse ? useKey(selectedUse) : null}
                  onSelectUse={setSelectedUse}
                  onDeathClick={onTimelineDeathClick}
                  selectedAbilities={selectedAbilities}
                  onToggleSelect={toggleAbilitySelect}
                  onAbilityMenu={openAbilityMenu}
                />
              ) : (
                <div className="banner">{loading ? 'Loading…' : 'No data.'}</div>
              )}
            </>
          )}

          {section === 'byPull' && (
            <>
              {selectedPull && (
                <div className="bypull-head">
                  <span className="bypull-title">{selectedPull.label}</span>
                  <span
                    className="bypull-pct"
                    style={{ color: bossPctColor(selectedPull.fightPercentage, selectedPull.kill) }}
                  >
                    {selectedPull.kill
                      ? 'Kill'
                      : selectedPull.fightPercentage != null
                        ? `${selectedPull.fightPercentage}%`
                        : '—'}
                  </span>
                  <span className="bypull-meta">{mmss(selectedPull.durationMs)}</span>
                </div>
              )}
              {visiblePullAbilities.length > 0 && (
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
                    collapsible
                  />
                </div>
              )}
              {bossBar}
              {timeline ? (
                <Timeline
                  rows={rows}
                  maxMs={axisMax}
                  axisPhases={axisPhases}
                  selectedUseKey={selectedUse ? useKey(selectedUse) : null}
                  onSelectUse={setSelectedUse}
                  onDeathClick={onTimelineDeathClick}
                  selectedAbilities={selectedAbilities}
                  onToggleSelect={toggleAbilitySelect}
                  onAbilityMenu={openAbilityMenu}
                />
              ) : (
                <div className="banner">{loading ? 'Loading…' : 'No data.'}</div>
              )}
            </>
          )}

          {section === 'deaths' && (
            <DeathsView
              deaths={deaths?.deaths ?? null}
              loading={deathsLoading}
              error={deathsError}
              playerFilter={deathPlayer}
              selectedDeathKey={selectedDeathKey}
              onSelectDeath={openDeath}
            />
          )}
        </main>
      </div>

      {deathDetail && (
        <DeathDrawer death={deathDetail} loading={detailLoading} error={detailError} onClose={closeDeath} />
      )}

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
// Encounter switcher — a compact boss-icon dropdown replacing the old centered title pill +
// overflowing chip row (comments.md #18: "by-boss selection is colliding with the title").
// ---------------------------------------------------------------------------
function EncounterSwitcher({
  report,
  encounterID,
  name,
  onSelect,
}: {
  report: ReportMeta;
  encounterID: number;
  name: string;
  onSelect: (id: number) => void;
}) {
  const [menu, setMenu] = useState<{ x: number; y: number } | null>(null);
  const many = report.encounters.length > 1;
  const items: MenuItem[] = report.encounters.map((enc) => ({
    label: `${enc.name}  (${enc.pulls.length})`,
    onClick: () => onSelect(enc.encounterID),
  }));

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
        <BossIcon encounterID={encounterID} name={name} size={20} />
        <span className="enc-switch-name">{name}</span>
        {many && <span className="enc-switch-caret">▾</span>}
      </button>
      {menu && (
        <ContextMenu x={menu.x} y={menu.y} title="Encounters" items={items} onClose={() => setMenu(null)} />
      )}
    </>
  );
}
