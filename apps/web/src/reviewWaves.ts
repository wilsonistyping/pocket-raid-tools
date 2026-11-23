import type { ReviewEggLoss, ReviewMark, ReviewTrack, ReviewWindow } from '@raid/core';

/*
 * Pure time lookups for the waves scrubber (docs/SPEC-ULATEK-REVIEW.md, Tool 2). Everything here is
 * precomputed once per window and then read per frame with binary searches, so scrubbing stays inside
 * the 100 ms interaction budget.
 */

/**
 * The server's measured estimate of a wave's travel (`ReviewWindow.waveModel`): the front's distance
 * from its emitter, along the emitter's heading, is `leadYards + speedYps * seconds since the cast`,
 * capped at `maxYards`. Derived, never logged.
 */
export type WaveModel = NonNullable<ReviewWindow['waveModel']>;

/** The front's distance in yards `t` ms into the pull for a cast at `castT`, or null before the cast. */
export function waveFront(model: WaveModel, castT: number, t: number): number | null {
  if (t < castT) return null;
  return Math.min(model.leadYards + (model.speedYps * (t - castT)) / 1000, model.maxYards);
}

/** One Noxious Shell carry: `off` absent while it is still held at the window's end. */
export interface Carry {
  on: number;
  off?: number;
  offMark?: ReviewMark;
}

/**
 * Carries per player from the window's `shellOn` / `shellOff` marks (time-sorted or not). A shellOff
 * closes the latest open carry of the same player; a shellOff with no open carry (the carry began
 * before any shellOn the window holds) opens at -Infinity.
 */
export function carriesByPlayer(marks: readonly ReviewMark[], abilityId?: number): Map<number, Carry[]> {
  const out = new Map<number, Carry[]>();
  const sorted = marks
    .filter(
      (m) =>
        (m.kind === 'shellOn' || m.kind === 'shellOff') &&
        m.actorId != null &&
        (abilityId == null || m.abilityId === abilityId),
    )
    .sort((a, b) => a.t - b.t || (a.kind === 'shellOn' ? -1 : 1));
  for (const m of sorted) {
    const list = out.get(m.actorId!) ?? [];
    out.set(m.actorId!, list);
    const open = list.find((c) => c.off == null);
    if (m.kind === 'shellOn') {
      if (!open) list.push({ on: m.t });
    } else if (open) {
      open.off = m.t;
      open.offMark = m;
    } else {
      list.push({ on: -Infinity, off: m.t, offMark: m });
    }
  }
  return out;
}

/** Carrying at `t`: a shellOn at or before `t` with no shellOff at or before `t`. */
export function isCarrying(carries: readonly Carry[] | undefined, t: number): boolean {
  return (carries ?? []).some((c) => c.on <= t && (c.off == null || c.off > t));
}

/** A player's samples flattened in time order, with the segment each came from. */
export interface SampleIndex {
  t: number[];
  x: number[];
  y: number[];
  seg: number[];
  /** Health fraction (hp / maxHp) per sample, NaN where the sample has none. */
  hp: number[];
  /** Absolute hit points per sample, NaN where the sample has none. */
  hpAbs: number[];
}

export function indexTrack(track: ReviewTrack): SampleIndex {
  const idx: SampleIndex = { t: [], x: [], y: [], seg: [], hp: [], hpAbs: [] };
  const flat = track.segments.flatMap((s, si) => s.map((p) => ({ ...p, si })));
  flat.sort((a, b) => a.t - b.t);
  for (const p of flat) {
    idx.t.push(p.t);
    idx.x.push(p.x);
    idx.y.push(p.y);
    idx.seg.push(p.si);
    idx.hp.push(p.hp != null && p.maxHp ? p.hp / p.maxHp : NaN);
    idx.hpAbs.push(p.hp ?? NaN);
  }
  return idx;
}

/** Index of the last sample at or before `t`, or -1. */
export function sampleAtOrBefore(idx: SampleIndex, t: number): number {
  let lo = 0;
  let hi = idx.t.length - 1;
  let ans = -1;
  while (lo <= hi) {
    const mid = (lo + hi) >> 1;
    if (idx.t[mid]! <= t) {
      ans = mid;
      lo = mid + 1;
    } else hi = mid - 1;
  }
  return ans;
}

/**
 * Position at `t`, interpolated only between two samples of the same segment (the server's
 * closest-approach rule): undefined in a gap, before the first sample or after the last.
 */
export function positionAt(idx: SampleIndex, t: number): { x: number; y: number } | undefined {
  const i = sampleAtOrBefore(idx, t);
  if (i < 0) return undefined;
  if (idx.t[i] === t) return { x: idx.x[i]!, y: idx.y[i]! };
  const j = i + 1;
  if (j >= idx.t.length || idx.seg[j] !== idx.seg[i]) return undefined;
  const f = (t - idx.t[i]!) / (idx.t[j]! - idx.t[i]!);
  return { x: idx.x[i]! + (idx.x[j]! - idx.x[i]!) * f, y: idx.y[i]! + (idx.y[j]! - idx.y[i]!) * f };
}

/** Distance in yards between two players every `stepMs` over [from, to]; null where either is in a gap. */
export function distanceSeries(
  a: SampleIndex,
  b: SampleIndex,
  from: number,
  to: number,
  stepMs: number,
): { t: number; d: number | null }[] {
  const out: { t: number; d: number | null }[] = [];
  for (let t = from; t <= to; t += stepMs) {
    const pa = positionAt(a, t);
    const pb = positionAt(b, t);
    out.push({ t, d: pa && pb ? Math.hypot(pa.x - pb.x, pa.y - pb.y) : null });
  }
  return out;
}

/** Emitter casts grouped into bursts: a cast within `gapMs` of the previous one joins it. */
export function burstsFromCasts(casts: readonly ReviewMark[], gapMs = 1500): ReviewMark[][] {
  const sorted = [...casts].sort((a, b) => a.t - b.t);
  const out: ReviewMark[][] = [];
  for (const c of sorted) {
    const last = out[out.length - 1];
    if (last && c.t - last[last.length - 1]!.t <= gapMs) last.push(c);
    else out.push([c]);
  }
  return out;
}

/** Index of the sample nearest `t` within `tolMs`, or -1. Binary search; never interpolates. */
export function nearestSample(idx: SampleIndex, t: number, tolMs: number): number {
  const ts = idx.t;
  if (ts.length === 0) return -1;
  let lo = 0;
  let hi = ts.length - 1;
  while (lo < hi) {
    const mid = (lo + hi) >> 1;
    if (ts[mid]! < t) lo = mid + 1;
    else hi = mid;
  }
  let best = lo;
  if (lo > 0 && Math.abs(ts[lo - 1]! - t) <= Math.abs(ts[lo]! - t)) best = lo - 1;
  return Math.abs(ts[best]! - t) <= tolMs ? best : -1;
}

/** The samples of `i`'s own segment from `ms` before it up to it: the carrier's recent path. */
export function trailTo(idx: SampleIndex, i: number, ms: number): { x: number; y: number }[] {
  const pts: { x: number; y: number }[] = [];
  const seg = idx.seg[i];
  const from = idx.t[i]! - ms;
  for (let j = i; j >= 0 && idx.seg[j] === seg && idx.t[j]! >= from; j--) pts.push({ x: idx.x[j]!, y: idx.y[j]! });
  return pts.reverse();
}

/** The index's cause for a Shell removal of `actorId` at `t` (within 150 ms), else 'unknown'. */
export function lossCause(losses: readonly ReviewEggLoss[], actorId: number, t: number): string {
  let best: ReviewEggLoss | undefined;
  for (const l of losses) {
    if (l.actorId !== actorId || Math.abs(l.t - t) > 150) continue;
    if (!best || Math.abs(l.t - t) < Math.abs(best.t - t)) best = l;
  }
  return best?.cause ?? 'unknown';
}
