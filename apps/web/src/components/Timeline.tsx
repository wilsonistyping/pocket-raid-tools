import { Fragment, useEffect, useLayoutEffect, useReducer, useRef, useState, type ReactNode } from 'react';
import { createPortal } from 'react-dom';
import { deathKey, type CooldownUse, type DamageTakenMark, type PhaseMarker, type SegmentEnemy } from '@raid/core';
import { pullTime } from '../align.js';
import { mmss, relMmss, fmtAmount } from '../format.js';
import { useSpellTooltip, SpellCard } from './SpellTooltip.js';
import { NpcIcon, JournalBossIcon } from './NpcIcon.js';
import { Sheet } from './Sheet.js';
import { useLongPress } from '../hooks/useLongPress.js';
import { useStripActionsTarget } from './LayoutShell.js';
import { TL_LABEL_W, useBreakpoint, usePointerKind } from '../responsive.js';
import { ICON } from '../tokens.js';
import { SpellIcon } from './SpellIcon.js';
import './damageMarkers.css';

/**
 * A marker the timeline can draw: a cooldown cast (M1) or a damage-taken instance (M3.1). Both share
 * `{ pullId, actorId, abilityId, abilityName, icon, offsetMs, durationMs? }`; `kind: 'damage'`
 * discriminates the damage variant (different tooltip + lethal/absorbed treatment).
 */
export type TimelineMark = CooldownUse | DamageTakenMark;

const isDamageMark = (m: TimelineMark): m is DamageTakenMark =>
  (m as DamageTakenMark).kind === 'damage';

// Icon slugs whose zamimg fetch failed (CDN down, adblock lists hit zamimg). Module-level so the
// verdict is shared by every marker with that slug and survives re-renders — a per-img retry
// would re-fire the failing request on every zoom/pan render.
const failedIcons = new Set<string>();

/** Marker art with the square-badge fallback (SpellIcon's contract) instead of a broken-image glyph. */
function CastIcon({ icon, onFail }: { icon?: string; onFail: (slug: string) => void }) {
  if (!icon || failedIcons.has(icon)) return <span className="tl-cast-img tl-cast-fallback" />;
  return (
    <span className="tl-cast-img">
      <img
        className="tl-cast-art"
        src={`https://wow.zamimg.com/images/wow/icons/large/${icon}.jpg`}
        alt=""
        draggable={false}
        onError={() => onFail(icon)}
      />
    </span>
  );
}

/**
 * A marquee band: a labeled time span (SPEC-MPLUS: one segment of a keystone run). Boss
 * segments wash in the phase-green data color; trash segments in neutral grayscale (color
 * is data — a pack is chrome-level structure). Per-row bands are unlabeled tints; the axis
 * copy carries the label and (optionally) the focus toggle.
 */
export interface TimelineBand {
  key: string | number;
  name: string;
  startMs: number;
  endMs: number;
  /** Highlighted (the focused segment). */
  active?: boolean;
  /** Neutral (grayscale) treatment for a trash pack; default is the boss green. */
  trash?: boolean;
  /** The pull's full mob roster (M+ segments) — shown in the axis band's hover card. */
  enemies?: SegmentEnemy[];
}

export interface TimelineRow {
  id: string | number;
  /** The pull is known but its events have not arrived. An empty track is not yet a result. */
  pending?: boolean;
  /** Rich, caller-built label (pull info, or class-colored player name). */
  labelMain: ReactNode;
  labelSub?: ReactNode;
  /** Length of this row's pull in ms; area beyond is shaded "not in fight". */
  durationMs: number;
  /** Where this row's pull starts on the axis (phase alignment pads short-P1 pulls right,
      comments.md #10); the region before is shaded like the beyond-end region. Default 0. */
  startMs?: number;
  uses: TimelineMark[];
  /** ms offsets of deaths to mark on this row. */
  deaths?: number[];
  /** Phase transitions to draw as vertical lines on this row. */
  phases?: PhaseMarker[];
  /** Marquee bands to tint on this row (dungeon boss segments). */
  bands?: TimelineBand[];
  /** Optional left-edge accent (e.g. green for a kill pull). */
  accent?: string;
  /** Optional group label (e.g. role). A header row is drawn when it changes (by-pull view). */
  group?: string;
  /** Pin this row just below the time ruler so it stays visible while the rest scrolls (boss
      reference row in the by-player view). */
  sticky?: boolean;
  /** Makes the row's label column clickable (by-pull player labels → the by-player view). */
  onLabelClick?: () => void;
  /** Tooltip/aria for the clickable label (defaults to the by-player wording). */
  labelTitle?: string;
}

interface Props {
  rows: TimelineRow[];
  progress?: { ready: number; total: number };
  /** Shared time-axis maximum (ms) so every row aligns. */
  maxMs: number;
  /** Labeled phase ticks for the axis header (used in by-pull mode). */
  axisPhases?: PhaseMarker[];
  /** Labeled marquee bands for the axis header (dungeon boss segments; SPEC-MPLUS). */
  axisBands?: TimelineBand[];
  /** Tap an axis band → toggle segment focus (zoom to the segment + its enemy row). */
  onBandClick?: (key: string | number) => void;
  /** When set, zoom/pan so this window fills the track; null returns to the default zoom. */
  focusWindow?: { startMs: number; endMs: number } | null;
  /** Reset chip pressed while a focusWindow is active → let the owner clear the focus too, so
      "back to the full timeline" also drops segment focus instead of leaving it half-applied. */
  onResetFocus?: () => void;
  /** Phase-aligned mode (comments.md #10): the axis position every row's anchor phase starts at.
      Ticks and time labels turn anchor-relative ("-0:30 … 0:00 … 1:10" = 70s into the phase). */
  anchorMs?: number;
  castSource?: (actorId: number) => string | undefined;
  selectedUseKey?: string | null;
  onSelectUse?: (use: CooldownUse) => void;
  /** A skull (or a linked hit without onDamageDeath) uses the row and pull-relative death time. */
  onDeathClick?: (rowId: string | number, offsetMs: number) => void;
  /** A lethal hit identifies its own pull and victim independently of the current row layout. */
  onDamageDeath?: (key: string) => void;
  /** Reveal the killing blow once when arriving from a death (pullId:actorId:offsetMs). */
  revealDeathKey?: string;
  /** For two-way row jumps, focus the current pull (byPull) or actor (byPlayer) in the next view. */
  rowJump?: { mode: 'byPull' | 'byPlayer'; originId: number | null | undefined };
  /** Abilities picked for a batch filter operation (shift-click). */
  selectedAbilities?: Set<number>;
  /** Shift-click a cast → toggle its ability in the batch selection. */
  onToggleSelect?: (abilityId: number) => void;
  /** Right-click a cast → open the isolate/filter-out menu. */
  onAbilityMenu?: (abilityId: number, name: string, x: number, y: number) => void;
  /** Placeholder for an empty row's track (defaults to the cooldown wording). */
  emptyLabel?: string;
}

/** Candidate axis-tick intervals; the smallest one whose on-screen spacing clears MIN_TICK_PX wins. */
const TICK_STEPS_SEC = [5, 10, 15, 30, 60, 120, 180, 300, 600];
/** Minimum px between ticks before stepping up to a coarser interval (a "m:ss" label is ~26px). */
const MIN_TICK_PX = 48;
/** Fallback interval while the track width is still unmeasured (first paint). */
const TICK_SEC = 30;
/**
 * Phone default: open long fights zoomed to a ~2-minute window instead of cramming the whole pull
 * into the narrow track — the fight reads as scrollable fragments (drag/pinch to move) while the
 * time ruler, label column, and boss reference row stay pinned (RESPONSIVE.md #5).
 */
const PHONE_WINDOW_SEC = 120;
/** Below this effective px-per-second the per-cast time labels are pure overlap — hide them. */
const DENSE_PX_PER_SEC = 1.5;

// Label-column width comes from TL_LABEL_W[tier] (responsive.ts), mirroring --tl-label-w.
const MIN_ZOOM = 1;
const MAX_ZOOM = 40;
/** Pointer travel (px) before a left-drag becomes a drag gesture rather than a click. */
const DRAG_THRESHOLD = 4;
/** Minimum marquee width (px) for a drag-select to commit as a zoom (below = accidental click). */
const MIN_SELECT_PX = 8;
/** Step per tap of the coarse-pointer zoom buttons (RESPONSIVE.md #5.4). */
const BUTTON_ZOOM_STEP = 1.5;

export function useKey(u: TimelineMark): string {
  return `${u.pullId}:${u.actorId}:${u.abilityId}:${u.offsetMs}`;
}

// Preserve sub-second ordering for hits which land inside the same icon, even at full zoom.
function hitTime(ms: number) {
  return `${mmss(ms - ms % 1000)}.${String(ms % 1000).padStart(3, '0')}`;
}

const damageNumber = new Intl.NumberFormat('en-US');

/** Render only for the active hover/sheet. A window's damage is already summed across its hits. */
function DamageStats({ mark: m, startMs = 0 }: { mark: DamageTakenMark; startMs?: number }) {
  const start = m.offsetMs - startMs;
  const source = m.sourceName ?? (m.sourceId != null ? `#${m.sourceId}` : undefined);
  return (
    <div className="damage-stats">
      <div className="damage-identity">
        <SpellIcon slug={m.icon} size={ICON.md} />
        <strong>{m.abilityName}</strong>
        <span>{hitTime(start)}{m.durationMs ? `–${hitTime(start + m.durationMs)}` : ''}</span>
      </div>
      <div className="damage-meta">
        {source && <span>{source}</span>}
        <span>{m.hitCount} {m.hitCount === 1 ? 'hit' : 'hits'}</span>
      </div>
      <dl>
        <dt>Damage taken</dt>
        <dd>
          {damageNumber.format(m.amount)}
          {m.hpPctMax != null && <span> ({(m.hpPctMax * 100).toFixed(1)}% max HP)</span>}
        </dd>
        {m.absorbed != null && <><dt>Absorbed</dt><dd>{damageNumber.format(m.absorbed)}</dd></>}
        {m.unmitigatedAmount != null && (
          <><dt>Unmitigated</dt><dd>{damageNumber.format(m.unmitigatedAmount)}</dd></>
        )}
        {m.overkill != null && (
          <><dt>Overkill</dt><dd className={m.deathOffsetMs != null && m.overkill > 0 ? 'dmg-tip-lethal' : ''}>{damageNumber.format(m.overkill)}</dd></>
        )}
      </dl>
    </div>
  );
}

interface DamageSelection {
  rowId: TimelineRow['id'];
  centerMs: number;
  radiusMs: number;
  key: string;
}

// Row indices change when an unrelated spell is hidden, and a changed key rebuilds the marker. Only
// count duplicates of the same mark, so simultaneous ones remain reachable and focus stays put.
function markKey(mark: TimelineMark, startMs: number, seen: Map<string, number>) {
  const id = `${useKey(pullTime(mark, startMs))}:${isDamageMark(mark) ? mark.sourceId ?? '' : ''}`;
  const occurrence = seen.get(id) ?? 0;
  seen.set(id, occurrence + 1);
  return `${id}:${occurrence}`;
}

function DamageInspector({ selection, row, onClose, onDeathClick, onDamageDeath }: {
  selection: DamageSelection;
  row: TimelineRow | undefined;
  onClose: () => void;
  onDeathClick: Props['onDeathClick'];
  onDamageDeath: Props['onDamageDeath'];
}) {
  const [key, setKey] = useState(selection.key);
  // Keep the original hit area in pull time, but resolve its contents against current filters.
  const marks: { key: string; mark: DamageTakenMark }[] = [];
  const seen = new Map<string, number>();
  const startMs = row?.startMs ?? 0;
  for (const mark of row?.uses ?? []) {
    if (isDamageMark(mark) && Math.abs(mark.offsetMs - startMs - selection.centerMs) < selection.radiusMs) {
      marks.push({ key: markKey(mark, startMs, seen), mark });
    }
  }
  const index = marks.findIndex((event) => event.key === key);
  useLayoutEffect(() => {
    if (index < 0) onClose();
  }, [index, onClose]);
  if (!row || index < 0) return null;
  const { mark } = marks[index]!;
  const death = mark.deathOffsetMs;
  return (
    <Sheet label="Damage taken" variant="damage" onClose={onClose}>
      <div className="damage-controls">
        <span>{row.labelMain}</span>
        {marks.length > 1 && (
          <>
            <button type="button" aria-label="Previous damage event" onClick={() => setKey(marks.at(index - 1)!.key)}>‹</button>
            <span>{index + 1} / {marks.length}</span>
            <button type="button" aria-label="Next damage event" onClick={() => setKey(marks[(index + 1) % marks.length]!.key)}>›</button>
          </>
        )}
        <button type="button" aria-label="Close" onClick={onClose}>×</button>
      </div>
      <div className="spell-sheet">
        <div aria-live="polite" aria-atomic="true">
          <DamageStats mark={mark} startMs={row.startMs} />
          {death != null && (onDamageDeath || onDeathClick) && (
            <button type="button" className="damage-death" onClick={() => {
              onClose();
              if (onDamageDeath) onDamageDeath(deathKey(mark.pullId, mark.actorId, death));
              else onDeathClick?.(row.id, death);
            }}>Death details</button>
          )}
        </div>
        <SpellCard key={mark.abilityId} id={mark.abilityId} />
      </div>
    </Sheet>
  );
}

function pct(ms: number, maxMs: number): number {
  if (maxMs <= 0) return 0;
  return Math.min(100, Math.max(0, (ms / maxMs) * 100));
}

const clamp = (n: number, lo: number, hi: number) => Math.min(hi, Math.max(lo, n));

function revealRow(timeline: HTMLElement, target: HTMLElement) {
  const main = timeline.closest('.main');
  const row = target.closest('.tl-row')?.getBoundingClientRect();
  if (!main || !row) return;
  const viewport = main.getBoundingClientRect();
  const header = timeline.querySelector('.tl-row--sticky') ?? timeline.querySelector('.tl-axis');
  const top = header?.getBoundingClientRect().bottom ?? viewport.top;
  if (row.top < top) main.scrollTop += row.top - top;
  else if (row.bottom > viewport.bottom) main.scrollTop += row.bottom - viewport.bottom;
}

export function Timeline({
  rows,
  progress,
  maxMs,
  axisPhases,
  axisBands,
  onBandClick,
  focusWindow,
  onResetFocus,
  anchorMs,
  castSource,
  selectedUseKey,
  onSelectUse,
  onDeathClick,
  onDamageDeath,
  revealDeathKey,
  rowJump,
  selectedAbilities,
  onToggleSelect,
  onAbilityMenu,
  emptyLabel,
}: Props) {
  // ---- Zoom + pan, WCL-style (comments.md #2): wheel pans, mouse drag marquee-selects a time
  // range to zoom into; touch keeps swipe-pan + pinch-zoom. Ctrl+wheel still zooms (trackpad
  // pinch arrives as exactly that event). ----
  // The rows are widened by the zoom and panned by translating their tracks (paintView), NOT by
  // scrolling. That keeps `.timeline` from ever becoming a scroll container, so the sticky time ruler
  // and boss reference row keep pinning to the page (the outer `.main` scroll). An overflow scroller
  // would become their nearest scroll container and capture that `position: sticky`, breaking the pin
  // whenever the user zooms. The label column stays put for free — only `.tl-track` is translated.
  const scrollRef = useRef<HTMLDivElement>(null);
  // `view` is the truth for geometry. State holds only what React draws from it: the zoom picks the
  // ticks and labels, `panned` arms the reset chip. So a pan renders nothing.
  const view = useRef({ zoom: 1, pan: 0 });
  const [{ zoom, panned }, setDrawn] = useState({ zoom: 1, panned: false });
  /** Write zoom and pan to the row elements. As inherited custom properties on .timeline they
      restyled every marker on every pointer move. */
  const paintView = () => {
    const el = scrollRef.current;
    if (!el) return;
    const { zoom: z, pan } = view.current;
    for (const row of el.children) {
      (row as HTMLElement).style.width = `calc(var(--tl-label-w) + (100% - var(--tl-label-w)) * ${z})`;
    }
    for (const track of el.querySelectorAll<HTMLElement>('.tl-track')) {
      track.style.transform = `translateX(${-pan}px)`;
    }
    const map = el.querySelector<HTMLElement>('.tl-minimap');
    const win = map?.firstElementChild as HTMLElement | undefined;
    if (!map || !win) return;
    map.style.width = `calc((100% - var(--tl-label-w)) / ${z})`;
    win.style.width = `${100 / z}%`;
    win.style.left = `${pan / z}px`;
  };
  // Every render: a live update can add rows in the middle of a drag.
  useLayoutEffect(paintView);
  const setView = (z: number, pan: number) => {
    const was = view.current;
    view.current = { zoom: z, pan };
    // A zoom is painted by the commit it causes, so the rows, ticks and labels change in one frame,
    // once for both fingers of a pinch.
    if (z === was.zoom) paintView();
    if (z !== was.zoom || pan > 0 !== was.pan > 0) setDrawn({ zoom: z, panned: pan > 0 });
  };
  const drag = useRef<{
    startX: number;
    startY: number;
    startPan: number;
    active: boolean;
    pointerId: number;
    /** Mouse drags marquee-select a zoom range; touch drags pan the zoomed track. */
    mode: 'select' | 'pan';
  } | null>(null);
  const dragged = useRef(false);
  // Marquee geometry in visible-track px (0 = track's left edge). State drives the overlay render;
  // the ref is the commit-time source of truth (the last move's setState may not have flushed when
  // pointerup lands).
  const [selBox, setSelBox] = useState<{ x0: number; x1: number } | null>(null);
  const selRef = useRef<{ x0: number; x1: number } | null>(null);
  // Touch pinch state: active pointers + the gesture's starting geometry (RESPONSIVE.md #5.1).
  const pointers = useRef(new Map<number, { x: number; y: number }>());
  const pinch = useRef<{ d0: number; z0: number; pan0: number; mid0X: number } | null>(null);

  const tier = useBreakpoint();
  const pointerKind = usePointerKind();
  const fine = pointerKind === 'fine';
  // Label width per tier, mirrored with --tl-label-w (a module constant can't track the runtime
  // tier crossing on rotation — RESPONSIVE.md #5.1). Ref'd for the native/gesture handlers.
  const labelW = TL_LABEL_W[tier];
  const labelWRef = useRef(labelW);
  labelWRef.current = labelW;

  // Measured element width: drives the adaptive tick interval and the dense-label cutoff.
  const [elW, setElW] = useState(0);
  const innerW = Math.max(0, elW - labelW);

  // Phone opens long fights at a ~2-minute window (fragmented + pannable) instead of 1× cram.
  const durSec = maxMs / 1000;
  const defaultZoom =
    tier === 'phone' && durSec > 0 ? clamp(durSec / PHONE_WINDOW_SEC, MIN_ZOOM, MAX_ZOOM) : MIN_ZOOM;
  const defaultZoomRef = useRef(defaultZoom);
  defaultZoomRef.current = defaultZoom;
  useEffect(() => {
    setView(defaultZoomRef.current, 0);
  }, [maxMs, tier]);

  // Segment focus (SPEC-MPLUS): zoom/pan so the focused window fills the track, with a small
  // margin either side so the segment's edges stay visible. Clearing focus restores the default.
  const focusKey = focusWindow ? `${focusWindow.startMs}:${focusWindow.endMs}` : null;
  useEffect(() => {
    const el = scrollRef.current;
    if (!focusWindow || !el || maxMs <= 0) {
      setView(defaultZoomRef.current, 0);
      return;
    }
    const pad = Math.max(2000, (focusWindow.endMs - focusWindow.startMs) * 0.06);
    const start = Math.max(0, focusWindow.startMs - pad);
    const end = Math.min(maxMs, focusWindow.endMs + pad);
    const z = clamp(maxMs / Math.max(1, end - start), MIN_ZOOM, MAX_ZOOM);
    const innerW = Math.max(0, el.clientWidth - labelWRef.current);
    setView(z, clamp((start / maxMs) * innerW * z, 0, innerW * (z - 1)));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [focusKey, maxMs]);

  const linkedHit = useRef<{ button: HTMLButtonElement; offsetMs: number } | null>(null);
  const revealedDeath = useRef<string>();
  useEffect(() => {
    if (revealDeathKey === revealedDeath.current) return;
    revealedDeath.current = undefined;
    const hit = linkedHit.current;
    const timeline = scrollRef.current;
    if (!revealDeathKey || !hit || !timeline || !innerW || maxMs <= 0) return;
    revealedDeath.current = revealDeathKey;
    // The Compare button unmounted with the drawer. Keep keyboard navigation on the
    // matching hit unless the reader moved focus elsewhere while the data loaded.
    if (document.activeElement === document.body) hit.button.focus({ preventScroll: true });

    // The death key stays in pull time. The painted hit already includes any phase shift.
    const z = view.current.zoom;
    const x = (hit.offsetMs / maxMs) * innerW * z;
    setView(z, clamp(x - innerW / 2, 0, innerW * (z - 1)));

    revealRow(timeline, hit.button);
  }, [revealDeathKey, rows, maxMs, innerW]);

  // Pull IDs and actor IDs overlap. Only a row activation should transfer focus across modes.
  const jumpOrigin = useRef<number | null>();
  useLayoutEffect(() => {
    const origin = jumpOrigin.current;
    jumpOrigin.current = undefined;
    const timeline = scrollRef.current;
    if (origin == null || !timeline) return;
    const label = timeline.querySelector<HTMLElement>(`[data-jump-id="${origin}"]`);
    if (!label) return;
    label.focus({ preventScroll: true });
    revealRow(timeline, label);
  }, [rowJump?.mode]);

  /** Max horizontal pan (px): how far the zoomed track overflows the timeline's right edge. */
  const panMax = (z: number) => {
    const el = scrollRef.current;
    return el ? Math.max(0, (el.clientWidth - labelWRef.current) * (z - 1)) : 0;
  };

  /** Zoom to z1 keeping the track time at `overTrack` px (into the visible track) stationary. */
  const applyZoom = (z1: number, overTrack: number) => {
    const el = scrollRef.current;
    if (!el) return;
    const { zoom: z0, pan } = view.current;
    const trackX = pan + overTrack; // px into the scaled track at z0
    setView(z1, clamp(trackX * (z1 / z0) - overTrack, 0, panMax(z1)));
  };

  // Plain wheel pans the zoomed track forward/back, WCL-style (comments.md #2); at the pan bounds
  // (and at 1×) the event falls through so the page scrolls normally. Ctrl+wheel keeps zooming,
  // anchored on the cursor — a desktop trackpad pinch arrives as exactly that event.
  // Native, non-passive listener — React's synthetic onWheel is passive, so preventDefault() (to stop
  // the page zooming/scrolling) would be a no-op there.
  useEffect(() => {
    const el = scrollRef.current;
    if (!el) return;
    const onWheel = (e: WheelEvent) => {
      const { zoom: z0, pan: p0 } = view.current;
      if (e.ctrlKey) {
        e.preventDefault();
        const z1 = clamp(z0 * Math.exp(-e.deltaY * 0.0015), MIN_ZOOM, MAX_ZOOM);
        if (Math.abs(z1 - z0) < 1e-4) return;
        const rect = el.getBoundingClientRect();
        applyZoom(z1, Math.max(0, e.clientX - rect.left - labelWRef.current));
      } else if (z0 > 1) {
        // Dominant axis wins: a vertical mouse wheel and a horizontal trackpad swipe both pan.
        const lines = e.deltaMode === 1 ? 16 : 1; // deltaMode 1 = lines, not px (legacy mice)
        const delta = (Math.abs(e.deltaX) > Math.abs(e.deltaY) ? e.deltaX : e.deltaY) * lines;
        const p1 = clamp(p0 + delta, 0, panMax(z0));
        if (p1 === p0) return; // parked at a bound — hand the wheel back to the page
        e.preventDefault();
        setView(z0, p1);
      }
    };
    el.addEventListener('wheel', onWheel, { passive: false });
    return () => el.removeEventListener('wheel', onWheel);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // Resize / rotation re-clamp: panMax shrinks with the element, and a rotated phone mid-zoom
  // would otherwise strand the track past its content (RESPONSIVE.md #5.1).
  useEffect(() => {
    const el = scrollRef.current;
    if (!el) return;
    const ro = new ResizeObserver(() => {
      setElW(el.clientWidth);
      const { zoom: z, pan } = view.current;
      setView(z, clamp(pan, 0, panMax(z)));
    });
    ro.observe(el);
    return () => ro.disconnect();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  function onPointerDown(e: React.PointerEvent) {
    const el = scrollRef.current;
    // Touch: track every pointer; a second finger starts a pinch (also from 1×).
    if (e.pointerType !== 'mouse') {
      pointers.current.set(e.pointerId, { x: e.clientX, y: e.clientY });
      if (pointers.current.size === 2 && el) {
        const [a, b] = [...pointers.current.values()] as [{ x: number; y: number }, { x: number; y: number }];
        pinch.current = {
          d0: Math.max(20, Math.hypot(a.x - b.x, a.y - b.y)),
          z0: view.current.zoom,
          pan0: view.current.pan,
          mid0X: (a.x + b.x) / 2,
        };
        drag.current = null; // a pinch supersedes any pending drag
        dragged.current = true; // swallow the synthetic click that follows
        for (const id of pointers.current.keys()) {
          try {
            el.setPointerCapture(id); // keep receiving moves when fingers wander off the element
          } catch {
            /* pointer already gone */
          }
        }
        return;
      }
    }
    if (e.button !== 0) return;
    // Mouse: any left-drag starts a marquee select (works from 1× — it's the way INTO zoom).
    // Touch: a one-finger drag pans, and only has something to pan when zoomed.
    const isMouse = e.pointerType === 'mouse';
    if (!isMouse && view.current.zoom <= 1) return;
    drag.current = {
      startX: e.clientX,
      startY: e.clientY,
      startPan: view.current.pan,
      active: false,
      pointerId: e.pointerId,
      mode: isMouse ? 'select' : 'pan',
    };
    dragged.current = false;
  }
  /** Clamp a clientX into visible-track px (0 = the track's left edge, right of the label column). */
  function trackX(clientX: number): number {
    const el = scrollRef.current;
    if (!el) return 0;
    const rect = el.getBoundingClientRect();
    return clamp(clientX - rect.left - labelWRef.current, 0, Math.max(0, el.clientWidth - labelWRef.current));
  }
  function onPointerMove(e: React.PointerEvent) {
    const el = scrollRef.current;
    if (!el) return;
    if (pointers.current.has(e.pointerId)) pointers.current.set(e.pointerId, { x: e.clientX, y: e.clientY });
    // Two-finger pinch: zoom about the current midpoint (RESPONSIVE.md #5.1).
    const p = pinch.current;
    if (p && pointers.current.size >= 2) {
      const [a, b] = [...pointers.current.values()] as [{ x: number; y: number }, { x: number; y: number }];
      const z1 = clamp(p.z0 * (Math.max(20, Math.hypot(a.x - b.x, a.y - b.y)) / p.d0), MIN_ZOOM, MAX_ZOOM);
      const rect = el.getBoundingClientRect();
      const lw = labelWRef.current;
      const over0 = Math.max(0, p.mid0X - rect.left - lw);
      const over1 = Math.max(0, (a.x + b.x) / 2 - rect.left - lw);
      setView(z1, clamp((p.pan0 + over0) * (z1 / p.z0) - over1, 0, (rect.width - lw) * (z1 - 1)));
      return;
    }
    const d = drag.current;
    if (!d) return;
    const dx = e.clientX - d.startX;
    const dy = e.clientY - d.startY;
    if (!d.active) {
      if (Math.hypot(dx, dy) < DRAG_THRESHOLD) return; // still might be a click / tap
      if (e.pointerType !== 'mouse' && Math.abs(dy) > Math.abs(dx)) {
        // Mostly-vertical touch drag: the page scroll owns it (touch-action: pan-y).
        drag.current = null;
        return;
      }
      d.active = true;
      dragged.current = true;
      el.classList.add(d.mode === 'select' ? 'is-selecting' : 'is-grabbing');
      el.setPointerCapture(d.pointerId);
    }
    if (d.mode === 'select') {
      const box = { x0: trackX(Math.min(d.startX, e.clientX)), x1: trackX(Math.max(d.startX, e.clientX)) };
      selRef.current = box;
      setSelBox(box);
      return;
    }
    const z = view.current.zoom;
    setView(z, clamp(d.startPan - dx, 0, panMax(z)));
  }
  /** Commit a marquee: zoom so the selected px range fills the track, left edges aligned. */
  function zoomToSelection(box: { x0: number; x1: number }) {
    const el = scrollRef.current;
    if (!el) return;
    const trackW = Math.max(1, el.clientWidth - labelWRef.current);
    const { zoom: z0, pan } = view.current;
    const z1 = clamp(z0 * (trackW / Math.max(1, box.x1 - box.x0)), MIN_ZOOM, MAX_ZOOM);
    setView(z1, clamp((pan + box.x0) * (z1 / z0), 0, trackW * (z1 - 1)));
  }
  function endDrag(e?: React.PointerEvent) {
    if (e) {
      pointers.current.delete(e.pointerId);
      if (pinch.current && pointers.current.size < 2) pinch.current = null;
    }
    const d = drag.current;
    const el = scrollRef.current;
    if (d?.active && el) {
      el.classList.remove('is-grabbing');
      el.classList.remove('is-selecting');
      if (el.hasPointerCapture(d.pointerId)) el.releasePointerCapture(d.pointerId);
      if (d.mode === 'select') {
        const box = selRef.current;
        selRef.current = null;
        setSelBox(null);
        // Only a real release commits (pointercancel = abort); a too-narrow marquee is a slip.
        if (e?.type === 'pointerup' && box && box.x1 - box.x0 >= MIN_SELECT_PX) zoomToSelection(box);
      }
    }
    drag.current = null;
  }
  // A drag ends with a synthetic click on whatever the pointer is over — swallow
  // it (capture phase) so panning doesn't select a cast or clear the selection.
  function onClickCapture(e: React.MouseEvent) {
    if (e.detail === 0) return; // Keyboard or a forwarded hit below.
    if (dragged.current) {
      e.preventDefault();
      e.stopPropagation();
      dragged.current = false;
      return;
    }
    // A 44px touch target can cover the next row's 16px icon. Prefer the painted
    // icon/skull under the pointer, keeping the padding tappable everywhere else.
    const target = (e.target as Element).closest('button');
    if (!target?.matches('.tl-cast, .tl-death-btn')) return;
    if (fine || (!castSource && !scrollRef.current?.querySelector('.tl-dmg'))) return;
    const painted = document.elementsFromPoint(e.clientX, e.clientY)
      .find((el) => el.matches('.tl-cast-img, .tl-death-btn .tl-skull, .tl-cast-time'));
    const intended = painted?.closest('button');
    if (intended && intended !== target) {
      e.stopPropagation();
      intended.click();
    }
  }
  function resetZoom() {
    if (focusWindow) onResetFocus?.(); // full view = no segment focus either
    setView(defaultZoomRef.current, 0);
  }
  /** Button zoom (coarse pointers, RESPONSIVE.md #5.4): step about the visible track's center. */
  function zoomBy(factor: number) {
    const el = scrollRef.current;
    if (!el) return;
    const z1 = clamp(view.current.zoom * factor, MIN_ZOOM, MAX_ZOOM);
    if (z1 === view.current.zoom) return;
    applyZoom(z1, (el.clientWidth - labelWRef.current) / 2);
  }

  /** Axis-space time as a label: pull-relative m:ss, or signed anchor-relative when aligned. */
  const fmtT = (ms: number) => (anchorMs != null ? relMmss(ms - anchorMs) : mmss(ms));

  // ---- Segment hover card (M+ ruler): the pull's full mob roster ------------------------------
  // Fine pointers only (coarse has no hover; a tap keeps toggling segment focus). The card is
  // non-interactive (pointer-events: none in CSS) so it can never steal the band's click, and it
  // closes on any scroll/wheel/pointerdown — the band moves under pan/zoom, stranding the anchor.
  const [bandTip, setBandTip] = useState<{ band: TimelineBand; left: number; top: number } | null>(null);
  const showBandTip = (band: TimelineBand, el: HTMLElement) => {
    const rect = el.getBoundingClientRect();
    const width = 240; // matches .tl-band-tip max-width
    setBandTip({
      band,
      left: clamp(rect.left, 8, Math.max(8, window.innerWidth - width - 8)),
      top: rect.bottom + 6,
    });
  };
  useEffect(() => {
    if (!bandTip) return;
    const close = () => setBandTip(null);
    window.addEventListener('scroll', close, true);
    window.addEventListener('wheel', close, { passive: true });
    window.addEventListener('pointerdown', close, true);
    return () => {
      window.removeEventListener('scroll', close, true);
      window.removeEventListener('wheel', close);
      window.removeEventListener('pointerdown', close, true);
    };
  }, [bandTip]);

  // Interactive spell tooltip shared across every cast marker (comments.md #14 pattern): hover a
  // cast → our box with Wowhead's tooltip, move into the box and click through. Portaled to
  // <body>, so it's never clipped by the scrolling timeline (the old CSS `.tl-tip` was — #11).
  // Inert on coarse pointers; there, a tap opens the same card in the inspect sheet below.
  const { anchorProps, tooltip } = useSpellTooltip();

  // ---- Touch: tap-to-inspect + long-press filter ops (RESPONSIVE.md #5.2, #4.6) ----------------
  const [damage, setDamage] = useState<DamageSelection | null>(null);
  // History can change the player or pull underneath an open sheet, even when row IDs coincide.
  useLayoutEffect(() => {
    setDamage(null);
  }, [rowJump?.mode, rowJump?.originId]);
  const [inspect, setInspect] = useState<{
    id: number;
    title: string;
    header?: ReactNode;
  } | null>(null);
  // Long-press on a marker = the right-click filter menu. Delegated from the timeline root (one
  // listener set, works for every marker in the render loop); the post-press click is swallowed.
  useLongPress(
    scrollRef,
    '.tl-cast[data-ability-id]',
    (el, x, y) => onAbilityMenu?.(Number(el.dataset.abilityId), el.dataset.abilityName ?? '', x, y),
    !fine && !!onAbilityMenu,
  );

  /** Sheet header for a tapped cast: identity + when it was pressed (the tooltip shows the rest). */
  const castHeader = (u: CooldownUse, source?: string): ReactNode => (
    <div className="dmg-tip">
      <div className="dmg-tip-amt">{u.abilityName}</div>
      <div className="dmg-tip-meta">
        {source && <span>{source}</span>}
        <span>{castSource ? hitTime(u.offsetMs) : '@ ' + fmtT(u.offsetMs)}</span>
      </div>
    </div>
  );

  // Re-render once when a new icon slug fails so its markers swap to the badge fallback.
  const [, iconFailBump] = useReducer((c: number) => c + 1, 0);
  const markIconFailed = (slug: string) => {
    if (failedIcons.has(slug)) return;
    failedIcons.add(slug);
    iconFailBump();
  };

  /**
   * One cast marker (icon + time) with the shared interactive Wowhead tooltip.
   *
   * `hideTime` skips the time label outright rather than letting CSS hide it. On a dense board that
   * is not a micro-optimization: every marker carried a label, and on a 26-row Compare board all
   * 4,443 of them were `display: none`, which is 22% of the page's nodes built, styled and
   * reconciled to paint nothing. Same pixels either way, so the branch is free of visual risk.
   */
  const renderCast = (row: TimelineRow, u: CooldownUse, hideTime: boolean, key: string) => {
    const cast = pullTime(u, row.startMs);
    const source = castSource && u.casterIds
      ? [...new Set(u.casterIds.map((id) => castSource(id) ?? `#${id}`))].sort().join(', ')
      : castSource?.(u.actorId);
    const inspectCast = !!castSource && !onSelectUse;
    const selected = selectedUseKey === useKey(cast);
    const picked = selectedAbilities?.has(u.abilityId) ?? false;
    return (
      <button
        type="button"
        key={key}
        className={`tl-cast${selected ? ' is-selected' : ''}${picked ? ' is-picked' : ''}`}
        style={{ left: `${pct(u.offsetMs, maxMs)}%` }}
        aria-label={castSource ? [u.abilityName, source, hitTime(cast.offsetMs)].filter(Boolean).join(', ') : undefined}
        aria-haspopup={inspectCast ? 'dialog' : undefined}
        onFocus={castSource ? (e) => revealMark(e, u.offsetMs) : undefined}
        data-ability-id={u.abilityId}
        data-ability-name={u.abilityName}
        onClick={(e) => {
          if (fine && !inspectCast) {
            e.shiftKey && onToggleSelect ? onToggleSelect(u.abilityId) : onSelectUse?.(cast);
            return;
          }
          // Touch: while a batch selection is active, taps toggle membership (selection mode,
          // RESPONSIVE.md #4.6); otherwise a tap inspects the cast in the sheet.
          if ((selectedAbilities?.size ?? 0) > 0 && onToggleSelect) onToggleSelect(u.abilityId);
          else
            setInspect({
              id: u.variantId ?? u.abilityId,
              title: u.abilityName,
              header: castHeader(cast, source),
            });
        }}
        onContextMenu={
          onAbilityMenu && fine
            ? (e) => {
                e.preventDefault();
                onAbilityMenu(u.abilityId, u.abilityName, e.clientX, e.clientY);
              }
            : undefined
        }
        {...anchorProps(u.variantId ?? u.abilityId, castSource ? castHeader(cast, source) : undefined)}
      >
        <CastIcon icon={u.icon} onFail={markIconFailed} />
        {!hideTime && <span className="tl-cast-time">{fmtT(u.offsetMs)}</span>}
      </button>
    );
  };

  function revealMark(e: React.FocusEvent<HTMLButtonElement>, offsetMs: number) {
    // Keyboard focus can move past the clipped edge of a zoomed track.
    const { zoom: z, pan } = view.current;
    if (!e.currentTarget.matches(':focus-visible') || z <= 1 || !innerW) return;
    const x = pct(offsetMs, maxMs) / 100 * innerW * z;
    if (x < pan || x > pan + innerW) setView(z, clamp(x - innerW / 2, 0, panMax(z)));
  }

  // Measure the collision window at activation, once per click rather than once per marker per pan.
  // Use the actual hit width on touch where the invisible target extends beyond the icon.
  function inspectDamage(row: TimelineRow, mark: DamageTakenMark, key: string, button: HTMLButtonElement) {
    const width = fine ? (tier === 'phone' ? ICON.xs : ICON.cast)
      : parseFloat(getComputedStyle(button).getPropertyValue('--touch-target')) || ICON.cast;
    setDamage({ rowId: row.id, centerMs: mark.offsetMs - (row.startMs ?? 0), radiusMs: width * 1000 / pxPerSec, key });
  }

  // Marks are in time order. A sparse row can still have a tight burst, and a dense row
  // can have space after the fatal hit. Budget the gap without measuring every DOM label.
  function damageLabel(row: TimelineRow, m: DamageTakenMark, idx: number, dense: boolean) {
    const lethal = m.deathOffsetMs != null;
    if (!pxPerSec || (dense && !lethal)) return;
    const next = row.uses[idx + 1];
    const skull = row.deaths?.find((d) => d > m.offsetMs && d - (row.startMs ?? 0) !== m.deathOffsetMs);
    const end = Math.min(next?.offsetMs ?? maxMs, skull ?? maxMs);
    const icon = tier === 'phone' ? ICON.xs : ICON.cast;
    // Reserve both icon halves, their outlines and a little more room for the linked skull.
    const space = (end - m.offsetMs) * pxPerSec / 1000 - (next ? icon : icon / 2) - (lethal ? 12 : 6);
    const amount = fmtAmount(m.amount);
    const full = m.hitCount > 1 ? `${amount} (${m.hitCount})` : amount;
    // Tabular numerals at --fs-micro fit in six pixels per character.
    if (full.length * 6 <= space) return full;
    if (amount.length * 6 <= space) return amount;
  }

  const renderDamage = (row: TimelineRow, m: DamageTakenMark, idx: number, hideTime: boolean, key: string) => {
    const label = damageLabel(row, m, idx, hideTime);
    const death = m.deathOffsetMs;
    const lethal = death != null;
    const linked = lethal && revealDeathKey === deathKey(m.pullId, m.actorId, death);
    const absorbedOnly = m.amount === 0 && (m.absorbed ?? 0) > 0;
    const time = m.offsetMs - (row.startMs ?? 0);
    return (
      <button
        type="button"
        key={key}
        ref={linked ? (button) => { linkedHit.current = button && { button, offsetMs: m.offsetMs }; } : undefined}
        className={`tl-cast tl-dmg${lethal ? ' tl-dmg-lethal' : ''}${absorbedOnly ? ' tl-dmg-absorbed' : ''}${linked ? ' is-selected' : ''}`}
        aria-current={linked || undefined}
        aria-haspopup="dialog"
        aria-label={`${m.abilityName}, ${hitTime(time)}, ${m.amount} taken${lethal ? ', lethal' : absorbedOnly ? ', fully absorbed' : ''}`}
        style={{ left: `${pct(m.offsetMs, maxMs)}%` }}
        onClick={(e) => inspectDamage(row, m, key, e.currentTarget)}
        onFocus={(e) => revealMark(e, m.offsetMs)}
        {...anchorProps(m.abilityId, <DamageStats mark={m} startMs={row.startMs} />)}
      >
        <CastIcon icon={m.icon} onFail={markIconFailed} />
        {label && <span className="tl-cast-time tl-dmg-amt">{label}</span>}
      </button>
    );
  };

  // Adaptive time axis: pick the finest interval whose on-screen tick spacing stays legible at the
  // current zoom/width (the old fixed 30s mushed ~20 labels into a phone-width track on long fights).
  const pxPerSec = durSec > 0 && innerW > 0 ? (innerW * zoom) / durSec : 0;
  let tickSec = TICK_SEC;
  if (pxPerSec > 0) {
    tickSec =
      TICK_STEPS_SEC.find((s) => s * pxPerSec >= MIN_TICK_PX) ?? TICK_STEPS_SEC[TICK_STEPS_SEC.length - 1]!;
    while (durSec / tickSec > 240) tickSec *= 2; // gridline-count cap at deep zooms
  }
  const tickStepMs = tickSec * 1000;
  // First tick: 0 normally; in anchored mode the series radiates from the anchor so 0:00 lands
  // exactly on the phase start, which puts the first tick somewhere in [0, step).
  const firstTickMs = anchorMs != null ? anchorMs - tickStepMs * Math.floor(anchorMs / tickStepMs) : 0;
  const ticks: number[] = [];
  for (let t = firstTickMs; t <= maxMs; t += tickStepMs) ticks.push(t);
  // The same series expressed as a repeat, for the painted row gridlines. A uniform step is what
  // makes this exact: every tick above sits at firstTick + k * step.
  const gridStepPct = maxMs > 0 ? (tickStepMs / maxMs) * 100 : 100;
  const gridOffsetPct = maxMs > 0 ? (firstTickMs / maxMs) * 100 : 0;
  // When casts average closer than their own icons, the per-cast time labels are pure overlap.
  const dense = pxPerSec > 0 && pxPerSec < DENSE_PX_PER_SEC;
  /** A row whose own casts sit closer than icon+label width hides its labels (boss rows pack far
      tighter than player rows, so the global cutoff alone isn't enough). */
  const rowIsDense = (uses: TimelineMark[]): boolean => {
    if (pxPerSec <= 0 || uses.length < 2) return false;
    const xs = uses.map((u) => u.offsetMs).sort((a, b) => a - b);
    const gaps = xs.slice(1).map((x, i) => ((x - xs[i]!) / 1000) * pxPerSec).sort((a, b) => a - b);
    // Median gap vs icon + time-label width: ~24px + ~26px label on desktop/tablet; the phone
    // density experiment (comments.md #50) shrinks icons to 16px, so the cutoff shrinks with it.
    return gaps[Math.floor(gaps.length / 2)]! < (tier === 'phone' ? 40 : 52);
  };

  // Phone parks the zoom cluster in the rail-chip strip (LayoutShell's portal target) instead of
  // floating it over the timeline, where it used to cover the bottom rows (it sat fixed above the
  // bottom nav). Docked = part of the strip's chrome row; nothing to obscure.
  const strip = useStripActionsTarget();
  const zoomCluster = !fine && (
    <div className={`tl-zoom-reset tl-zoom-cluster${strip ? ' tl-zoom-cluster--docked' : ''}`}>
      <button type="button" onClick={() => zoomBy(1 / BUTTON_ZOOM_STEP)} aria-label="Zoom out" disabled={zoom <= MIN_ZOOM}>
        −
      </button>
      <span className="tl-zoom-x">{zoom.toFixed(1)}×</span>
      <button type="button" onClick={() => zoomBy(BUTTON_ZOOM_STEP)} aria-label="Zoom in" disabled={zoom >= MAX_ZOOM}>
        +
      </button>
      {Math.abs(zoom - defaultZoom) > 0.01 && (
        <button type="button" className="tl-zoom-reset-btn" onClick={resetZoom}>
          Reset
        </button>
      )}
    </div>
  );

  return (
    <div className="tl-wrap">
      {/* Drag-select marquee (WCL-style zoom): drawn over the whole timeline while the mouse
          sweeps a time range; released → zoom so that range fills the track. */}
      {selBox && selBox.x1 > selBox.x0 && (
        <div
          className="tl-select-box"
          aria-hidden="true"
          style={{ left: labelW + selBox.x0, width: selBox.x1 - selBox.x0 }}
        />
      )}
      {/* Coarse pointers always get an explicit zoom path (pinch can misfire; without buttons
          there is no way INTO zoom — RESPONSIVE.md #5.4). Fine pointers keep the zoomed-only chip. */}
      {!fine ? (
        strip ? createPortal(zoomCluster, strip) : zoomCluster
      ) : (
        // Always present so the way back to the full timeline is discoverable before ever zooming
        // (comments.md follow-up); idle at the default view, it turns into the reset action once
        // the view is zoomed, panned, or segment-focused.
        (() => {
          const resettable = Math.abs(zoom - defaultZoom) > 0.01 || panned || !!focusWindow;
          return (
            <button
              type="button"
              className={`tl-zoom-reset${resettable ? '' : ' tl-zoom-reset--idle'}`}
              onClick={resettable ? resetZoom : undefined}
              disabled={!resettable}
              title={
                resettable
                  ? 'Back to the full timeline'
                  : 'Drag to select a time range to zoom in · scroll to pan'
              }
            >
              {zoom.toFixed(1)}×{resettable && <span className="tl-zoom-reset-x">Reset</span>}
            </button>
          );
        })()
      )}
      <div
        ref={scrollRef}
        className={`timeline${zoom > 1 ? ' is-zoomed' : ''}${dense ? ' tl-dense' : ''}${axisBands?.length ? ' tl-has-bands' : ''}`}
        style={{
          // Gridlines are a painted repeat on .tl-track rather than a div per tick per row; these
          // two numbers are the whole geometry. See the .tl-track rule in styles.css.
          ['--tl-grid-step' as string]: `${gridStepPct}%`,
          ['--tl-grid-offset' as string]: `${gridOffsetPct}%`,
        }}
        onPointerDown={onPointerDown}
        onPointerMove={onPointerMove}
        onPointerUp={endDrag}
        onPointerCancel={endDrag}
        onClickCapture={onClickCapture}
      >
      {/* Axis */}
      <div className="tl-row tl-axis">
        <div className="tl-label">
          {progress && (
            <span className="tl-progress" role="status" aria-label={`${progress.ready} of ${progress.total} pulls loaded`}>
              {progress.ready} / {progress.total} pulls
            </span>
          )}
        </div>
        <div className="tl-track">
          {ticks.map((t) => (
            <div
              key={t}
              className={`tl-tick${t === (anchorMs ?? 0) ? ' tl-tick-zero' : ''}`}
              style={{ left: `${pct(t, maxMs)}%` }}
            >
              <span>{fmtT(t)}</span>
            </div>
          ))}
          {axisPhases?.map((ph, i) => (
            <div key={`ap-${i}`} className="tl-phase-axis" style={{ left: `${pct(ph.offsetMs, maxMs)}%` }}>
              <span>{ph.name}</span>
            </div>
          ))}
          {/* Labeled marquee bands (dungeon boss segments); click toggles segment focus. */}
          {axisBands?.map((b) => {
            const cls = `tl-band-axis${b.trash ? ' tl-band-axis--trash' : ''}${b.active ? ' is-active' : ''}`;
            // With a mob roster, the hover card replaces the native title (it carries the same
            // focus hint plus the roster); without one, the plain title stays.
            const hoverable = fine && !!b.enemies?.length;
            return onBandClick ? (
              <button
                key={`ab-${b.key}`}
                type="button"
                className={cls}
                style={{ left: `${pct(b.startMs, maxMs)}%`, width: `${pct(b.endMs - b.startMs, maxMs)}%` }}
                onClick={() => onBandClick(b.key)}
                onMouseEnter={hoverable ? (e) => showBandTip(b, e.currentTarget) : undefined}
                onMouseLeave={hoverable ? () => setBandTip(null) : undefined}
                title={
                  hoverable
                    ? undefined
                    : b.active
                      ? `${b.name}: back to the full run`
                      : `${b.name}: focus this segment`
                }
              >
                <span>{b.name}</span>
              </button>
            ) : (
              <div
                key={`ab-${b.key}`}
                className={cls}
                style={{ left: `${pct(b.startMs, maxMs)}%`, width: `${pct(b.endMs - b.startMs, maxMs)}%` }}
                title={b.name}
              >
                <span>{b.name}</span>
              </div>
            );
          })}
        </div>
        {/* Pan position indicator: which fragment of the fight the viewport shows while zoomed.
            Not inside .tl-track (it must not translate with the pan). paintView sizes it. */}
        {zoom > 1 && (
          <div className="tl-minimap" aria-hidden="true">
            <div className="tl-minimap-win" />
          </div>
        )}
      </div>

      {/* Rows */}
      {rows.map((row, idx) => {
        // Role/group header when the group changes (by-pull view).
        const showGroup = row.group != null && row.group !== rows[idx - 1]?.group;
        // Matches `.tl-dense .tl-cast-time, .tl-row-dense .tl-cast-time { display: none }` exactly,
        // so skipping the node changes node count and nothing else.
        const rowDense = rowIsDense(row.uses);
        const seen = new Map<string, number>();
        const keys = row.uses.map((u) => markKey(u, row.startMs ?? 0, seen));
        const hideTime = dense || rowDense;
        const { onLabelClick } = row;
        const activate = rowJump && onLabelClick ? () => {
          jumpOrigin.current = rowJump.originId;
          onLabelClick();
        } : onLabelClick;
        return (
        <Fragment key={rowJump ? `${rowJump.mode}:${row.id}` : row.id}>
        {showGroup && (
          <div className="tl-grouphead">
            <span>{row.group}</span>
          </div>
        )}
        <div
          className={`tl-row${row.sticky ? ' tl-row--sticky' : ''}${rowDense ? ' tl-row-dense' : ''}`}
          data-raid-casts={castSource ? true : undefined}
          data-timeline-row={row.id}
          aria-busy={row.pending || undefined}
        >
          <div
            className={`tl-label${row.onLabelClick ? ' tl-label--link' : ''}`}
            style={row.accent ? { borderLeftColor: row.accent } : undefined}
            data-jump-id={rowJump && activate ? row.id : undefined}
            onClick={activate}
            onKeyDown={activate ? (e) => {
              if (e.key !== 'Enter' && e.key !== ' ') return;
              if (rowJump) {
                e.preventDefault();
                if (e.repeat) return;
              }
              activate();
            } : undefined}
            role={row.onLabelClick ? 'button' : undefined}
            tabIndex={row.onLabelClick ? 0 : undefined}
            title={row.onLabelClick ? (row.labelTitle ?? 'Open the by-player view') : undefined}
          >
            <span className="tl-label-main">{row.labelMain}</span>
            {row.labelSub != null && <span className="tl-label-sub">{row.labelSub}</span>}
          </div>
          <div className="tl-track">
            {/* Gridlines are painted by .tl-track's background, not rendered per row. */}
            {/* marquee bands (dungeon segments): a light wash under everything else — green for
                bosses, neutral for trash packs; the unshaded gaps between bands are downtime */}
            {row.bands?.map((b) => (
              <div
                key={`b-${b.key}`}
                className={`tl-band${b.trash ? ' tl-band--trash' : ''}${b.active ? ' is-active' : ''}`}
                style={{ left: `${pct(b.startMs, maxMs)}%`, width: `${pct(b.endMs - b.startMs, maxMs)}%` }}
                title={b.name}
              />
            ))}
            {/* shaded region before this row's fight start (phase alignment pads short-P1 pulls right) */}
            {(row.startMs ?? 0) > 0 && (
              <div
                className="tl-beyond tl-before"
                style={{ left: 0, width: `${pct(row.startMs!, maxMs)}%` }}
                title={`Started at ${fmtT(row.startMs!)}`}
              />
            )}
            {/* shaded region beyond this row's fight end */}
            {row.durationMs < maxMs && (
              <div
                className="tl-beyond"
                style={{ left: `${pct(row.durationMs, maxMs)}%`, right: 0 }}
                title={`Ended at ${fmtT(row.durationMs)}`}
              />
            )}
            {/* phase lines */}
            {row.phases?.map((ph, i) => (
              <div
                key={`ph-${i}`}
                className="tl-phase"
                style={{ left: `${pct(ph.offsetMs, maxMs)}%` }}
                title={`${ph.name} — ${fmtT(ph.offsetMs)}`}
              />
            ))}
            {/* duration windows (faint neutral bars behind icons) */}
            {row.uses.map((u, wi) =>
              u.durationMs ? (
                <div
                  key={`win-${keys[wi]}`}
                  className="tl-window"
                  style={{
                    left: `${pct(u.offsetMs, maxMs)}%`,
                    width: `${pct(Math.min(u.durationMs, row.durationMs - u.offsetMs), maxMs)}%`,
                    minWidth: 0,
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
                  title={`Died at ${mmss(d - (row.startMs ?? 0))} — open death detail`}
                  aria-label={`Death details at ${mmss(d - (row.startMs ?? 0))}`}
                  onClick={() => onDeathClick(row.id, d - (row.startMs ?? 0))}
                >
                  <span className="tl-skull">💀</span>
                </button>
              ) : (
                <div key={`d-${i}`} className="tl-death" style={{ left: `${pct(d, maxMs)}%` }} title={`Died at ${mmss(d - (row.startMs ?? 0))}`}>
                  <span className="tl-skull">💀</span>
                </div>
              ),
            )}
            {/* markers — cooldown casts (M1) or damage-taken hits (M3.1) */}
            {row.uses.map((u, i) =>
              isDamageMark(u)
                ? renderDamage(row, u, i, hideTime, keys[i]!)
                : renderCast(row, u, hideTime, keys[i]!),
            )}
            {row.pending ? (
              <div className="tl-pending" aria-hidden="true" style={{
                left: `${pct(row.startMs ?? 0, maxMs)}%`,
                right: `${100 - pct(row.durationMs, maxMs)}%`,
              }} />
            ) : row.uses.length === 0 && <div className="tl-empty">{emptyLabel ?? 'no tracked casts'}</div>}
          </div>
        </div>
        </Fragment>
        );
      })}
      </div>
      {!damage && tooltip}
      {damage && (
        <DamageInspector selection={damage} row={rows.find((r) => r.id === damage.rowId)} onClose={() => setDamage(null)}
          onDeathClick={onDeathClick} onDamageDeath={onDamageDeath} />
      )}
      {/* Segment mob-roster card: every creature in the hovered pull, with head-counts. */}
      {bandTip &&
        createPortal(
          <div className="tl-band-tip" style={{ left: bandTip.left, top: bandTip.top }} role="tooltip">
            <div className="tl-band-tip-head">
              <span className="tl-band-tip-name">{bandTip.band.name}</span>
              <span className="tl-band-tip-hint">
                {bandTip.band.active ? 'click: back to the full run' : 'click: focus this segment'}
              </span>
            </div>
            <ul className="tl-band-tip-mobs">
              {bandTip.band.enemies!.map((m) => (
                <li key={m.gameID}>
                  {/* The boss segment's namesake gets its journal portrait; everything else
                      uses WCL's curated per-creature icon, badge when WCL has none. */}
                  {!bandTip.band.trash && m.name === bandTip.band.name ? (
                    <JournalBossIcon name={m.name} size={ICON.sm} />
                  ) : (
                    <NpcIcon iconSlug={m.icon} displayId={m.displayId} name={m.name} size={ICON.sm} />
                  )}
                  <span className="tl-band-tip-mob">{m.name}</span>
                  {m.count > 1 && <span className="tl-band-tip-count">×{m.count}</span>}
                </li>
              ))}
            </ul>
          </div>,
          document.body,
        )}
      {/* Tap-to-inspect (coarse pointers): the same spell card the hover tooltip shows, in a
          bottom sheet (RESPONSIVE.md #5.2). */}
      {inspect && (
        <Sheet label={inspect.title} variant="spell" onClose={() => setInspect(null)}>
          <div className="spell-sheet">
            <SpellCard id={inspect.id} header={inspect.header} />
          </div>
        </Sheet>
      )}
    </div>
  );
}
