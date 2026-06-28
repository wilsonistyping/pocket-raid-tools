import type { CooldownUse } from '@raid/core';
import { CATEGORY_META } from '../categories.js';
import { mmss } from '../format.js';

export interface TimelineRow {
  id: string | number;
  label: string;
  sublabel?: string;
  /** Length of this pull/row in ms; the area beyond it is shaded as "not in fight". */
  durationMs: number;
  uses: CooldownUse[];
  /** Optional left-edge accent color (e.g. green for a kill pull). */
  accent?: string;
}

interface Props {
  rows: TimelineRow[];
  /** Common time axis maximum (ms) shared by all rows so they align. */
  maxMs: number;
  selectedUseKey?: string | null;
  onSelectUse?: (use: CooldownUse) => void;
}

const TICK_SEC = 30;

export function useKey(u: CooldownUse): string {
  return `${u.pullId}:${u.actorId}:${u.abilityId}:${u.offsetMs}`;
}

function pct(ms: number, maxMs: number): number {
  if (maxMs <= 0) return 0;
  return Math.min(100, Math.max(0, (ms / maxMs) * 100));
}

export function Timeline({ rows, maxMs, selectedUseKey, onSelectUse }: Props) {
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
        </div>
      </div>

      {/* Rows */}
      {rows.map((row) => (
        <div className="tl-row" key={row.id}>
          <div className="tl-label" style={row.accent ? { borderLeftColor: row.accent } : undefined}>
            <span className="tl-label-main">{row.label}</span>
            {row.sublabel && <span className="tl-label-sub">{row.sublabel}</span>}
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
            {/* duration windows (faint bars behind markers) */}
            {row.uses.map((u) =>
              u.durationMs ? (
                <div
                  key={`win-${useKey(u)}`}
                  className="tl-window"
                  style={{
                    left: `${pct(u.offsetMs, maxMs)}%`,
                    width: `${pct(u.durationMs, maxMs)}%`,
                    backgroundColor: CATEGORY_META[u.category].color,
                  }}
                />
              ) : null,
            )}
            {/* markers */}
            {row.uses.map((u) => {
              const key = useKey(u);
              const selected = selectedUseKey === key;
              return (
                <button
                  type="button"
                  key={key}
                  className={`tl-marker${selected ? ' is-selected' : ''}`}
                  style={{
                    left: `${pct(u.offsetMs, maxMs)}%`,
                    backgroundColor: CATEGORY_META[u.category].color,
                  }}
                  title={`${u.abilityName} — ${mmss(u.offsetMs)} (${CATEGORY_META[u.category].label})`}
                  onClick={() => onSelectUse?.(u)}
                />
              );
            })}
            {row.uses.length === 0 && <div className="tl-empty">no tracked casts</div>}
          </div>
        </div>
      ))}
    </div>
  );
}
