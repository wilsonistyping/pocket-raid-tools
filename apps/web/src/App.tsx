import { useEffect, useMemo, useRef, useState } from 'react';
import type {
  CooldownUse,
  DeathReport,
  EncounterCooldownTimeline,
  EncounterDeaths,
  ReportMeta,
  Role,
} from '@raid/core';
import { api } from './api.js';
import { RosterSidebar, type RosterMember } from './components/RosterSidebar.js';
import { PullSidebar } from './components/PullSidebar.js';
import { PlayerHeader, type TrackedAbility } from './components/PlayerHeader.js';
import { SpellFilter } from './components/SpellFilter.js';
import { SpellIcon } from './components/SpellIcon.js';
import { TaxonomyEditor } from './components/TaxonomyEditor.js';
import { DeathsView } from './components/DeathsView.js';
import { DeathDrawer } from './components/DeathDrawer.js';
import { FaqFooter } from './components/FaqFooter.js';
import { ContextMenu, type MenuItem } from './components/ContextMenu.js';
import { Timeline, useKey, type TimelineRow } from './components/Timeline.js';
import { mmss, parseReportCode } from './format.js';
import { bossPctColor, classColor, classLabel, playerIconSlug } from './wow.js';

/** Top-level sections: per-player (across pulls), raid-wide (by pull), and deaths. */
type Section = 'byPlayer' | 'byPull' | 'deaths';

/** A real public progression report (Midnight Falls Mythic) — the M1 default view. */
const DEFAULT_REPORT = 'tHWrbwRdF68JxNLG';

const ROLE_ORDER: Record<Role, number> = { tank: 0, healer: 1, dps: 2 };
const ROLE_LABEL: Record<Role, string> = { tank: 'Tanks', healer: 'Healers', dps: 'DPS' };
const DIFFICULTY: Record<number, string> = { 1: 'LFR', 2: 'LFR', 3: 'Normal', 4: 'Heroic', 5: 'Mythic' };

function errMsg(e: unknown): string {
  return e instanceof Error ? e.message : String(e);
}

export function App() {
  const [reportCode, setReportCode] = useState(DEFAULT_REPORT);
  const [report, setReport] = useState<ReportMeta | null>(null);
  const [timeline, setTimeline] = useState<EncounterCooldownTimeline | null>(null);
  const [selectedEncounterId, setSelectedEncounterId] = useState<number | null>(null);

  const [loading, setLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const [section, setSection] = useState<Section>('byPlayer');
  const [selectedPullIdx, setSelectedPullIdx] = useState(0);
  const [selectedActorId, setSelectedActorId] = useState<number | null>(null);
  const [hiddenAbilities, setHiddenAbilities] = useState<Set<number>>(new Set());
  const [selectedAbilities, setSelectedAbilities] = useState<Set<number>>(new Set());
  const [abilityMenu, setAbilityMenu] = useState<{ x: number; y: number; targets: number[]; title: string } | null>(null);
  const [selectedUse, setSelectedUse] = useState<CooldownUse | null>(null);
  const [editorOpen, setEditorOpen] = useState(false);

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

  // ---- Data loading -------------------------------------------------------
  async function loadEncounter(
    code: string,
    encId: number,
    opts: { fresh?: boolean; keepSelection?: boolean } = {},
  ) {
    setError(null);
    try {
      const tl = await api.encounterCooldowns(code, encId, { fresh: opts.fresh });
      setTimeline(tl);
      setSelectedEncounterId(encId);
      // Deaths are loaded lazily per encounter; reset so the new encounter refetches on demand.
      detailCache.current.clear();
      setDeaths(null);
      setDeathsError(null);
      setSelectedDeathKey(null);
      setDeathDetail(null);
      if (!opts.keepSelection) {
        setSelectedPullIdx(0);
        setSelectedActorId(null);
        setSelectedUse(null);
        setDeathPlayer(null);
      }
    } catch (e) {
      setError(errMsg(e));
    }
  }

  /** Lazy-load the encounter's death list (list tier). Returns the loaded list (or null). */
  async function loadDeaths(opts: { fresh?: boolean } = {}): Promise<EncounterDeaths | null> {
    if (!report || selectedEncounterId == null) return null;
    if (deaths && !opts.fresh) return deaths;
    setDeathsLoading(true);
    setDeathsError(null);
    try {
      const d = await api.encounterDeaths(report.code, selectedEncounterId, { fresh: opts.fresh });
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
      if (!report || selectedEncounterId == null) return;
      const full = await api.deathDetail(report.code, selectedEncounterId, d.key);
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

  async function loadReport(input: string) {
    const code = parseReportCode(input);
    if (!code) return;
    // Collapse a pasted full WCL URL back to its bare code in the field.
    if (code !== reportCode) setReportCode(code);
    setLoading(true);
    setError(null);
    setTimeline(null);
    try {
      const meta = await api.report(code);
      setReport(meta);
      // Default to the most-pulled encounter — the boss being progressed.
      const enc = [...meta.encounters].sort((a, b) => b.pulls.length - a.pulls.length)[0];
      if (!enc) {
        setError('This report has no boss encounters.');
        return;
      }
      await loadEncounter(code, enc.encounterID);
    } catch (e) {
      setError(errMsg(e));
      setReport(null);
    } finally {
      setLoading(false);
    }
  }

  async function refresh() {
    if (!report || selectedEncounterId == null) return;
    setRefreshing(true);
    await loadEncounter(report.code, selectedEncounterId, { fresh: true, keepSelection: true });
    // loadEncounter clears deaths; if we're on the deaths tab, re-fetch them fresh too.
    if (section === 'deaths') await loadDeaths({ fresh: true });
    setRefreshing(false);
  }

  // Auto-load the default report once on mount.
  const didInit = useRef(false);
  useEffect(() => {
    if (didInit.current) return;
    didInit.current = true;
    void loadReport(DEFAULT_REPORT);
  }, []);

  // ---- Derived ------------------------------------------------------------
  const roster: RosterMember[] = useMemo(() => {
    const map = new Map<number, RosterMember>();
    for (const pull of timeline?.pulls ?? []) {
      for (const p of pull.players) {
        const ex = map.get(p.actorId);
        if (!ex) map.set(p.actorId, { actorId: p.actorId, name: p.name, class: p.class, spec: p.spec, role: p.role });
        else {
          if (!ex.class && p.class) ex.class = p.class;
          if (!ex.spec && p.spec) ex.spec = p.spec;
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

  // Lazily load deaths the first time the Deaths section is opened for this encounter.
  useEffect(() => {
    if (section === 'deaths' && !deaths && !deathsLoading && report && selectedEncounterId != null) {
      void loadDeaths();
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [section, deaths, deathsLoading, report, selectedEncounterId]);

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
    const map = new Map<number, TrackedAbility>();
    for (const pull of timeline.pulls) {
      const pl = pull.players.find((p) => p.actorId === selectedActorId);
      if (!pl) continue;
      for (const u of pl.uses) {
        if (!map.has(u.abilityId)) {
          map.set(u.abilityId, {
            abilityId: u.abilityId,
            abilityName: u.abilityName,
            category: u.category,
            lane: u.lane,
            icon: u.icon,
          });
        }
      }
    }
    return [...map.values()].sort(
      (a, b) => a.lane.localeCompare(b.lane) || a.abilityName.localeCompare(b.abilityName),
    );
  }, [timeline, selectedActorId]);

  const maxMs = useMemo(
    () => Math.max(1, ...(timeline?.pulls ?? []).map((p) => p.durationMs)),
    [timeline],
  );

  const rows: TimelineRow[] = useMemo(() => {
    if (!timeline) return [];
    const pass = (u: CooldownUse) => !hiddenAbilities.has(u.abilityId);

    if (section === 'byPull') {
      const pull = timeline.pulls[selectedPullIdx] ?? timeline.pulls[0];
      if (!pull) return [];
      return [...pull.players]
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
          labelSub: classLabel(p.class),
          durationMs: pull.durationMs,
          uses: p.uses.filter(pass),
          deaths: p.deaths,
          phases: pull.phases,
        }));
    }

    // acrossPulls: rows are pulls, for the one selected player.
    return timeline.pulls.map((pull) => {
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
  }, [timeline, section, selectedPullIdx, selectedActorId, hiddenAbilities]);

  const selectedPull = timeline?.pulls[selectedPullIdx] ?? null;
  const axisMax = section === 'byPull' ? (selectedPull?.durationMs ?? maxMs) : maxMs;
  const axisPhases = section === 'byPull' ? selectedPull?.phases : undefined;

  // Distinct abilities cast in the selected pull (the by-pull spell-selection filter).
  const pullAbilities = useMemo<TrackedAbility[]>(() => {
    if (!selectedPull) return [];
    const map = new Map<number, TrackedAbility>();
    for (const p of selectedPull.players) {
      for (const u of p.uses) {
        if (!map.has(u.abilityId)) {
          map.set(u.abilityId, {
            abilityId: u.abilityId,
            abilityName: u.abilityName,
            category: u.category,
            lane: u.lane,
            icon: u.icon,
          });
        }
      }
    }
    return [...map.values()].sort(
      (a, b) => a.lane.localeCompare(b.lane) || a.abilityName.localeCompare(b.abilityName),
    );
  }, [selectedPull]);

  // ---- Filter handlers (per-ability; lanes toggle a whole group) ----------
  function toggleAbility(abilityId: number) {
    setHiddenAbilities((prev) => {
      const next = new Set(prev);
      next.has(abilityId) ? next.delete(abilityId) : next.add(abilityId);
      return next;
    });
  }
  function toggleLane(abilityIds: number[], makeVisible: boolean) {
    setHiddenAbilities((prev) => {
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
    setHiddenAbilities(new Set(scopeAbilityIds.filter((id) => !keep.has(id))));
  }
  function filterOutAbilities(ids: number[]) {
    setHiddenAbilities((prev) => {
      const next = new Set(prev);
      for (const id of ids) next.add(id);
      return next;
    });
  }
  // Right-click an ability: act on the whole shift-selection if the clicked one is part of it.
  function openAbilityMenu(abilityId: number, name: string, x: number, y: number) {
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
      { label: n > 1 ? `Isolate these ${n}` : 'Isolate', onClick: () => isolateAbilities(t) },
      { label: n > 1 ? `Filter out these ${n}` : 'Filter out', onClick: () => filterOutAbilities(t) },
    ];
    if (selectedAbilities.size > 0)
      items.push({ label: `Clear selection (${selectedAbilities.size})`, onClick: () => setSelectedAbilities(new Set()) });
    return items;
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [abilityMenu, hiddenAbilities, selectedAbilities, scopeAbilityIds]);

  function onSubmitReport(e: React.FormEvent) {
    e.preventDefault();
    void loadReport(reportCode);
  }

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

  const difficulty = report?.encounters
    .find((e) => e.encounterID === selectedEncounterId)
    ?.pulls[0]?.difficulty;

  return (
    <div className="app">
      <header className="topbar">
        <div className="brand">
          <span className="brand-mark">◢◤</span>
          <span className="brand-name">
            <span className="brand-pocket">pocket</span> raid tools
          </span>
          <span className="tag">
            {section === 'byPlayer' ? 'by player' : section === 'byPull' ? 'by pull' : 'deaths'}
          </span>
        </div>
        <form className="report-form" onSubmit={onSubmitReport}>
          <input
            value={reportCode}
            onChange={(e) => setReportCode(e.target.value)}
            placeholder="WCL report code or URL"
            spellCheck={false}
          />
          <button type="submit">Load</button>
        </form>
        <button
          type="button"
          className="refresh"
          onClick={() => void refresh()}
          disabled={!report || refreshing}
          title="Re-fetch this encounter, bypassing the cache (for a live, in-progress report)"
        >
          <span className={refreshing ? 'spin' : ''}>⟳</span> Refresh
        </button>
        <button
          type="button"
          className="refresh"
          onClick={() => setEditorOpen(true)}
          title="Edit the tracked-ability taxonomy; discover abilities this report cast that aren't tracked yet"
        >
          Abilities
        </button>
      </header>

      {report && (
        <div className="context-bar">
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
          <div className="enc-chips">
            {report.encounters.length > 1 &&
              report.encounters.map((enc) => (
                <button
                  key={enc.encounterID}
                  className={`chip${selectedEncounterId === enc.encounterID ? ' is-active' : ''}`}
                  onClick={() => void loadEncounter(report.code, enc.encounterID)}
                >
                  {enc.name} <span className="chip-count">{enc.pulls.length}</span>
                </button>
              ))}
          </div>
          <div className="enc-pill">{timeline?.encounterName ?? report.title}</div>
          <div className="ctx-meta">
            {difficulty != null && <span className="ctx-diff">{DIFFICULTY[difficulty] ?? `Diff ${difficulty}`}</span>}
            {timeline && <span>{timeline.pulls.length} pulls</span>}
          </div>
        </div>
      )}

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

        <main className="main">
          {section === 'byPlayer' && (
            <>
              {selectedMember && (
                <PlayerHeader
                  member={selectedMember}
                  abilities={playerAbilities}
                  hiddenAbilities={hiddenAbilities}
                  onToggleAbility={toggleAbility}
                  onToggleLane={toggleLane}
                  selected={selectedAbilities}
                  onToggleSelect={toggleAbilitySelect}
                  onAbilityMenu={openAbilityMenu}
                  onLaneMenu={openLaneMenu}
                />
              )}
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
              {pullAbilities.length > 0 && (
                <div className="filter-card">
                  <SpellFilter
                    abilities={pullAbilities}
                    hidden={hiddenAbilities}
                    onToggleAbility={toggleAbility}
                    onToggleLane={toggleLane}
                    selected={selectedAbilities}
                    onToggleSelect={toggleAbilitySelect}
                    onAbilityMenu={openAbilityMenu}
                    onLaneMenu={openLaneMenu}
                  />
                </div>
              )}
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

      <FaqFooter />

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

      {editorOpen && (
        <TaxonomyEditor
          onClose={() => setEditorOpen(false)}
          onChanged={() => {
            // Taxonomy changed → rebuild the timeline (cooldowns are derived from it per request).
            if (report && selectedEncounterId != null) {
              void loadEncounter(report.code, selectedEncounterId, { keepSelection: true });
            }
          }}
        />
      )}
    </div>
  );
}
