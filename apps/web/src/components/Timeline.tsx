import { Fragment, useEffect, useLayoutEffect, useRef, useState, type ReactNode } from 'react';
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

/**
 * A damage mark whose coalesced window is long enough to read as *sustained* (a DoT/debuff held over
 * time) rather than a burst. Sustained marks render as duration BANDS (window + dps), bursts as point
 * icons (the hit amount). Scoped to damage marks only, so cooldown casts are never re-rendered as
 * bands and the M1 timeline is unchanged.
 */
const SUSTAINED_MS = 3000;
/** The point-marker (burst / cast) lane height — matches the timeline's base row height. */
const BURST_LANE_H = 25;
/** Each stacked sustained-band sub-lane. */
const BAND_H = 16;

/** Contiguous reapplications of one mechanic merged within this gap render as a single band. */
const BAND_MERGE_GAP = 8000;

const isSustainedMark = (m: TimelineMark): m is DamageTakenMark =>
  isDamageMark(m) && (m.durationMs ?? 0) >= SUSTAINED_MS;

/** A merged sustained-damage segment: one mechanic's contiguous uptime stretch on one player. */
export interface BandSeg {
  key: string;
  abilityId: number;
  abilityName: string;
  icon?: string;
  startMs: number;
  endMs: number;
  /** Summed damage over the stretch. */
  amount: number;
  /** Summed active (on) time, gaps excluded — so dps = amount/activeMs stays the *while-held* rate. */
  activeMs: number;
  hitCount: number;
  overkill: number;
  absorbed: number;
  sourceName?: string;
}

/**
 * Merge a player's sustained marks per mechanic: consecutive applications within {@link BAND_MERGE_GAP}
 * fold into one segment spanning their range, so a rot that reapplies every cycle reads as one band
 * (its dps computed from active time, not the gappy span). Genuinely separate applications stay apart.
 */
function mergeBands(marks: DamageTakenMark[]): BandSeg[] {
  const byAbility = new Map<number, DamageTakenMark[]>();
  for (const m of marks) {
    const list = byAbility.get(m.abilityId);
    if (list) list.push(m);
    else byAbility.set(m.abilityId, [m]);
  }
  const segs: BandSeg[] = [];
  for (const [abilityId, list] of byAbility) {
    const sorted = [...list].sort((a, b) => a.offsetMs - b.offsetMs);
    let cur: BandSeg | null = null;
    for (const m of sorted) {
      const start = m.offsetMs;
      const dur = m.durationMs ?? 0;
      const end = start + dur;
      if (cur && start - cur.endMs <= BAND_MERGE_GAP) {
        cur.endMs = Math.max(cur.endMs, end);
        cur.amount += m.amount;
        cur.activeMs += dur;
        cur.hitCount += m.hitCount;
        cur.overkill = Math.max(cur.overkill, m.overkill ?? 0);
        cur.absorbed += m.absorbed ?? 0;
      } else {
        if (cur) segs.push(cur);
        cur = {
          key: `${m.actorId}:${abilityId}:${start}`,
          abilityId,
          abilityName: m.abilityName,
          icon: m.icon,
          startMs: start,
          endMs: end,
          amount: m.amount,
          activeMs: dur,
          hitCount: m.hitCount,
          overkill: m.overkill ?? 0,
          absorbed: m.absorbed ?? 0,
          sourceName: m.sourceName,
        };
      }
    }
    if (cur) segs.push(cur);
  }
  return segs;
}

/**
 * Greedily pack overlapping band segments into the fewest vertical sub-lanes (interval graph
 * coloring): a segment joins the first lane whose previous one has ended, else opens a new one.
 * Overlapping effects on the same player land in different lanes, so the overlap is visible.
 */
function packBands(segs: BandSeg[]): BandSeg[][] {
  const sorted = [...segs].sort((a, b) => a.startMs - b.startMs);
  const lanes: BandSeg[][] = [];
  const laneEnd: number[] = [];
  for (const s of sorted) {
    let lane = laneEnd.findIndex((e) => e <= s.startMs);
    if (lane === -1) {
      lane = lanes.length;
      lanes.push([]);
      laneEnd.push(s.endMs);
    } else {
      laneEnd[lane] = s.endMs;
    }
    lanes[lane]!.push(s);
  }
  return lanes;
}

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

/** Tooltip header for a merged sustained band — leads with the while-held dps (the headline number). */
function damageHeaderSeg(s: BandSeg, dps: number): ReactNode {
  return (
    <div className="dmg-tip">
      <div className="dmg-tip-amt">
        {fmtAmount(dps)}/s <span className="dmg-tip-unit">while held</span>
      </div>
      <div className="dmg-tip-meta">
        <span>{fmtAmount(s.amount)} total</span>
        {s.absorbed ? <span>{fmtAmount(s.absorbed)} absorbed</span> : null}
        {s.overkill ? <span className="dmg-tip-lethal">LETHAL +{fmtAmount(s.overkill)}</span> : null}
        <span>{(s.activeMs / 1000).toFixed(0)}s active · {s.hitCount} ticks</span>
        <span>@ {mmss(s.startMs)}</span>
        {s.sourceName ? <span>from {s.sourceName}</span> : null}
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
  // The track column is widened by `--tl-zoom`, overflowing horizontally; the
  // label column stays pinned (sticky) so rows remain readable while panning.
  const scrollRef = useRef<HTMLDivElement>(null);
  const [zoom, setZoom] = useState(1);
  const zoomRef = useRef(zoom);
  zoomRef.current = zoom;
  // scrollLeft to apply after a zoom re-render, to keep the cursor's time fixed.
  const pendingScroll = useRef<number | null>(null);
  const drag = useRef<{ startX: number; startScroll: number; active: boolean; pointerId: number } | null>(null);
  const dragged = useRef(false);

  // Ctrl+wheel must be a native, non-passive listener — React's synthetic
  // onWheel is passive, so preventDefault() (to stop the page zooming) is a no-op.
  useEffect(() => {
    const el = scrollRef.current;
    if (!el) return;
    const onWheel = (e: WheelEvent) => {
      if (!e.ctrlKey) return; // plain wheel scrolls the page/timeline as usual
      e.preventDefault();
      const z0 = zoomRef.current;
      const z1 = clamp(z0 * Math.exp(-e.deltaY * 0.0015), MIN_ZOOM, MAX_ZOOM);
      if (Math.abs(z1 - z0) < 1e-4) return;
      // Anchor the zoom on the cursor: keep the time under it stationary.
      const rect = el.getBoundingClientRect();
      const cursor = e.clientX - rect.left; // px from the timeline's left edge
      const posInTrack = Math.max(0, el.scrollLeft + cursor - LABEL_W);
      pendingScroll.current = LABEL_W + posInTrack * (z1 / z0) - cursor;
      setZoom(z1);
    };
    el.addEventListener('wheel', onWheel, { passive: false });
    return () => el.removeEventListener('wheel', onWheel);
  }, []);

  // Apply the anchored scroll position once the wider track has laid out.
  useLayoutEffect(() => {
    const el = scrollRef.current;
    if (!el || pendingScroll.current == null) return;
    el.scrollLeft = clamp(pendingScroll.current, 0, el.scrollWidth - el.clientWidth);
    pendingScroll.current = null;
  }, [zoom]);

  function onPointerDown(e: React.PointerEvent) {
    const el = scrollRef.current;
    if (e.button !== 0 || !el || zoom <= 1 || el.scrollWidth <= el.clientWidth) return; // pan only when zoomed
    drag.current = { startX: e.clientX, startScroll: el.scrollLeft, active: false, pointerId: e.pointerId };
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
    el.scrollLeft = d.startScroll - dx;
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
    pendingScroll.current = 0;
    setZoom(1);
  }

  // Interactive Wowhead tooltip shared across every cast marker (comments.md #14 pattern): hover a
  // cast → its live Wowhead tooltip, move into it and click through to the spell page. Portaled to
  // <body>, so it's never clipped by the scrolling timeline (the old CSS `.tl-tip` was — #11).
  const { anchorProps, tooltip } = useSpellTooltip();

  /** One cast marker (icon + time) with the shared interactive Wowhead tooltip. `topPx` pins it into
   *  the burst lane when the row also has sustained bands below (else it stays vertically centered). */
  const renderCast = (u: CooldownUse, idx: number, topPx?: number) => {
    const key = useKey(u);
    const selected = selectedUseKey === key;
    const picked = selectedAbilities?.has(u.abilityId) ?? false;
    return (
      <button
        type="button"
        key={`${key}:${idx}`}
        className={`tl-cast${selected ? ' is-selected' : ''}${picked ? ' is-picked' : ''}`}
        style={{ left: `${pct(u.offsetMs, maxMs)}%`, ...(topPx != null ? { top: topPx } : null) }}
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
   * One BURST damage marker (M3.1): the mechanic icon at hit time + the hit amount, with the shared
   * styled+Wowhead tooltip. A lethal hit (overkill) reads in the death-red data color; a fully-absorbed
   * hit reads dimmed/outlined ("landed but shielded"). Sustained hits render as bands instead (below).
   */
  const renderDamage = (m: DamageTakenMark, idx: number, topPx?: number) => {
    const lethal = (m.overkill ?? 0) > 0;
    const absorbedOnly = m.amount === 0 && (m.absorbed ?? 0) > 0;
    return (
      <div
        key={`${useKey(m)}:${idx}`}
        className={`tl-cast tl-dmg${lethal ? ' tl-dmg-lethal' : ''}${absorbedOnly ? ' tl-dmg-absorbed' : ''}`}
        style={{ left: `${pct(m.offsetMs, maxMs)}%`, ...(topPx != null ? { top: topPx } : null) }}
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

  /**
   * One SUSTAINED damage marker (M3.1): a horizontal band spanning the effect's active window, the
   * icon at its onset, labeled with **dps** (the intensity while held) rather than a misleading
   * accumulated total. `top` is its packed sub-lane offset, so overlapping effects stack and read
   * distinctly. Lethal/absorbed treatments mirror the burst marker.
   */
  const renderBand = (s: BandSeg, idx: number, top: number, showLabel: boolean) => {
    const lethal = s.overkill > 0;
    const absorbedOnly = s.amount === 0 && s.absorbed > 0;
    const dps = s.activeMs > 0 ? s.amount / (s.activeMs / 1000) : s.amount;
    // Intensity (0..1) drives the band's fill opacity, so heavy effects stand out without a text label
    // on every tile. ~60k/s reads as full intensity.
    const intensity = Math.max(0.12, Math.min(1, dps / 60_000));
    return (
      <div
        key={`band-${s.key}:${idx}`}
        className={`tl-band${lethal ? ' tl-band-lethal' : ''}${absorbedOnly ? ' tl-band-absorbed' : ''}`}
        style={{
          left: `${pct(s.startMs, maxMs)}%`,
          width: `${pct(s.endMs - s.startMs, maxMs)}%`,
          top,
          ['--dmg-i' as string]: intensity,
        }}
        {...anchorProps(s.abilityId, damageHeaderSeg(s, dps))}
      >
        {/* Icon + dps label only on the mechanic's representative band; tiling reapplications are bare
            intensity bars. The label further hides itself (container query) when the band is too
            narrow to fit it, so nothing clips. Every bar still has the full tooltip on hover. */}
        {showLabel && (
          <>
            <span className="tl-band-icon">
              {s.icon ? (
                <img
                  className="tl-cast-art"
                  src={`https://wow.zamimg.com/images/wow/icons/large/${s.icon}.jpg`}
                  alt=""
                  draggable={false}
                />
              ) : null}
            </span>
            <span className="tl-band-label">{fmtAmount(dps)}/s</span>
          </>
        )}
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
        style={{ ['--tl-zoom' as string]: zoom }}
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
        // Split the row's marks: sustained damage → stacked bands, everything else (casts + bursts)
        // → point markers. Cast rows have no sustained marks, so this is a no-op for the M1 timeline.
        const sustained = row.uses.filter(isSustainedMark);
        const points = row.uses.filter((u) => !isSustainedMark(u));
        const segs = sustained.length ? mergeBands(sustained) : [];
        const bandLanes = segs.length ? packBands(segs) : [];
        const hasBands = bandLanes.length > 0;
        // Reserve a top burst lane only when points and bands coexist; size the row to fit the bands.
        const burstH = hasBands && points.length > 0 ? BURST_LANE_H : 0;
        const rowMinH = hasBands ? burstH + bandLanes.length * BAND_H : undefined;
        const burstTop = hasBands && points.length > 0 ? Math.round(BURST_LANE_H / 2) : undefined;
        // Label just one segment per mechanic (its widest), so a mechanic that recurs in separate
        // stretches still shows its identity once rather than on every band.
        const bandLabel = new Map<number, BandSeg>();
        for (const s of segs) {
          const cur = bandLabel.get(s.abilityId);
          if (!cur || s.endMs - s.startMs > cur.endMs - cur.startMs) bandLabel.set(s.abilityId, s);
        }
        return (
        <Fragment key={row.id}>
        {showGroup && (
          <div className="tl-grouphead">
            <span>{row.group}</span>
          </div>
        )}
        <div
          className={`tl-row${row.sticky ? ' tl-row--sticky' : ''}`}
          style={rowMinH != null ? { minHeight: rowMinH } : undefined}
        >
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
            {/* duration windows (faint neutral bars behind icons) — sustained damage uses bands instead */}
            {row.uses.map((u, wi) =>
              u.durationMs && !isSustainedMark(u) ? (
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
            {/* point markers — cooldown casts (M1) or burst damage (M3.1), in the burst lane */}
            {points.map((u, i) =>
              isDamageMark(u) ? renderDamage(u, i, burstTop) : renderCast(u, i, burstTop),
            )}
            {/* sustained damage as stacked, merged duration bands below the burst lane */}
            {bandLanes.map((lane, li) =>
              lane.map((s, si) => renderBand(s, si, burstH + li * BAND_H, bandLabel.get(s.abilityId) === s)),
            )}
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
