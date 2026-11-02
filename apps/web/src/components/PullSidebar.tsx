import { useState } from 'react';
import type { SegmentMarker, TimelinePull } from '@raid/core';
import { bossPctColor, keystoneResultColor, keystoneResultLabel } from '../wow.js';
import { healthPct, mmss, pct2sf, progressPct } from '../format.js';
import { useBreakpoint } from '../responsive.js';

/**
 * The pull-level fields the rail renders — shared by the cooldown ({@link TimelinePull}) and the
 * damage-taken (`PullDamageTimeline`) timelines, which differ only in their per-player payload. So
 * the rail drives either view's by-pull selection.
 */
type PullRowInfo = Pick<
  TimelinePull,
  'pullId' | 'pullNumber' | 'label' | 'kill' | 'fightPercentage' | 'bossPercentage' | 'durationMs' | 'phases'
> &
  Partial<Pick<TimelinePull, 'keystone' | 'segments'>>;

interface Props {
  pulls: PullRowInfo[];
  selectedPullIdx: number;
  onSelect: (idx: number) => void;
  /** Dungeon runs (SPEC-MPLUS): the selected run's segments, listed for jump/focus. */
  segments?: SegmentMarker[];
  /** The focused segment id (zoomed + enemy row shown), or null for the full run. */
  focusSegmentId?: number | null;
  /** Toggle segment focus (same id again = back to the full run). */
  onFocusSegment?: (id: number | null) => void;
}

/**
 * The furthest phase the raid reached in a pull: its display label plus the WCL phase `id`
 * (chronological, 1-based) to order by — so a named phase like "Intermission" sorts by when it
 * actually happens, not by parsing its label. Falls back to P1/id 1 when there were no transitions.
 */
function reachedPhase(p: PullRowInfo): { label: string; id: number } {
  const last = p.phases[p.phases.length - 1];
  return last ? { label: last.name, id: last.id } : { label: 'P1', id: 1 };
}

/**
 * The by-pull section's left rail: a list of pulls to pick from (the raid-wide counterpart of the
 * roster rail). Each row shows pull #, boss-% (color-coded by progress — data), duration, and
 * phase. A "Phase" toggle additionally groups the pulls by the phase they reached
 * (P1 / P2 / P3 …), so progress tiers cluster together. Selecting a pull drives the raid timeline.
 *
 * Dungeon runs swap the boss-% for the keystone result (+22 Timed, color = result) and list the
 * selected run's pack/boss segments below: tapping one focuses the timeline on that segment
 * (zoom + enemy ability row); tapping it again returns to the full run (SPEC-MPLUS §6).
 */
export function PullSidebar({
  pulls,
  selectedPullIdx,
  onSelect,
  segments,
  focusSegmentId,
  onFocusSegment,
}: Props) {
  const [groupByPhase, setGroupByPhase] = useState(true);
  // Dense-timeline parity: the phone dropdown folds boss % to 2 significant figures like the chip
  // it drops from and the by-player row labels; desktop/tablet keep full precision.
  const tier = useBreakpoint();
  const dungeon = pulls.some((p) => p.keystone != null);

  const distinctPhases = new Set(pulls.map((p) => reachedPhase(p).id));
  const canGroup = distinctPhases.size > 1; // grouping is pointless on a single-phase encounter
  const grouped = groupByPhase && canGroup;

  // Build display groups: one per reached-phase (chronological by WCL phase id) when grouping,
  // else a single list. Each item keeps its original index so the selection/handler stay correct.
  type Item = { p: PullRowInfo; i: number };
  let groups: Array<{ label: string | null; items: Item[] }>;
  if (grouped) {
    const byPhase = new Map<number, { label: string; items: Item[] }>();
    pulls.forEach((p, i) => {
      const { label, id } = reachedPhase(p);
      const entry = byPhase.get(id);
      if (entry) entry.items.push({ p, i });
      else byPhase.set(id, { label, items: [{ p, i }] });
    });
    groups = [...byPhase.entries()]
      .sort((a, b) => a[0] - b[0])
      .map(([, { label, items }]) => ({ label, items }));
  } else {
    groups = [{ label: null, items: pulls.map((p, i) => ({ p, i })) }];
  }

  return (
    <aside className="roster pull-rail">
      <div className="pull-rail-head">
        <span className="roster-group-label">{dungeon ? 'Runs' : 'Pulls'}</span>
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
            <div className="roster-group-label pull-phase-label">{g.label}</div>
          )}
          {g.items.map(({ p, i }) => {
            const ks = p.keystone;
            const pct = healthPct(p);
            const color = ks ? keystoneResultColor(ks.result) : bossPctColor(progressPct(p), p.kill);
            const active = i === selectedPullIdx;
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
                  {ks
                    ? `+${ks.level}`
                    : p.kill
                      ? 'Kill'
                      : pct == null
                        ? '—'
                        : tier === 'phone'
                          ? `${pct2sf(pct)}%`
                          : `${pct}%`}
                </span>
                <span className="pull-row-meta">
                  {mmss(p.durationMs)} · {ks ? keystoneResultLabel(ks.result, ks.bonus) : reachedPhase(p).label}
                </span>
              </button>
            );
          })}
        </div>
      ))}
      {pulls.length === 0 && <div className="roster-empty">No pulls</div>}

      {dungeon && (segments?.length ?? 0) > 0 && onFocusSegment && (
        <div className="seg-rail">
          <div className="pull-rail-head">
            <span className="roster-group-label">Segments</span>
            {focusSegmentId != null && (
              <button
                className="pull-group-toggle is-active"
                onClick={() => onFocusSegment(null)}
                title="Back to the full run"
              >
                Full run
              </button>
            )}
          </div>
          {segments!.map((s) => {
            const focused = s.id === focusSegmentId;
            return (
              <button
                key={s.id}
                className={`pull-row seg-row${s.boss ? ' seg-row--boss' : ''}${focused ? ' is-active' : ''}`}
                onClick={() => onFocusSegment(focused ? null : s.id)}
                title={
                  focused
                    ? `${s.name}: back to the full run`
                    : `${s.name}: focus this segment${s.enemyActorIds.length ? ' (shows its casts)' : ''}`
                }
              >
                <span className="seg-row-name">{s.name}</span>
                <span className="pull-row-meta">{mmss(s.endMs - s.startMs)}</span>
              </button>
            );
          })}
        </div>
      )}
    </aside>
  );
}
