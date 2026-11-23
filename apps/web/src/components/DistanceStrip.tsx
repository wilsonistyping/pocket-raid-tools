import { useLayoutEffect, useRef, useState, type RefObject } from 'react';
import { mmssTenths } from '../format.js';

/** Width of an element in px, kept current with a ResizeObserver (a default until measured). */
export function useMeasuredWidth(fallback = 320): [RefObject<HTMLDivElement>, number] {
  const ref = useRef<HTMLDivElement>(null);
  const [width, setWidth] = useState(fallback);
  useLayoutEffect(() => {
    const el = ref.current;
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
  return [ref, width];
}

/** Time under a pointer on a strip `width` px wide covering [start, end]. */
export function timeAtX(clientX: number, rect: { left: number; width: number }, start: number, end: number): number {
  const f = rect.width > 0 ? (clientX - rect.left) / rect.width : 0;
  return start + Math.max(0, Math.min(1, f)) * (end - start);
}

const HEIGHT = 72;
const PAD = { top: 18, bottom: 6, left: 4, right: 4 };
/** Gridline steps for the yard axis. */
const NICE_YD = [2, 5, 10, 20, 30, 50, 100];

interface Props {
  series: readonly { t: number; d: number | null }[];
  start: number;
  end: number;
  /** The first Splash row of the bump. */
  splashT: number;
  /** The server's closest approach (interpolated, so estimated). */
  closest?: { t: number; yards: number };
  t: number;
  onSeek: (t: number) => void;
  /** Shown when the partner is itself a guess. */
  partnerEstimated?: boolean;
}

/**
 * Distance between a bump's two victims over the window: a small line chart with the Splash time,
 * the closest approach and the scrub time. No threshold line: no bump radius is known. Tap to scrub.
 */
export function DistanceStrip({ series, start, end, splashT, closest, t, onSeek, partnerEstimated }: Props) {
  const [ref, width] = useMeasuredWidth();
  const max = Math.max(1, ...series.flatMap((p) => (p.d == null ? [] : [p.d])));
  const yMax = NICE_YD.find((v) => v >= max) ?? Math.ceil(max);
  const innerW = Math.max(width - PAD.left - PAD.right, 1);
  const innerH = HEIGHT - PAD.top - PAD.bottom;
  const x = (ms: number) => PAD.left + ((ms - start) / Math.max(end - start, 1)) * innerW;
  const y = (yd: number) => PAD.top + (1 - Math.min(yd, yMax) / yMax) * innerH;

  // One path per run of known distances: a gap in either track leaves the line broken.
  const runs: string[] = [];
  let cur = '';
  for (const p of series) {
    if (p.d == null) {
      if (cur) runs.push(cur);
      cur = '';
      continue;
    }
    cur += `${cur ? 'L' : 'M'}${x(p.t).toFixed(1)} ${y(p.d).toFixed(1)}`;
  }
  if (cur) runs.push(cur);

  const label = closest ? `Closest ${closest.yards.toFixed(1)} yd, estimated` : '';
  const cx = closest ? x(closest.t) : 0;
  const right = cx < width / 2;

  return (
    <div className="dist" ref={ref}>
      <svg
        className="dist-svg"
        width={width}
        height={HEIGHT}
        viewBox={`0 0 ${width} ${HEIGHT}`}
        role="img"
        aria-label={`Distance between the victims${closest ? `, ${label}` : ''}`}
        onClick={(e) => onSeek(timeAtX(e.clientX, e.currentTarget.getBoundingClientRect(), start, end))}
      >
        <line className="dist-base" x1={PAD.left} x2={width - PAD.right} y1={y(0)} y2={y(0)} />
        <text className="dist-tick" x={PAD.left} y={PAD.top - 5}>
          {yMax} yd
        </text>
        {partnerEstimated && (
          <text className="dist-tick" x={PAD.left + 44} y={PAD.top - 5}>
            partner estimated
          </text>
        )}
        <line className="dist-splash" x1={x(splashT)} x2={x(splashT)} y1={PAD.top} y2={y(0)}>
          <title>{`Splash · ${mmssTenths(splashT)}`}</title>
        </line>
        <text className="dist-tick" x={x(splashT) + 3} y={PAD.top - 5}>
          Splash
        </text>
        {runs.map((d, i) => (
          <path key={i} className="dist-line" d={d} />
        ))}
        {closest && (
          <g className="dist-closest">
            <rect x={cx - 3} y={y(closest.yards) - 3} width={6} height={6} />
            <line className="dist-closest-stem" x1={cx} x2={cx} y1={PAD.top - 2} y2={y(closest.yards)} />
            <text x={right ? cx + 4 : cx - 4} y={PAD.top - 5} textAnchor={right ? 'start' : 'end'}>
              {label}
            </text>
          </g>
        )}
        <line className="dist-cursor" x1={x(t)} x2={x(t)} y1={PAD.top - 2} y2={y(0)} />
      </svg>
    </div>
  );
}
