import { useId, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { usePointerKind } from '../responsive.js';
import type { ReviewMapArt } from '../reviewMaps.js';

/**
 * A top-down position map in yards (docs/SPEC-ULATEK-REVIEW.md). Plain SVG, no pan or zoom.
 *
 * Every point goes through one affine from fight-frame yards to screen pixels. With arena art
 * (`reviewMaps.ts`) that is the art's measured `toPixel` followed by a crop to `bounds`; without
 * art it is a plain scaled floor, x right and y up. The SVG's viewBox is its measured pixel size,
 * so markers, strokes and type keep their token sizes at any width.
 *
 * Draws only logged or plainly derived things: circular spec icons for players (the owner-approved
 * exception to "no rounding", DESIGN.md §1), shaped NPC and mechanic marks, `--danger` deaths, short
 * dashed facing lines from emitters, optional tracks, and a yard scale bar. Never wave fronts,
 * widths, lanes or radius rings.
 */

/**
 * Mirror the plain floor left to right. Handedness of the WCL frame is unproven (spec "Before
 * ungating"). Only the no-art fallback reads this: with art, the measured affine carries the
 * handedness.
 */
export const FLIP_X = false;

export interface MapBounds {
  minX: number;
  maxX: number;
  minY: number;
  maxY: number;
}

/**
 * `hit` is an egg lost to a wave, `bump` to a bump, `soaked` to a soak (the intended hatch), `death`
 * a death; all four sit where the carrier was when the Shell came off.
 */
export type MarkerStyle =
  | 'player'
  | 'hit'
  | 'bump'
  | 'soaked'
  | 'death'
  | 'emitter'
  | 'boss'
  | 'tail'
  | 'soak'
  | 'egg';

export interface MapMarker {
  id: string;
  x: number;
  y: number;
  style: MarkerStyle;
  /** Class color: a player's ring, a hit's outline. Everything else is a token. */
  color?: string;
  /** Image URL: a player's spec icon, the boss portrait, the soak ability icon. */
  icon?: string;
  /** Emitter: radians, atan2(dy, dx) in the fight frame; the triangle points this way. */
  heading?: number;
  /** Player: drawn over the others, larger and with a heavier ring (a bump's victims). */
  emphasis?: boolean;
  /** Player: what they carry, shown as a badge on the icon. */
  badge?: 'egg' | 'doom';
  /** Egg: what the log shows of it at the shown time, and how much of that is left (0 to 1). */
  egg?: { state: 'shield' | 'health' | 'taken' | 'broken'; level: number };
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

/**
 * One wave's estimated trail: from its emitter along `heading` up to the front at `front` yards
 * (null without a wave model: only the guide is drawn). The guide runs on, faint, to `guide` yards.
 */
export interface MapWave {
  id: string;
  x: number;
  y: number;
  heading: number;
  front: number | null;
  guide: number;
  /** The front has reached its cap: drawn faded until the next burst. */
  spent: boolean;
}

/** The emphasised head of a wave trail, yards back from the front. No width is claimed. */
const WAVE_HEAD_YD = 3;

export interface MapTrack {
  id: string;
  color: string;
  segments: { x: number; y: number }[][];
}

type Affine = [number, number, number, number, number, number];
const apply = (m: Affine, x: number, y: number): [number, number] => [
  m[0] * x + m[1] * y + m[2],
  m[3] * x + m[4] * y + m[5],
];

export interface Projection {
  /** Screen pixels per yard. */
  scale: number;
  height: number;
  toScreen: (x: number, y: number) => [number, number];
  /** The arena art placed in screen pixels, when there is art. */
  image?: { href: string; x: number; y: number; width: number; height: number };
}

/**
 * Yards to screen pixels for a map `width` wide with `pad` pixels clear on each side, cropped to
 * `bounds`. With `art`, points go through its `toPixel` first (any rotation or flip it carries);
 * without, x runs right (FLIP_X mirrors it) and y up. Equal aspect either way.
 */
export function makeProjection(bounds: MapBounds, width: number, pad: number, art?: ReviewMapArt): Projection {
  const inner = Math.max(width - 2 * pad, 1);
  // World to "base" pixels (image pixels with art; yards with y flipped without).
  const base: Affine = art ? [...art.toPixel] : [FLIP_X ? -1 : 1, 0, 0, 0, -1, 0];
  const corners = [
    apply(base, bounds.minX, bounds.minY),
    apply(base, bounds.minX, bounds.maxY),
    apply(base, bounds.maxX, bounds.minY),
    apply(base, bounds.maxX, bounds.maxY),
  ];
  const ox = Math.min(...corners.map((c) => c[0]));
  const oy = Math.min(...corners.map((c) => c[1]));
  const cropW = Math.max(Math.max(...corners.map((c) => c[0])) - ox, 1e-6);
  const cropH = Math.max(Math.max(...corners.map((c) => c[1])) - oy, 1e-6);
  const s = inner / cropW;
  const m: Affine = [
    base[0] * s,
    base[1] * s,
    (base[2] - ox) * s + pad,
    base[3] * s,
    base[4] * s,
    (base[5] - oy) * s + pad,
  ];
  // Pixels per yard from the linear part's area scale (the art is registered without shear).
  const scale = Math.sqrt(Math.abs(m[0] * m[4] - m[1] * m[3]));
  return {
    scale,
    height: cropH * s + 2 * pad,
    toScreen: (x, y) => apply(m, x, y),
    image: art
      ? { href: art.src, x: pad - ox * s, y: pad - oy * s, width: art.width * s, height: art.height * s }
      : undefined,
  };
}

/** Which half of the drawn map a fight-frame point falls on, relative to another point. */
export function screenSide(
  p: { x: number; y: number },
  centre: { x: number; y: number },
  art?: ReviewMapArt,
): 'left' | 'right' {
  const dx = p.x - centre.x;
  const dy = p.y - centre.y;
  const sx = art ? art.toPixel[0] * dx + art.toPixel[1] * dy : FLIP_X ? -dx : dx;
  return sx < 0 ? 'left' : 'right';
}

/** Pad bounds by `margin` yards on every side. */
export function padBounds(b: MapBounds, margin: number): MapBounds {
  return { minX: b.minX - margin, maxX: b.maxX + margin, minY: b.minY - margin, maxY: b.maxY + margin };
}

/** An X inside a square of half-edge `h` centred on (x, y). */
export function crossPath(x: number, y: number, h: number): string {
  return `M${x - h} ${y - h}L${x + h} ${y + h}M${x - h} ${y + h}L${x + h} ${y - h}`;
}

/** A triangle centred on (x, y) pointing along screen angle `a` (radians), `r` to its tip. */
export function trianglePath(x: number, y: number, r: number, a: number): string {
  const pt = (t: number, k: number) => `${x + k * Math.cos(t)} ${y + k * Math.sin(t)}`;
  return `M${pt(a, r)}L${pt(a + 2.45, r * 0.85)}L${pt(a - 2.45, r * 0.85)}Z`;
}

/** A diamond centred on (x, y), `h` from centre to each corner. */
function diamondPath(x: number, y: number, h: number): string {
  return `M${x} ${y - h}L${x + h} ${y}L${x} ${y + h}L${x - h} ${y}Z`;
}

/** Marker edge in px per style: full map, then small multiple. Players size with the map. */
const SIZE: Record<Exclude<MarkerStyle, 'player'>, [number, number]> = {
  soak: [18, 7],
  boss: [22, 9],
  tail: [14, 7],
  emitter: [18, 8],
  hit: [14, 5],
  death: [11, 5],
  bump: [14, 5],
  soaked: [14, 5],
  egg: [10, 5],
};
/** Player icon diameter: about a 18th of the map's width, 18 to 24 px. */
const playerSize = (width: number, compact: boolean) =>
  compact ? 4 : Math.min(24, Math.max(18, Math.round(width / 18)));
/** Draw order, back to front. */
// Hits are hollow and sit over the players, so a hit is never hidden under a stack of icons.
const LAYER: MarkerStyle[] = ['egg', 'soak', 'boss', 'tail', 'emitter', 'player', 'soaked', 'bump', 'hit', 'death'];
/** Icon art is zoomed past the clip so its own bevel is cropped away (as SpellIcon does). */
const ICON_ZOOM = 1.2;
/** An emphasised player's icon is this much larger. */
const EMPHASIS_SCALE = 1.35;

const PAD = { full: 14, compact: 6 };
const DEFAULT_WIDTH = 320;
/** Pick radius for hover (fine pointer) and tap (half of --touch-target). */
const PICK_PX = { fine: 12, coarse: 22 };
const SCALE_STEPS = [5, 10, 20, 25, 50];
/** Rough width of one label glyph at --fs-meta, for choosing the label's side. */
const LABEL_CHAR_PX = 6.5;

interface Props {
  bounds: MapBounds;
  markers: MapMarker[];
  axes?: MapAxis[];
  tracks?: MapTrack[];
  waves?: MapWave[];
  /** Arena art for this map, when registered; otherwise a plain floor. */
  art?: ReviewMapArt;
  /** Small multiple: smaller marks, no labels, readout or scale bar, not interactive. */
  compact?: boolean;
  /** Accessible name of the map. */
  label: string;
}

export function PositionMap({ bounds, markers, axes = [], tracks = [], waves = [], art, compact = false, label }: Props) {
  const wrapRef = useRef<HTMLDivElement>(null);
  const [width, setWidth] = useState(DEFAULT_WIDTH);
  const pointer = usePointerKind();
  const [hoverId, setHoverId] = useState<string | null>(null);
  const [pickedId, setPickedId] = useState<string | null>(null);
  const [brokenIcons, setBrokenIcons] = useState<ReadonlySet<string>>(new Set());
  const clipId = `pm-clip-${useId().replace(/:/g, '')}`;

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
  const proj = useMemo(() => makeProjection(bounds, width, pad, art), [bounds, width, pad, art]);
  const pSize = playerSize(width, compact);

  const placed = useMemo(
    () =>
      markers
        .filter((m) => Number.isFinite(m.x) && Number.isFinite(m.y))
        .map((m) => {
          const [sx, sy] = proj.toScreen(m.x, m.y);
          const size =
            m.style === 'player' ? Math.round(pSize * (m.emphasis ? EMPHASIS_SCALE : 1)) : SIZE[m.style][compact ? 1 : 0];
          // Screen angle of the facing: project a point a yard ahead, so any flip or rotation in
          // the projection is honoured.
          let angle = 0;
          if (m.heading != null) {
            const [hx, hy] = proj.toScreen(m.x + Math.cos(m.heading), m.y + Math.sin(m.heading));
            angle = Math.atan2(hy - sy, hx - sx);
          }
          return { m, sx, sy, size, angle };
        }),
    [markers, proj, pSize, compact],
  );
  type Placed = (typeof placed)[number];

  // Back to front: by layer; among players the affected ones, then the picked one, on top.
  const ordered = useMemo(() => {
    const rank = (p: Placed) =>
      LAYER.indexOf(p.m.style) * 4 + (p.m.emphasis ? 1 : 0) + (p.m.id === pickedId ? 2 : 0);
    return [...placed].sort((a, b) => rank(a) - rank(b));
  }, [placed, pickedId]);

  // A marker that is no longer drawn (step change) cannot stay picked.
  const picked = placed.find((p) => p.m.id === pickedId) ?? null;
  const hovered = placed.find((p) => p.m.id === hoverId) ?? null;
  const shown = hovered ?? picked;

  /** The marker nearest a pointer event, within the pick radius plus the marker's own half-size. */
  function nearest(e: React.PointerEvent | React.MouseEvent, radius: number) {
    const svg = e.currentTarget as SVGSVGElement;
    const r = svg.getBoundingClientRect();
    const k = r.width > 0 ? width / r.width : 1;
    const px = (e.clientX - r.left) * k;
    const py = (e.clientY - r.top) * k;
    let best: Placed | null = null;
    let bestD = Infinity;
    for (const p of placed) {
      const d = Math.hypot(p.sx - px, p.sy - py);
      if (d <= Math.max(radius, p.size / 2) && d < bestD) {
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

  const iconOk = (m: MapMarker) => m.icon != null && !brokenIcons.has(m.icon);
  const onIconError = (href: string) => setBrokenIcons((cur) => new Set(cur).add(href));

  function shape({ m, sx, sy, size, angle }: Placed) {
    const h = size / 2;
    switch (m.style) {
      case 'player': {
        const d = size * ICON_ZOOM;
        return (
          <>
            {iconOk(m) ? (
              <image
                href={m.icon}
                x={sx - d / 2}
                y={sy - d / 2}
                width={d}
                height={d}
                clipPath={`url(#${clipId})`}
                preserveAspectRatio="xMidYMid slice"
                onError={() => onIconError(m.icon!)}
              />
            ) : (
              <circle className="pm-player-fill" cx={sx} cy={sy} r={h} fill={m.color} />
            )}
            <circle
              className={`pm-player-ring${m.emphasis ? ' pm-player-ring--em' : ''}`}
              cx={sx}
              cy={sy}
              r={h - 0.75}
              stroke={m.color}
            />
            {m.badge && (
              // A carried egg: a small square for a Noxious Shell egg, a diamond for the Doomscale
              // egg, at the icon's upper right.
              <path
                className={`pm-badge pm-badge--${m.badge}`}
                d={
                  m.badge === 'doom'
                    ? `M${sx + h * 0.75} ${sy - h - 1}l5 5-5 5-5-5Z`
                    : `M${sx + h * 0.75 - 3.5} ${sy - h * 0.75 - 3.5}h7v7h-7Z`
                }
              />
            )}
          </>
        );
      }
      case 'egg': {
        // An egg: a small square whose fill shows what is left of what the log shows (shield, then
        // health). A picked-up egg is a hollow dashed square: carried egg health is not logged.
        const lvl = Math.max(0, Math.min(1, m.egg?.level ?? 0));
        const state = m.egg?.state ?? 'health';
        return (
          <>
            <rect className={`pm-egg pm-egg--${state}`} x={sx - h} y={sy - h} width={size} height={size} />
            {state === 'broken' && <path className="pm-egg-broken" d={crossPath(sx, sy, h - 2)} />}
            {(state === 'shield' || state === 'health') && lvl > 0 && (
              <rect
                className={`pm-egg-fill pm-egg-fill--${state}`}
                x={sx - h + 1.5}
                y={sy + h - 1.5 - (size - 3) * lvl}
                width={size - 3}
                height={(size - 3) * lvl}
              />
            )}
          </>
        );
      }
      case 'emitter':
        return <path d={trianglePath(sx, sy, h, angle)} />;
      case 'tail':
        return <path d={diamondPath(sx, sy, h)} />;
      case 'death':
        return (
          <>
            <rect x={sx - h} y={sy - h} width={size} height={size} />
            <path className="pm-death-x" d={crossPath(sx, sy, h - 2)} />
          </>
        );
      case 'boss':
      case 'soak':
        return (
          <>
            {!compact && iconOk(m) && (
              <image
                href={m.icon}
                x={sx - h}
                y={sy - h}
                width={size}
                height={size}
                preserveAspectRatio="xMidYMid slice"
                onError={() => onIconError(m.icon!)}
              />
            )}
            <rect
              className={!compact && iconOk(m) ? 'pm-icon-frame' : undefined}
              x={sx - h}
              y={sy - h}
              width={size}
              height={size}
            />
          </>
        );
      case 'bump':
        // A filled class-colored core in the hollow square: the egg knocked out by another carrier.
        return (
          <>
            <rect className="pm-halo" x={sx - h} y={sy - h} width={size} height={size} />
            <rect x={sx - h} y={sy - h} width={size} height={size} stroke={m.color} />
            <rect className="pm-bump-core" x={sx - h / 2} y={sy - h / 2} width={h} height={h} style={{ fill: m.color }} />
          </>
        );
      case 'soaked':
        return (
          <>
            <rect className="pm-halo" x={sx - h} y={sy - h} width={size} height={size} />
            <rect x={sx - h} y={sy - h} width={size} height={size} stroke={m.color} />
          </>
        );
      default:
        return (
          <>
            <rect className="pm-halo" x={sx - h} y={sy - h} width={size} height={size} />
            <rect x={sx - h} y={sy - h} width={size} height={size} stroke={m.color} />
          </>
        );
    }
  }

  const interactive = !compact;

  return (
    <div className={`pm${compact ? ' pm--compact' : ''}${art ? ' pm--art' : ''}`} ref={wrapRef}>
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
        <defs>
          {/* Circle clip for player icons, sized inside the zoomed art (objectBoundingBox). */}
          <clipPath id={clipId} clipPathUnits="objectBoundingBox">
            <circle cx="0.5" cy="0.5" r={0.5 / ICON_ZOOM} />
          </clipPath>
        </defs>
        {proj.image && (
          <>
            <image
              className="pm-art"
              href={proj.image.href}
              x={proj.image.x}
              y={proj.image.y}
              width={proj.image.width}
              height={proj.image.height}
              preserveAspectRatio="none"
            />
            {/* A dark wash so marks and lines keep their contrast over the art. */}
            <rect className="pm-scrim" x="0" y="0" width={width} height={proj.height} />
          </>
        )}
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
        {waves.map((w) => {
          const at = (d: number) => proj.toScreen(w.x + d * Math.cos(w.heading), w.y + d * Math.sin(w.heading));
          const [x0, y0] = at(0);
          const front = w.front ?? 0;
          const [fx, fy] = at(front);
          const [gx, gy] = at(w.guide);
          const [hx, hy] = at(Math.max(0, front - WAVE_HEAD_YD));
          return (
            <g key={w.id} className={`pm-wave${w.spent ? ' pm-wave--spent' : ''}`} data-front={w.front ?? ''}>
              {w.guide > front && <line className="pm-wave-guide" x1={fx} y1={fy} x2={gx} y2={gy} />}
              {w.front != null && w.front > 0 && (
                <>
                  <line className="pm-halo pm-wave-halo" x1={x0} y1={y0} x2={fx} y2={fy} />
                  <line className="pm-wave-trail" x1={x0} y1={y0} x2={fx} y2={fy} />
                  <line className="pm-wave-head" x1={hx} y1={hy} x2={fx} y2={fy} />
                </>
              )}
            </g>
          );
        })}
        {axes.map((a) => {
          const [x1, y1] = proj.toScreen(a.x, a.y);
          const [x2, y2] = proj.toScreen(a.x + a.length * Math.cos(a.heading), a.y + a.length * Math.sin(a.heading));
          // A dark halo under the dashes keeps the line readable on venom green and stone tan.
          return (
            <g key={a.id}>
              <line className="pm-halo" x1={x1} y1={y1} x2={x2} y2={y2} />
              <line className="pm-axis" x1={x1} y1={y1} x2={x2} y2={y2} />
            </g>
          );
        })}
        {ordered.map((p) => (
          <g key={p.m.id} className={`pm-mark pm-mark--${p.m.style}`} data-style={p.m.style}>
            <title>{p.m.title}</title>
            {shape(p)}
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
            <line className="pm-halo" x1={pad} y1={proj.height - pad} x2={pad + scaleBar.px} y2={proj.height - pad} />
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
