import type { TimelinePull } from '@raid/core';
import { bossPctColor } from '../wow.js';
import { mmss } from '../format.js';

interface Props {
  pulls: TimelinePull[];
  selectedPullIdx: number;
  onSelect: (idx: number) => void;
}

/**
 * The by-pull section's left rail: a list of pulls to pick from (the raid-wide counterpart of the
 * roster rail). Each row shows pull #, boss-% (color-coded by progress — data), duration, phase,
 * and a death count, mirroring the Consistency pull list. Selecting a pull drives the raid timeline.
 */
export function PullSidebar({ pulls, selectedPullIdx, onSelect }: Props) {
  return (
    <aside className="roster pull-rail">
      <div className="roster-group-label">Pulls</div>
      {pulls.map((p, i) => {
        const color = bossPctColor(p.fightPercentage, p.kill);
        const active = i === selectedPullIdx;
        const deaths = p.players.reduce((n, pl) => n + (pl.deaths?.length ?? 0), 0);
        const lastPhase = p.phases.length ? p.phases[p.phases.length - 1]!.name : 'P1';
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
      {pulls.length === 0 && <div className="roster-empty">No pulls</div>}
    </aside>
  );
}
