import { useLayoutEffect, useMemo, useRef, useState } from 'react';
import { usePointerKind } from '../responsive.js';

/**
 * A top-down position map in yards (docs/SPEC-ULATEK-REVIEW.md). Plain SVG, no pan or zoom.
 *
 * The SVG's viewBox is its measured pixel size, and every yard is projected into pixels here, so
 * markers, strokes and type keep their token sizes at any width instead of scaling with the map.
 *
 * Draws only logged or plainly derived things: square markers (the design system has no rounding),
 * class-colored player marks, grayscale NPCs and chrome, `--danger` deaths, short dashed axis lines
 * from emitters, optional tracks, and a yard scale bar. Never wave fronts, widths, lanes or rings.
 */

/**
 * Mirror the map left to right. Handedness of the WCL frame is unproven (spec "Before ungating"):
 * the mirrored decode fits the logs equally well. This is the one switch; projection, labels and
 * the boss-side wording all read it.
 */
export const FLIP_X = false;

export interface MapBounds {
  minX: number;
  maxX: number;
  minY: number;
  maxY: number;
}

export type MarkerStyle = 'player' | 'hit' | 'death' | 'emitter' | 'boss' | 'tail' | 'soak';

export interface MapMarker {
  id: string;
  x: number;
  y: number;
  style: MarkerStyle;
  /** Class color for player and hit marks. Everything else is a token. */
  color?: string;
  /** Short text drawn beside the marker. */
  label?: string;
  /** Accessible title and the tap or hover readout. */
  title: string;
}

/** A short line from a point in its facing, in yards. Clipped to the map. */
export interface MapAxis {
  id: string;
  x: number;
  y: number;
  /** Radians, atan2(dy, dx) in the fight frame. */
  heading: number;
  /** Yards. */
  length: number;
}

export interface MapTrack {
  id: string;
  color: string;
  segments: { x: number; y: number }[][];
}

/** Whether a screen x is on the left half of the map for a fight-frame x (honours FLIP_X). */
export function screenSide(x: number, centreX: number): 'left' | 'right' {
  return x < centreX !== FLIP_X ? 'left' : 'right';
}

/**
 * Yards to screen pixels: equal aspect, x right and y up (FLIP_X mirrors x). `width` is the full
 * SVG width; the plot keeps `pad` pixels clear on every side.
 */
export function makeProjection(bounds: MapBounds, width: number, pad: number) {
  const spanX = Math.max(bounds.maxX - bounds.minX, 1);
  const spanY = Math.max(bounds.maxY - bounds.minY, 1);
  const scale = Math.max(width - 2 * pad, 1) / spanX;
  const height = spanY * scale + 2 * pad;
  const toScreen = (x: number, y: number): [number, number] => [
    pad + (FLIP_X ? bounds.maxX - x : x - bounds.minX) * scale,
    pad + (bounds.maxY - y) * scale,
  ];
  return { scale, height, toScreen };
}

/** Pad bounds by `margin` yards on every side. */
export function padBounds(b: MapBounds, margin: number): MapBounds {
  return { minX: b.minX - margin, maxX: b.maxX + margin, minY: b.minY - margin, maxY: b.maxY + margin };
}

/** Marker edge in px per style: full map, then small multiple. */
const SIZE: Record<MarkerStyle, [number, number]> = {
  soak: [15, 7],
  boss: [13, 7],
  tail: [11, 6],
  emitter: [9, 5],
  player: [7, 3],
  hit: [11, 5],
  death: [11, 5],
};
/** Draw order, back to front. */
const LAYER: MarkerStyle[] = ['soak', 'boss', 'tail', 'emitter', 'player', 'hit', 'death'];

const PAD = { full: 14, compact: 6 };
const DEFAULT_WIDTH = 320;
/** Pick radius for hover (fine pointer) and tap (half of --touch-target). */
const PICK_PX = { fine: 12, coarse: 22 };
const SCALE_STEPS = [5, 10, 20, 25, 50];
/** Rough width of one label glyph at --fs-meta, for choosing the label's side. */
const LABEL_CHAR_PX = 6.5;

/** An X inside a square of half-edge `h` centred on (x, y). */
export function crossPath(x: number, y: number, h: number): string {
  return `M${x - h} ${y - h}L${x + h} ${y + h}M${x - h} ${y + h}L${x + h} ${y - h}`;
}

interface Props {
  bounds: MapBounds;
  markers: MapMarker[];
  axes?: MapAxis[];
  tracks?: MapTrack[];
  /** Small multiple: smaller marks, no labels, readout or scale bar, not interactive. */
  compact?: boolean;
  /** Accessible name of the map. */
  label: string;
}

export function PositionMap({ bounds, markers, axes = [], tracks = [], compact = false, label }: Props) {
  const wrapRef = useRef<HTMLDivElement>(null);
  const [width, setWidth] = useState(DEFAULT_WIDTH);
  const pointer = usePointerKind();
  const [hoverId, setHoverId] = useState<string | null>(null);
  const [pickedId, setPickedId] = useState<string | null>(null);

  useLayoutEffect(() => {
    const el = wrapRef.current;
    if (!el) return;
    const measure = () => {
      const w = Math.floor(el.getBoundingClientRect().width);
      if (w > 0) setWidth(w);
    };
    measure();
    const ro = new ResizeObserver(measure);
    ro.observe(el);
    return () => ro.disconnect();
  }, []);

  const pad = compact ? PAD.compact : PAD.full;
  const proj = useMemo(() => makeProjection(bounds, width, pad), [bounds, width, pad]);
  const sizeIdx = compact ? 1 : 0;

  const placed = useMemo(
    () =>
      markers
        .filter((m) => Number.isFinite(m.x) && Number.isFinite(m.y))
        .map((m) => {
          const [sx, sy] = proj.toScreen(m.x, m.y);
          return { m, sx, sy, size: SIZE[m.style][sizeIdx] };
        }),
    [markers, proj, sizeIdx],
  );
  const byLayer = useMemo(
    () => LAYER.flatMap((style) => placed.filter((p) => p.m.style === style)),
    [placed],
  );

  // A marker that is no longer drawn (step change) cannot stay picked.
  const picked = placed.find((p) => p.m.id === pickedId) ?? null;
  const hovered = placed.find((p) => p.m.id === hoverId) ?? null;
  const shown = hovered ?? picked;

  /** The marker nearest a pointer event, within the pick radius. */
  function nearest(e: React.PointerEvent | React.MouseEvent, radius: number) {
    const svg = e.currentTarget as SVGSVGElement;
    const r = svg.getBoundingClientRect();
    const k = r.width > 0 ? width / r.width : 1;
    const px = (e.clientX - r.left) * k;
    const py = (e.clientY - r.top) * k;
    let best: (typeof placed)[number] | null = null;
    let bestD = radius;
    for (const p of placed) {
      const d = Math.hypot(p.sx - px, p.sy - py);
      if (d <= bestD) {
        best = p;
        bestD = d;
      }
    }
    return best;
  }

  const scaleBar = useMemo(() => {
    const yd = SCALE_STEPS.find((s) => s * proj.scale >= 48) ?? SCALE_STEPS[SCALE_STEPS.length - 1]!;
    return { yd, px: yd * proj.scale };
  }, [proj.scale]);

  const interactive = !compact;

  return (
    <div className={`pm${compact ? ' pm--compact' : ''}`} ref={wrapRef}>
      <svg
        className="pm-svg"
        width={width}
        height={proj.height}
        viewBox={`0 0 ${width} ${proj.height}`}
        role={compact ? undefined : 'group'}
        aria-label={compact ? undefined : label}
        aria-hidden={compact ? true : undefined}
        onPointerMove={
          interactive && pointer === 'fine'
            ? (e) => setHoverId(nearest(e, PICK_PX.fine)?.m.id ?? null)
            : undefined
        }
        onPointerLeave={interactive ? () => setHoverId(null) : undefined}
        onClick={
          interactive
            ? (e) => setPickedId(nearest(e, PICK_PX[pointer])?.m.id ?? null)
            : undefined
        }
      >
        {tracks.map((t) =>
          t.segments.map((seg, i) => (
            <polyline
              key={`${t.id}:${i}`}
              className="pm-track"
              stroke={t.color}
              points={seg.map((s) => proj.toScreen(s.x, s.y).join(',')).join(' ')}
            />
          )),
        )}
        {axes.map((a) => {
          const [x1, y1] = proj.toScreen(a.x, a.y);
          const [x2, y2] = proj.toScreen(a.x + a.length * Math.cos(a.heading), a.y + a.length * Math.sin(a.heading));
          return <line key={a.id} className="pm-axis" x1={x1} y1={y1} x2={x2} y2={y2} />;
        })}
        {byLayer.map(({ m, sx, sy, size }) => (
          <g key={m.id} className={`pm-mark pm-mark--${m.style}`} data-style={m.style}>
            <title>{m.title}</title>
            <rect
              x={sx - size / 2}
              y={sy - size / 2}
              width={size}
              height={size}
              fill={m.style === 'player' ? m.color : undefined}
              stroke={m.style === 'hit' ? m.color : undefined}
            />
            {/* A cross inside the death square: the Death Knight class color is red too. */}
            {m.style === 'death' && <path className="pm-death-x" d={crossPath(sx, sy, size / 2 - 2)} />}
          </g>
        ))}
        {shown && (
          <rect
            className="pm-sel"
            x={shown.sx - shown.size / 2 - 3}
            y={shown.sy - shown.size / 2 - 3}
            width={shown.size + 6}
            height={shown.size + 6}
          />
        )}
        {!compact &&
          placed
            .filter((p) => p.m.label)
            .map(({ m, sx, sy, size }) => {
              // Labels sit on the side away from the map's middle, where the raid stands, unless
              // the edge leaves no room for the text.
              const room = (m.label!.length + 1) * LABEL_CHAR_PX + size / 2 + 4;
              const outward = sx < width / 2 ? 'left' : 'right';
              const fitsOut = outward === 'left' ? sx - room > 0 : sx + room < width;
              const right = fitsOut ? outward === 'right' : outward === 'left';
              return (
                <text
                  key={`${m.id}:label`}
                  className="pm-label"
                  x={right ? sx + size / 2 + 4 : sx - size / 2 - 4}
                  y={sy}
                  textAnchor={right ? 'start' : 'end'}
                  dominantBaseline="central"
                >
                  {m.label}
                </text>
              );
            })}
        {!compact && (
          <g className="pm-scale">
            <line x1={pad} y1={proj.height - pad} x2={pad + scaleBar.px} y2={proj.height - pad} />
            <line x1={pad} y1={proj.height - pad - 3} x2={pad} y2={proj.height - pad + 3} />
            <line
              x1={pad + scaleBar.px}
              y1={proj.height - pad - 3}
              x2={pad + scaleBar.px}
              y2={proj.height - pad + 3}
            />
            <text x={pad} y={proj.height - pad - 6}>
              {scaleBar.yd} yd
            </text>
          </g>
        )}
      </svg>
      {!compact && (
        <div className="pm-readout" aria-live="polite">
          {shown?.m.title ?? ''}
        </div>
      )}
    </div>
  );
}
