import { Fragment, useEffect, useRef, useState, type ReactNode } from 'react';
import type { CooldownUse, DamageTakenMark, PhaseMarker } from '@raid/core';
import { mmss, fmtAmount } from '../format.js';
import { useSpellTooltip } from './SpellTooltip.js';

/**
 * A marker the timeline can draw: a cooldown cast (M1) or a damage-taken instance (M3.1). Both share
 * `{ pullId, actorId, abilityId, abilityName, icon, offsetMs, durationMs? }`; `kind: 'damage'`
 * discriminates the damage variant (different tooltip + lethal/absorbed treatment).
 */
export type TimelineMark = CooldownUse | DamageTakenMark;

const isDamageMark = (m: TimelineMark): m is DamageTakenMark =>
  (m as DamageTakenMark).kind === 'damage';

export interface TimelineRow {
  id: string | number;
  /** Rich, caller-built label (pull info, or class-colored player name). */
  labelMain: ReactNode;
  labelSub?: ReactNode;
  /** Length of this row's pull in ms; area beyond is shaded "not in fight". */
  durationMs: number;
  uses: TimelineMark[];
  /** ms offsets of deaths to mark on this row. */
  deaths?: number[];
  /** Phase transitions to draw as vertical lines on this row. */
  phases?: PhaseMarker[];
  /** Optional left-edge accent (e.g. green for a kill pull). */
  accent?: string;
  /** Optional group label (e.g. role). A header row is drawn when it changes (by-pull view). */
  group?: string;
  /** Pin this row just below the time ruler so it stays visible while the rest scrolls (boss
      reference row in the by-player view). */
  sticky?: boolean;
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
  /** Placeholder for an empty row's track (defaults to the cooldown wording). */
  emptyLabel?: string;
}

const TICK_SEC = 30;

/** Label-column width in px — must match `--tl-label-w` in styles.css. */
const LABEL_W = 150;
const MIN_ZOOM = 1;
const MAX_ZOOM = 40;
/** Pointer travel (px) before a left-drag becomes a pan rather than a click. */
const DRAG_THRESHOLD = 4;

export function useKey(u: TimelineMark): string {
  return `${u.pullId}:${u.actorId}:${u.abilityId}:${u.offsetMs}`;
}

/**
 * Styled header for a damage mark's tooltip (the M3.1 stats), shown above the spell's Wowhead card
 * in the shared interactive tooltip. Lethal reads in the death-red data color.
 */
function damageHeader(m: DamageTakenMark): ReactNode {
  return (
    <div className="dmg-tip">
      <div className="dmg-tip-amt">
        {fmtAmount(m.amount)} <span className="dmg-tip-unit">taken</span>
        {m.hitCount > 1 ? <span className="dmg-tip-x"> ×{m.hitCount}</span> : null}
      </div>
      <div className="dmg-tip-meta">
        {m.overkill ? <span className="dmg-tip-lethal">LETHAL +{fmtAmount(m.overkill)}</span> : null}
        {m.absorbed ? <span>{fmtAmount(m.absorbed)} absorbed</span> : null}
        {m.unmitigatedAmount && m.unmitigatedAmount > m.amount ? (
          <span>{fmtAmount(m.unmitigatedAmount)} unmit</span>
        ) : null}
        {m.hitCount > 1 && m.durationMs ? <span>over {(m.durationMs / 1000).toFixed(1)}s</span> : null}
        <span>@ {mmss(m.offsetMs)}</span>
        {m.sourceName ? <span>from {m.sourceName}</span> : null}
      </div>
    </div>
  );
}

function pct(ms: number, maxMs: number): number {
  if (maxMs <= 0) return 0;
  return Math.min(100, Math.max(0, (ms / maxMs) * 100));
}

const clamp = (n: number, lo: number, hi: number) => Math.min(hi, Math.max(lo, n));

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
  emptyLabel,
}: Props) {
  const ticks: number[] = [];
  for (let t = 0; t <= maxMs; t += TICK_SEC * 1000) ticks.push(t);

  // ---- Ctrl+wheel zoom + left-drag pan ------------------------------------
  // The track is widened by `--tl-zoom` and panned by translating its content (`--tl-pan`), NOT by
  // scrolling. That keeps `.timeline` from ever becoming a scroll container, so the sticky time ruler
  // and boss reference row keep pinning to the page (the outer `.main` scroll). An overflow scroller
  // would become their nearest scroll container and capture that `position: sticky`, breaking the pin
  // whenever the user zooms. The label column stays put for free — only `.tl-track` is translated.
  const scrollRef = useRef<HTMLDivElement>(null);
  const [zoom, setZoom] = useState(1);
  const [panX, setPanX] = useState(0);
  const zoomRef = useRef(zoom);
  zoomRef.current = zoom;
  const panRef = useRef(panX);
  panRef.current = panX;
  const drag = useRef<{ startX: number; startPan: number; active: boolean; pointerId: number } | null>(null);
  const dragged = useRef(false);

  /** Max horizontal pan (px): how far the zoomed track overflows the timeline's right edge. */
  const panMax = (z: number) => {
    const el = scrollRef.current;
    return el ? Math.max(0, (el.clientWidth - LABEL_W) * (z - 1)) : 0;
  };

  // Ctrl+wheel zooms (anchored on the cursor); a horizontal wheel/trackpad swipe pans when zoomed.
  // Native, non-passive listener — React's synthetic onWheel is passive, so preventDefault() (to stop
  // the page zooming/scrolling) would be a no-op there.
  useEffect(() => {
    const el = scrollRef.current;
    if (!el) return;
    const onWheel = (e: WheelEvent) => {
      if (e.ctrlKey) {
        e.preventDefault();
        const z0 = zoomRef.current;
        const z1 = clamp(z0 * Math.exp(-e.deltaY * 0.0015), MIN_ZOOM, MAX_ZOOM);
        if (Math.abs(z1 - z0) < 1e-4) return;
        // Anchor the zoom on the cursor: keep the time under it stationary.
        const rect = el.getBoundingClientRect();
        const overTrack = Math.max(0, e.clientX - rect.left - LABEL_W); // px into the track under the cursor
        const trackX = panRef.current + overTrack; // px into the scaled track at z0
        setZoom(z1);
        setPanX(clamp(trackX * (z1 / z0) - overTrack, 0, (rect.width - LABEL_W) * (z1 - 1)));
      } else if (zoomRef.current > 1 && Math.abs(e.deltaX) > Math.abs(e.deltaY)) {
        // No scroll container to consume the horizontal swipe, so pan the track ourselves.
        e.preventDefault();
        setPanX((p) => clamp(p + e.deltaX, 0, panMax(zoomRef.current)));
      }
    };
    el.addEventListener('wheel', onWheel, { passive: false });
    return () => el.removeEventListener('wheel', onWheel);
  }, []);

  function onPointerDown(e: React.PointerEvent) {
    if (e.button !== 0 || zoomRef.current <= 1) return; // pan only when zoomed
    drag.current = { startX: e.clientX, startPan: panRef.current, active: false, pointerId: e.pointerId };
    dragged.current = false;
  }
  function onPointerMove(e: React.PointerEvent) {
    const d = drag.current;
    const el = scrollRef.current;
    if (!d || !el) return;
    const dx = e.clientX - d.startX;
    if (!d.active) {
      if (Math.abs(dx) < DRAG_THRESHOLD) return; // still might be a click
      d.active = true;
      dragged.current = true;
      el.classList.add('is-grabbing');
      el.setPointerCapture(d.pointerId);
    }
    setPanX(clamp(d.startPan - dx, 0, panMax(zoomRef.current)));
  }
  function endDrag() {
    const d = drag.current;
    const el = scrollRef.current;
    if (d?.active && el) {
      el.classList.remove('is-grabbing');
      if (el.hasPointerCapture(d.pointerId)) el.releasePointerCapture(d.pointerId);
    }
    drag.current = null;
  }
  // A drag ends with a synthetic click on whatever the pointer is over — swallow
  // it (capture phase) so panning doesn't select a cast or clear the selection.
  function onClickCapture(e: React.MouseEvent) {
    if (dragged.current) {
      e.preventDefault();
      e.stopPropagation();
      dragged.current = false;
    }
  }
  function resetZoom() {
    setZoom(1);
    setPanX(0);
  }

  // Interactive Wowhead tooltip shared across every cast marker (comments.md #14 pattern): hover a
  // cast → its live Wowhead tooltip, move into it and click through to the spell page. Portaled to
  // <body>, so it's never clipped by the scrolling timeline (the old CSS `.tl-tip` was — #11).
  const { anchorProps, tooltip } = useSpellTooltip();

  /** One cast marker (icon + time) with the shared interactive Wowhead tooltip. */
  const renderCast = (u: CooldownUse, idx: number) => {
    const key = useKey(u);
    const selected = selectedUseKey === key;
    const picked = selectedAbilities?.has(u.abilityId) ?? false;
    return (
      <button
        type="button"
        key={`${key}:${idx}`}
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
        {...anchorProps(u.variantId ?? u.abilityId)}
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
      </button>
    );
  };

  /**
   * One damage-taken marker (M3.1): the mechanic icon at hit time, an amount label, and a native
   * tooltip with the damage detail. A lethal hit (overkill) reads in the death-red data color; a
   * fully-absorbed hit reads dimmed/outlined ("landed but shielded"). Non-interactive (the mechanic
   * bar drives filtering); the faint coalesced-window bar is drawn by the shared duration-window pass.
   */
  const renderDamage = (m: DamageTakenMark, idx: number) => {
    const lethal = (m.overkill ?? 0) > 0;
    const absorbedOnly = m.amount === 0 && (m.absorbed ?? 0) > 0;
    return (
      <div
        key={`${useKey(m)}:${idx}`}
        className={`tl-cast tl-dmg${lethal ? ' tl-dmg-lethal' : ''}${absorbedOnly ? ' tl-dmg-absorbed' : ''}`}
        style={{ left: `${pct(m.offsetMs, maxMs)}%` }}
        {...anchorProps(m.abilityId, damageHeader(m))}
      >
        {m.icon ? (
          <span className="tl-cast-img">
            <img
              className="tl-cast-art"
              src={`https://wow.zamimg.com/images/wow/icons/large/${m.icon}.jpg`}
              alt=""
              draggable={false}
            />
          </span>
        ) : (
          <span className="tl-cast-img tl-cast-fallback" />
        )}
        <span className="tl-cast-time tl-dmg-amt">
          {fmtAmount(m.amount)}
          {m.hitCount > 1 ? `×${m.hitCount}` : ''}
        </span>
      </div>
    );
  };

  return (
    <div className="tl-wrap">
      {zoom > 1 && (
        <button
          type="button"
          className="tl-zoom-reset"
          onClick={resetZoom}
          title="Reset zoom (Ctrl+scroll to zoom · drag to pan)"
        >
          {zoom.toFixed(1)}× <span className="tl-zoom-reset-x">reset</span>
        </button>
      )}
      <div
        ref={scrollRef}
        className={`timeline${zoom > 1 ? ' is-zoomed' : ''}`}
        style={{ ['--tl-zoom' as string]: zoom, ['--tl-pan' as string]: `${panX}px` }}
        onPointerDown={onPointerDown}
        onPointerMove={onPointerMove}
        onPointerUp={endDrag}
        onPointerCancel={endDrag}
        onClickCapture={onClickCapture}
      >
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
        // Role/group header when the group changes (by-pull view).
        const showGroup = row.group != null && row.group !== rows[idx - 1]?.group;
        return (
        <Fragment key={row.id}>
        {showGroup && (
          <div className="tl-grouphead">
            <span>{row.group}</span>
          </div>
        )}
        <div className={`tl-row${row.sticky ? ' tl-row--sticky' : ''}`}>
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
            {/* markers — cooldown casts (M1) or damage-taken hits (M3.1) */}
            {row.uses.map((u, i) => (isDamageMark(u) ? renderDamage(u, i) : renderCast(u, i)))}
            {row.uses.length === 0 && <div className="tl-empty">{emptyLabel ?? 'no tracked casts'}</div>}
          </div>
        </div>
        </Fragment>
        );
      })}
      </div>
      {tooltip}
    </div>
  );
}
