import { Fragment, type ReactNode } from 'react';
import type { CooldownUse, PhaseMarker } from '@raid/core';
import { mmss } from '../format.js';

export interface TimelineRow {
  id: string | number;
  /** Rich, caller-built label (pull info, or class-colored player name). */
  labelMain: ReactNode;
  labelSub?: ReactNode;
  /** Length of this row's pull in ms; area beyond is shaded "not in fight". */
  durationMs: number;
  uses: CooldownUse[];
  /** ms offsets of deaths to mark on this row. */
  deaths?: number[];
  /** Phase transitions to draw as vertical lines on this row. */
  phases?: PhaseMarker[];
  /** Optional left-edge accent (e.g. green for a kill pull). */
  accent?: string;
  /** Optional group label (e.g. role). A header row is drawn when it changes (by-pull view). */
  group?: string;
}

interface Props {
  rows: TimelineRow[];
  /** Shared time-axis maximum (ms) so every row aligns. */
  maxMs: number;
  /** Labeled phase ticks for the axis header (used in by-pull mode). */
  axisPhases?: PhaseMarker[];
  selectedUseKey?: string | null;
  onSelectUse?: (use: CooldownUse) => void;
  /** Click a death skull → open its M2 detail (rowId + death offset identify the death). */
  onDeathClick?: (rowId: string | number, offsetMs: number) => void;
  /** Abilities picked for a batch filter operation (shift-click). */
  selectedAbilities?: Set<number>;
  /** Shift-click a cast → toggle its ability in the batch selection. */
  onToggleSelect?: (abilityId: number) => void;
  /** Right-click a cast → open the isolate/filter-out menu. */
  onAbilityMenu?: (abilityId: number, name: string, x: number, y: number) => void;
}

const TICK_SEC = 30;

export function useKey(u: CooldownUse): string {
  return `${u.pullId}:${u.actorId}:${u.abilityId}:${u.offsetMs}`;
}

function pct(ms: number, maxMs: number): number {
  if (maxMs <= 0) return 0;
  return Math.min(100, Math.max(0, (ms / maxMs) * 100));
}

export function Timeline({
  rows,
  maxMs,
  axisPhases,
  selectedUseKey,
  onSelectUse,
  onDeathClick,
  selectedAbilities,
  onToggleSelect,
  onAbilityMenu,
}: Props) {
  const ticks: number[] = [];
  for (let t = 0; t <= maxMs; t += TICK_SEC * 1000) ticks.push(t);

  return (
    <div className="timeline">
      {/* Axis */}
      <div className="tl-row tl-axis">
        <div className="tl-label" />
        <div className="tl-track">
          {ticks.map((t) => (
            <div key={t} className="tl-tick" style={{ left: `${pct(t, maxMs)}%` }}>
              <span>{mmss(t)}</span>
            </div>
          ))}
          {axisPhases?.map((ph, i) => (
            <div key={`ap-${i}`} className="tl-phase-axis" style={{ left: `${pct(ph.offsetMs, maxMs)}%` }}>
              <span>{ph.name}</span>
            </div>
          ))}
        </div>
      </div>

      {/* Rows */}
      {rows.map((row, idx) => {
        // Per-row cast counts so repeated abilities get a "#n" in the tooltip.
        const castTotals = new Map<string, number>();
        for (const u of row.uses) {
          const k = `${row.id}:${u.abilityId}`;
          castTotals.set(k, (castTotals.get(k) ?? 0) + 1);
        }
        const seen = new Map<string, number>();
        const castOrdinals = row.uses.map((u) => {
          const k = `${row.id}:${u.abilityId}`;
          const n = (seen.get(k) ?? 0) + 1;
          seen.set(k, n);
          return n;
        });
        // Role/group header when the group changes (by-pull view).
        const showGroup = row.group != null && row.group !== rows[idx - 1]?.group;
        return (
        <Fragment key={row.id}>
        {showGroup && (
          <div className="tl-grouphead">
            <span>{row.group}</span>
          </div>
        )}
        <div className="tl-row">
          <div
            className="tl-label"
            style={row.accent ? { borderLeftColor: row.accent } : undefined}
          >
            <span className="tl-label-main">{row.labelMain}</span>
            {row.labelSub != null && <span className="tl-label-sub">{row.labelSub}</span>}
          </div>
          <div className="tl-track">
            {/* gridlines */}
            {ticks.map((t) => (
              <div key={t} className="tl-grid" style={{ left: `${pct(t, maxMs)}%` }} />
            ))}
            {/* shaded region beyond this pull's end */}
            {row.durationMs < maxMs && (
              <div
                className="tl-beyond"
                style={{ left: `${pct(row.durationMs, maxMs)}%`, right: 0 }}
                title={`Pull ended at ${mmss(row.durationMs)}`}
              />
            )}
            {/* phase lines */}
            {row.phases?.map((ph, i) => (
              <div
                key={`ph-${i}`}
                className="tl-phase"
                style={{ left: `${pct(ph.offsetMs, maxMs)}%` }}
                title={`${ph.name} — ${mmss(ph.offsetMs)}`}
              />
            ))}
            {/* duration windows (faint neutral bars behind icons) */}
            {row.uses.map((u, wi) =>
              u.durationMs ? (
                <div
                  key={`win-${useKey(u)}-${wi}`}
                  className="tl-window"
                  style={{
                    left: `${pct(u.offsetMs, maxMs)}%`,
                    width: `${pct(u.durationMs, maxMs)}%`,
                  }}
                />
              ) : null,
            )}
            {/* death markers (clickable → M2 detail when a handler is provided) */}
            {row.deaths?.map((d, i) =>
              onDeathClick ? (
                <button
                  key={`d-${i}`}
                  type="button"
                  className="tl-death tl-death-btn"
                  style={{ left: `${pct(d, maxMs)}%` }}
                  title={`Died at ${mmss(d)} — open death detail`}
                  onClick={() => onDeathClick(row.id, d)}
                >
                  <span className="tl-skull">💀</span>
                </button>
              ) : (
                <div key={`d-${i}`} className="tl-death" style={{ left: `${pct(d, maxMs)}%` }} title={`Died at ${mmss(d)}`}>
                  <span className="tl-skull">💀</span>
                </div>
              ),
            )}
            {/* cast icons */}
            {row.uses.map((u, i) => {
              const key = useKey(u);
              const selected = selectedUseKey === key;
              const total = castTotals.get(`${row.id}:${u.abilityId}`) ?? 1;
              const ord = castOrdinals[i] ?? 1;
              const endMs = u.durationMs ? u.offsetMs + u.durationMs : null;
              const picked = selectedAbilities?.has(u.abilityId) ?? false;
              return (
                <button
                  type="button"
                  key={`${key}:${i}`}
                  className={`tl-cast${selected ? ' is-selected' : ''}${picked ? ' is-picked' : ''}`}
                  style={{ left: `${pct(u.offsetMs, maxMs)}%` }}
                  onClick={(e) =>
                    e.shiftKey && onToggleSelect ? onToggleSelect(u.abilityId) : onSelectUse?.(u)
                  }
                  onContextMenu={
                    onAbilityMenu
                      ? (e) => {
                          e.preventDefault();
                          onAbilityMenu(u.abilityId, u.abilityName, e.clientX, e.clientY);
                        }
                      : undefined
                  }
                >
                  {u.icon ? (
                    <span className="tl-cast-img">
                      <img
                        className="tl-cast-art"
                        src={`https://wow.zamimg.com/images/wow/icons/large/${u.icon}.jpg`}
                        alt=""
                        draggable={false}
                      />
                    </span>
                  ) : (
                    <span className="tl-cast-img tl-cast-fallback" />
                  )}
                  <span className="tl-cast-time">{mmss(u.offsetMs)}</span>
                  {/* concise hover tooltip — name (+ occurrence) and active window */}
                  <span className="tl-tip" role="tooltip">
                    <span className="tl-tip-name">
                      {u.abilityName}
                      {total > 1 ? ` #${ord}` : ''}
                    </span>
                    <span className="tl-tip-time">
                      {endMs != null ? `${mmss(u.offsetMs)} – ${mmss(endMs)}` : mmss(u.offsetMs)}
                    </span>
                  </span>
                </button>
              );
            })}
            {row.uses.length === 0 && <div className="tl-empty">no tracked casts</div>}
          </div>
        </div>
        </Fragment>
        );
      })}
    </div>
  );
}
