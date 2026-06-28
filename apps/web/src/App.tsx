import { useEffect, useMemo, useState } from 'react';
import type { AbilityCategory, CooldownUse, EncounterCooldownTimeline, ReportMeta } from '@raid/core';
import { api } from './api.js';
import { ALL_CATEGORIES, CATEGORY_META, LANES } from './categories.js';
import { Timeline, useKey, type TimelineRow } from './components/Timeline.js';
import { mmss } from './format.js';

type ViewMode = 'acrossPulls' | 'byPull';

interface RosterMember {
  actorId: number;
  name: string;
  class?: string;
}

export function App() {
  const [timeline, setTimeline] = useState<EncounterCooldownTimeline | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  // Live-report inputs (optional; demo loads by default).
  const [reportCode, setReportCode] = useState('');
  const [report, setReport] = useState<ReportMeta | null>(null);

  const [view, setView] = useState<ViewMode>('acrossPulls');
  const [selectedPullIdx, setSelectedPullIdx] = useState(0);
  const [selectedActorId, setSelectedActorId] = useState<number | null>(null);
  const [enabled, setEnabled] = useState<Set<AbilityCategory>>(new Set(ALL_CATEGORIES));
  const [selectedUse, setSelectedUse] = useState<CooldownUse | null>(null);

  // Load the demo timeline on first paint so there's always something to see.
  useEffect(() => {
    let alive = true;
    api
      .demoCooldowns()
      .then((tl) => {
        if (!alive) return;
        setTimeline(tl);
      })
      .catch((e: unknown) => alive && setError(e instanceof Error ? e.message : String(e)))
      .finally(() => alive && setLoading(false));
    return () => {
      alive = false;
    };
  }, []);

  const roster: RosterMember[] = useMemo(() => {
    const map = new Map<number, RosterMember>();
    for (const pull of timeline?.pulls ?? []) {
      for (const p of pull.players) {
        if (!map.has(p.actorId)) map.set(p.actorId, { actorId: p.actorId, name: p.name, class: p.class });
      }
    }
    return [...map.values()].sort((a, b) => a.name.localeCompare(b.name));
  }, [timeline]);

  // Default the selected player once a roster exists.
  useEffect(() => {
    if (selectedActorId == null && roster.length > 0) setSelectedActorId(roster[0]!.actorId);
  }, [roster, selectedActorId]);

  const maxMs = useMemo(
    () => Math.max(1, ...(timeline?.pulls ?? []).map((p) => p.durationMs)),
    [timeline],
  );

  const rows: TimelineRow[] = useMemo(() => {
    if (!timeline) return [];
    const pass = (u: CooldownUse) => enabled.has(u.category);

    if (view === 'byPull') {
      const pull = timeline.pulls[selectedPullIdx] ?? timeline.pulls[0];
      if (!pull) return [];
      return pull.players
        .slice()
        .sort((a, b) => a.name.localeCompare(b.name))
        .map((p) => ({
          id: p.actorId,
          label: p.name,
          sublabel: p.class,
          durationMs: pull.durationMs,
          uses: p.uses.filter(pass),
        }));
    }

    // acrossPulls: rows are pulls, for the one selected player.
    return timeline.pulls.map((pull) => {
      const player = pull.players.find((p) => p.actorId === selectedActorId);
      const [main, ...rest] = pull.label.split(' — ');
      return {
        id: pull.pullId,
        label: main ?? pull.label,
        sublabel: rest.join(' — '),
        durationMs: pull.durationMs,
        uses: (player?.uses ?? []).filter(pass),
        accent: pull.kill ? '#4caf50' : undefined,
      };
    });
  }, [timeline, view, selectedPullIdx, selectedActorId, enabled]);

  const axisMax = view === 'byPull' ? (timeline?.pulls[selectedPullIdx]?.durationMs ?? maxMs) : maxMs;

  function toggleCategory(cat: AbilityCategory) {
    setEnabled((prev) => {
      const next = new Set(prev);
      if (next.has(cat)) next.delete(cat);
      else next.add(cat);
      return next;
    });
  }

  function toggleLane(categories: AbilityCategory[]) {
    setEnabled((prev) => {
      const next = new Set(prev);
      const allOn = categories.every((c) => next.has(c));
      for (const c of categories) {
        if (allOn) next.delete(c);
        else next.add(c);
      }
      return next;
    });
  }

  async function loadReport(e: React.FormEvent) {
    e.preventDefault();
    const code = reportCode.trim();
    if (!code) return;
    setLoading(true);
    setError(null);
    try {
      const meta = await api.report(code);
      setReport(meta);
      const first = meta.encounters[0];
      if (first) await loadEncounter(code, first.encounterID);
      else setError('This report has no boss encounters.');
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setLoading(false);
    }
  }

  async function loadEncounter(code: string, encounterID: number) {
    setLoading(true);
    setError(null);
    try {
      const tl = await api.encounterCooldowns(code, encounterID);
      setTimeline(tl);
      setSelectedPullIdx(0);
      setSelectedActorId(null);
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setLoading(false);
    }
  }

  async function loadDemo() {
    setLoading(true);
    setError(null);
    setReport(null);
    try {
      setTimeline(await api.demoCooldowns());
      setSelectedPullIdx(0);
      setSelectedActorId(null);
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setLoading(false);
    }
  }

  return (
    <div className="app">
      <header className="app-header">
        <div className="brand">
          <h1>raid-analyst</h1>
          <span className="tag">cooldown timeline · v1</span>
        </div>
        <form className="report-form" onSubmit={loadReport}>
          <input
            value={reportCode}
            onChange={(e) => setReportCode(e.target.value)}
            placeholder="WCL report code (e.g. a1B2c3…)"
            spellCheck={false}
          />
          <button type="submit">Load report</button>
          <button type="button" className="ghost" onClick={loadDemo}>
            Demo data
          </button>
        </form>
      </header>

      {report && report.encounters.length > 0 && (
        <div className="encounter-bar">
          <span className="muted">{report.title}</span>
          <div className="chip-row">
            {report.encounters.map((enc) => (
              <button
                key={enc.encounterID}
                className={`chip${timeline?.encounterID === enc.encounterID ? ' is-active' : ''}`}
                onClick={() => loadEncounter(report.code, enc.encounterID)}
              >
                {enc.name} <span className="chip-count">{enc.pulls.length}</span>
              </button>
            ))}
          </div>
        </div>
      )}

      {error && <div className="banner error">{error}</div>}

      {timeline && (
        <main className="content">
          <div className="toolbar">
            <div className="seg">
              <button
                className={view === 'acrossPulls' ? 'is-active' : ''}
                onClick={() => setView('acrossPulls')}
              >
                Across pulls
              </button>
              <button
                className={view === 'byPull' ? 'is-active' : ''}
                onClick={() => setView('byPull')}
              >
                By pull
              </button>
            </div>

            {view === 'acrossPulls' ? (
              <label className="picker">
                Player
                <select
                  value={selectedActorId ?? ''}
                  onChange={(e) => setSelectedActorId(Number(e.target.value))}
                >
                  {roster.map((m) => (
                    <option key={m.actorId} value={m.actorId}>
                      {m.name}
                      {m.class ? ` (${m.class})` : ''}
                    </option>
                  ))}
                </select>
              </label>
            ) : (
              <label className="picker">
                Pull
                <select
                  value={selectedPullIdx}
                  onChange={(e) => setSelectedPullIdx(Number(e.target.value))}
                >
                  {timeline.pulls.map((p, i) => (
                    <option key={p.pullId} value={i}>
                      {p.label}
                    </option>
                  ))}
                </select>
              </label>
            )}

            <div className="lanes">
              {LANES.map((lane) => {
                const allOn = lane.categories.every((c) => enabled.has(c));
                return (
                  <button
                    key={lane.kind}
                    className={`lane-toggle${allOn ? ' is-on' : ''}`}
                    onClick={() => toggleLane(lane.categories)}
                  >
                    {lane.label}
                  </button>
                );
              })}
            </div>
          </div>

          <div className="legend">
            {ALL_CATEGORIES.map((cat) => (
              <button
                key={cat}
                className={`legend-chip${enabled.has(cat) ? '' : ' is-off'}`}
                onClick={() => toggleCategory(cat)}
              >
                <span className="swatch" style={{ backgroundColor: CATEGORY_META[cat].color }} />
                {CATEGORY_META[cat].label}
              </button>
            ))}
          </div>

          <h2 className="enc-title">
            {timeline.encounterName}
            <span className="muted">
              {' · '}
              {view === 'acrossPulls'
                ? `${roster.find((m) => m.actorId === selectedActorId)?.name ?? ''} across ${timeline.pulls.length} pulls`
                : timeline.pulls[selectedPullIdx]?.label}
            </span>
          </h2>

          <Timeline
            rows={rows}
            maxMs={axisMax}
            selectedUseKey={selectedUse ? useKey(selectedUse) : null}
            onSelectUse={setSelectedUse}
          />

          {selectedUse && (
            <div className="detail">
              <strong>{selectedUse.abilityName}</strong>
              <span className="pill" style={{ backgroundColor: CATEGORY_META[selectedUse.category].color }}>
                {CATEGORY_META[selectedUse.category].label}
              </span>
              <span className="muted">at {mmss(selectedUse.offsetMs)}</span>
              {selectedUse.durationMs ? (
                <span className="muted">· {Math.round(selectedUse.durationMs / 1000)}s window</span>
              ) : null}
            </div>
          )}
        </main>
      )}

      {loading && !timeline && <div className="banner">Loading…</div>}
    </div>
  );
}
