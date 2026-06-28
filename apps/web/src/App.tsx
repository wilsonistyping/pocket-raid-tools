import { useEffect, useMemo, useRef, useState } from 'react';
import type { CooldownUse, EncounterCooldownTimeline, ReportMeta, Role } from '@raid/core';
import { api } from './api.js';
import { CATEGORY_META } from './categories.js';
import { RosterSidebar, type RosterMember } from './components/RosterSidebar.js';
import { PlayerHeader, type TrackedAbility } from './components/PlayerHeader.js';
import { SpellFilter } from './components/SpellFilter.js';
import { SpellIcon } from './components/SpellIcon.js';
import { Timeline, useKey, type TimelineRow } from './components/Timeline.js';
import { mmss } from './format.js';
import { bossPctColor, classColor, classIconSlug, classLabel } from './wow.js';

type ViewMode = 'acrossPulls' | 'byPull';

/** A real public progression report (Midnight Falls Mythic) — the M1 default view. */
const DEFAULT_REPORT = 'tHWrbwRdF68JxNLG';

const ROLE_ORDER: Record<Role, number> = { tank: 0, healer: 1, dps: 2 };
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

  const [view, setView] = useState<ViewMode>('acrossPulls');
  const [selectedPullIdx, setSelectedPullIdx] = useState(0);
  const [selectedActorId, setSelectedActorId] = useState<number | null>(null);
  const [hiddenAbilities, setHiddenAbilities] = useState<Set<number>>(new Set());
  const [selectedUse, setSelectedUse] = useState<CooldownUse | null>(null);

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
      if (!opts.keepSelection) {
        setSelectedPullIdx(0);
        setSelectedActorId(null);
        setSelectedUse(null);
      }
    } catch (e) {
      setError(errMsg(e));
    }
  }

  async function loadReport(code: string) {
    const c = code.trim();
    if (!c) return;
    setLoading(true);
    setError(null);
    setTimeline(null);
    try {
      const meta = await api.report(c);
      setReport(meta);
      // Default to the most-pulled encounter — the boss being progressed.
      const enc = [...meta.encounters].sort((a, b) => b.pulls.length - a.pulls.length)[0];
      if (!enc) {
        setError('This report has no boss encounters.');
        return;
      }
      await loadEncounter(c, enc.encounterID);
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
        if (!ex) map.set(p.actorId, { actorId: p.actorId, name: p.name, class: p.class, role: p.role });
        else {
          if (!ex.class && p.class) ex.class = p.class;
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

    if (view === 'byPull') {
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
          labelMain: (
            <span className="row-player">
              <SpellIcon slug={classIconSlug(p.class)} size={16} title={p.class} fallbackColor={classColor(p.class)} />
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
  }, [timeline, view, selectedPullIdx, selectedActorId, hiddenAbilities]);

  const selectedPull = timeline?.pulls[selectedPullIdx] ?? null;
  const axisMax = view === 'byPull' ? (selectedPull?.durationMs ?? maxMs) : maxMs;
  const axisPhases = view === 'byPull' ? selectedPull?.phases : undefined;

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

  function onSubmitReport(e: React.FormEvent) {
    e.preventDefault();
    void loadReport(reportCode);
  }

  // Context for the detail drawer.
  const useContext = useMemo(() => {
    if (!selectedUse || !timeline) return null;
    const pull = timeline.pulls.find((p) => p.pullId === selectedUse.pullId);
    const player = pull?.players.find((p) => p.actorId === selectedUse.actorId);
    return { pullLabel: pull?.label ?? '', playerName: player?.name ?? '', playerClass: player?.class };
  }, [selectedUse, timeline]);

  const difficulty = report?.encounters
    .find((e) => e.encounterID === selectedEncounterId)
    ?.pulls[0]?.difficulty;

  return (
    <div className="app">
      <header className="topbar">
        <div className="brand">
          <span className="brand-mark">◢◤</span>
          <span className="brand-name">raid-analyst</span>
          <span className="tag">cooldowns</span>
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
      </header>

      {report && (
        <div className="context-bar">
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
        <RosterSidebar members={roster} selectedActorId={selectedActorId} onSelect={setSelectedActorId} />

        <main className="main">
          <div className="view-toolbar">
            <div className="seg">
              <button className={view === 'acrossPulls' ? 'is-active' : ''} onClick={() => setView('acrossPulls')}>
                Across pulls
              </button>
              <button className={view === 'byPull' ? 'is-active' : ''} onClick={() => setView('byPull')}>
                By pull
              </button>
            </div>

            {view === 'byPull' && timeline && (
              <label className="picker">
                Pull
                <select value={selectedPullIdx} onChange={(e) => setSelectedPullIdx(Number(e.target.value))}>
                  {timeline.pulls.map((p, i) => (
                    <option key={p.pullId} value={i}>
                      {p.label}
                    </option>
                  ))}
                </select>
              </label>
            )}
          </div>

          {view === 'acrossPulls' && selectedMember && (
            <PlayerHeader
              member={selectedMember}
              abilities={playerAbilities}
              hiddenAbilities={hiddenAbilities}
              onToggleAbility={toggleAbility}
              onToggleLane={toggleLane}
            />
          )}

          {view === 'byPull' && pullAbilities.length > 0 && (
            <div className="filter-card">
              <SpellFilter
                abilities={pullAbilities}
                hidden={hiddenAbilities}
                onToggleAbility={toggleAbility}
                onToggleLane={toggleLane}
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
            />
          ) : (
            <div className="banner">{loading ? 'Loading…' : 'No data.'}</div>
          )}
        </main>
      </div>

      {selectedUse && useContext && (
        <div className="drawer">
          <button className="drawer-close" onClick={() => setSelectedUse(null)} title="Close">
            ×
          </button>
          <div className="drawer-head">
            <SpellIcon slug={selectedUse.icon} size={44} title={selectedUse.abilityName} fallbackColor={CATEGORY_META[selectedUse.category].color} />
            <div>
              <div className="drawer-title">{selectedUse.abilityName}</div>
              <span className="pill" style={{ backgroundColor: CATEGORY_META[selectedUse.category].color }}>
                {CATEGORY_META[selectedUse.category].label}
              </span>
            </div>
          </div>
          <dl className="drawer-meta">
            <dt>Player</dt>
            <dd style={{ color: classColor(useContext.playerClass) }}>{useContext.playerName}</dd>
            <dt>Pull</dt>
            <dd>{useContext.pullLabel}</dd>
            <dt>Cast at</dt>
            <dd>{mmss(selectedUse.offsetMs)}</dd>
            {selectedUse.durationMs ? (
              <>
                <dt>Window</dt>
                <dd>{Math.round(selectedUse.durationMs / 1000)}s</dd>
              </>
            ) : null}
          </dl>
        </div>
      )}
    </div>
  );
}
