import { useState } from 'react';
import type { TimelinePull } from '@raid/core';
import { bossPctColor } from '../wow.js';
import { mmss } from '../format.js';

interface Props {
  pulls: TimelinePull[];
  selectedPullIdx: number;
  onSelect: (idx: number) => void;
}

/** The furthest phase the raid reached in a pull (last transition, or P1 if none). */
function reachedPhase(p: TimelinePull): string {
  return p.phases.length ? p.phases[p.phases.length - 1]!.name : 'P1';
}
/** Numeric order for a phase token like "P2" (non-numeric phases sort last). */
function phaseNum(name: string): number {
  const n = Number(name.replace(/^P/i, ''));
  return Number.isFinite(n) ? n : 999;
}

/**
 * The by-pull section's left rail: a list of pulls to pick from (the raid-wide counterpart of the
 * roster rail). Each row shows pull #, boss-% (color-coded by progress — data), duration, phase,
 * and a death count. A "Phase" toggle additionally groups the pulls by the phase they reached
 * (P1 / P2 / P3 …), so progress tiers cluster together. Selecting a pull drives the raid timeline.
 */
export function PullSidebar({ pulls, selectedPullIdx, onSelect }: Props) {
  const [groupByPhase, setGroupByPhase] = useState(false);

  const distinctPhases = new Set(pulls.map(reachedPhase));
  const canGroup = distinctPhases.size > 1; // grouping is pointless on a single-phase encounter
  const grouped = groupByPhase && canGroup;

  // Build display groups: one per reached-phase (ascending) when grouping, else a single list.
  // Each item keeps its original index so the selection/handler stay correct.
  type Item = { p: TimelinePull; i: number };
  let groups: Array<{ label: string | null; items: Item[] }>;
  if (grouped) {
    const byPhase = new Map<string, Item[]>();
    pulls.forEach((p, i) => {
      const ph = reachedPhase(p);
      const arr = byPhase.get(ph);
      if (arr) arr.push({ p, i });
      else byPhase.set(ph, [{ p, i }]);
    });
    groups = [...byPhase.entries()]
      .sort((a, b) => phaseNum(a[0]) - phaseNum(b[0]))
      .map(([label, items]) => ({ label, items }));
  } else {
    groups = [{ label: null, items: pulls.map((p, i) => ({ p, i })) }];
  }

  return (
    <aside className="roster pull-rail">
      <div className="pull-rail-head">
        <span className="roster-group-label">Pulls</span>
        {canGroup && (
          <button
            className={`pull-group-toggle${grouped ? ' is-active' : ''}`}
            onClick={() => setGroupByPhase((v) => !v)}
            title="Group pulls by the phase reached"
          >
            By phase
          </button>
        )}
      </div>

      {groups.map((g) => (
        <div className="pull-group" key={g.label ?? 'all'}>
          {g.label && (
            <div className="roster-group-label pull-phase-label">
              {g.label} <span className="pull-phase-count">{g.items.length}</span>
            </div>
          )}
          {g.items.map(({ p, i }) => {
            const color = bossPctColor(p.fightPercentage, p.kill);
            const active = i === selectedPullIdx;
            const deaths = p.players.reduce((n, pl) => n + (pl.deaths?.length ?? 0), 0);
            const lastPhase = reachedPhase(p);
            return (
              <button
                key={p.pullId}
                className={`pull-row${active ? ' is-active' : ''}`}
                style={active ? { borderLeftColor: color } : undefined}
                onClick={() => onSelect(i)}
                title={p.label}
              >
                <span className="pull-row-num">#{p.pullNumber}</span>
                <span className="pull-row-pct" style={{ color }}>
                  {p.kill ? 'Kill' : p.fightPercentage != null ? `${p.fightPercentage}%` : '—'}
                </span>
                <span className="pull-row-meta">
                  {mmss(p.durationMs)} · {lastPhase}
                  {deaths > 0 && <span className="pull-row-deaths"> · {deaths}💀</span>}
                </span>
              </button>
            );
          })}
        </div>
      ))}
      {pulls.length === 0 && <div className="roster-empty">No pulls</div>}
    </aside>
  );
}
