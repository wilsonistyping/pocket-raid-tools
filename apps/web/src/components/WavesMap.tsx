import { useEffect, useMemo, useRef, useState } from 'react';
import type { ReviewEggLoss, ReviewMark, ReviewWaveBurst, ReviewWindow } from '@raid/core';
import { PositionMap, crossPath, trianglePath, type MapBounds, type MapMarker, type MapTrack, type MapWave } from './PositionMap.js';
import type { ReviewMapArt } from '../reviewMaps.js';
import { classColor, iconUrl, playerIconSlug } from '../wow.js';
import { mmssTenths } from '../format.js';
import {
  carriesByPlayer,
  indexTrack,
  isCarrying,
  lossCause,
  nearestSample,
  trailTo,
  waveFront,
} from '../reviewWaves.js';
import type { PlayerInfo } from './ReviewView.js';

/*
 * The waves tool's map on a scrubber (docs/SPEC-ULATEK-REVIEW.md, Tool 2). Time moves through the
 * server's window; the burst buttons jump to a burst's cast. At time t: egg carriers only, at their
 * own nearest sample, each with its last 3 s of path; each wave of the current burst as an estimated
 * trail (waveModel) with a faint facing guide ahead; egg losses since that burst where they happened.
 *
 * Time is this component's own state, so scrubbing re-renders the map and nothing else on the page.
 */

/** A carrier is drawn only from a sample this close to the shown time. Never interpolated. */
const SAMPLE_TOL_MS = 500;
/** Each carrier's recent path. */
const TRAIL_MS = 3000;
/** The facing guide's length without a model, yards: past the ring centre, clipped to the map. */
const GUIDE_YD = 60;
/** Slider step, ms. Arrow keys move by this. */
const STEP_MS = 100;

/** Loss cause to its map mark. */
const LOSS_STYLE: Record<string, MapMarker['style']> = {
  wave: 'hit',
  bump: 'bump',
  soak: 'soaked',
  death: 'death',
};
const LOSS_WORD: Record<string, string> = {
  wave: 'egg lost to a wave',
  bump: 'egg lost to a bump',
  soak: 'egg soaked',
  death: 'died carrying',
  handIn: 'egg handed in',
  unknown: 'egg lost, cause unknown',
};

const positioned = (m: ReviewMark): m is ReviewMark & { x: number; y: number } => m.x != null && m.y != null;

/** The latest positioned mark of a kind at or before `t`, else the earliest after it. */
function markAt(marks: readonly ReviewMark[], kind: ReviewMark['kind'], t: number): ReviewMark | undefined {
  let before: ReviewMark | undefined;
  let after: ReviewMark | undefined;
  for (const m of marks) {
    if (m.kind !== kind || !positioned(m)) continue;
    if (m.t <= t) {
      if (!before || m.t >= before.t) before = m;
    } else if (!after || m.t < after.t) after = m;
  }
  return before ?? after;
}

interface Props {
  window: ReviewWindow;
  bursts: readonly ReviewWaveBurst[];
  eggLosses: readonly ReviewEggLoss[];
  players: ReadonlyMap<number, PlayerInfo>;
  abilityIcons: ReadonlyMap<number, string>;
  bossIcon?: string;
  art?: ReviewMapArt;
  bounds: MapBounds;
  label: string;
}

export function WavesMap({ window: win, bursts, eggLosses, players, abilityIcons, bossIcon, art, bounds, label }: Props) {
  const model = win.waveModel;
  const firstT = bursts[0]?.t ?? win.startMs;
  const [t, setT] = useState(firstT);
  const [playing, setPlaying] = useState(false);

  // A new window (another pull) keeps the shown time when it falls inside, so the same moment can be
  // compared pull to pull; otherwise it opens on the first burst.
  const lastWin = useRef(win);
  useEffect(() => {
    if (lastWin.current === win) return;
    lastWin.current = win;
    setT((cur) => (cur >= win.startMs && cur <= win.endMs ? cur : firstT));
  }, [win, firstT]);

  // Real-time playback. The ref mirrors t so a frame can tell when it reached the end.
  const tRef = useRef(t);
  tRef.current = t;
  useEffect(() => {
    if (!playing) return;
    let raf = 0;
    let prev = performance.now();
    const tick = (now: number) => {
      const next = Math.min(tRef.current + (now - prev), win.endMs);
      prev = now;
      setT(next);
      if (next >= win.endMs) setPlaying(false);
      else raf = requestAnimationFrame(tick);
    };
    raf = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(raf);
  }, [playing, win.endMs]);

  // ---- Per window, once: sample indexes, carries, losses, wave casts ---------------------------
  const pre = useMemo(() => {
    const tracks = win.tracks
      .filter((tr) => tr.kind === 'player' && tr.segments.length > 0)
      .map((tr) => {
        const who = players.get(tr.actorId);
        const cls = tr.class ?? who?.class;
        const slug = playerIconSlug(cls, who?.spec);
        return { tr, idx: indexTrack(tr), color: classColor(cls), icon: slug ? iconUrl(slug) : undefined };
      });
    const carries = carriesByPlayer(win.marks);
    const byActor = new Map(tracks.map((p) => [p.tr.actorId, p]));
    const losses = [...carries.entries()].flatMap(([actorId, list]) =>
      list.flatMap((c) => {
        if (c.off == null) return [];
        const p = byActor.get(actorId);
        const i = p ? nearestSample(p.idx, c.off, SAMPLE_TOL_MS) : -1;
        const x = i >= 0 ? p!.idx.x[i]! : c.offMark?.x;
        const y = i >= 0 ? p!.idx.y[i]! : c.offMark?.y;
        if (x == null || y == null) return [];
        return [{ actorId, t: c.off, x, y, cause: c.offMark?.cause ?? lossCause(eggLosses, actorId, c.off) }];
      }),
    );
    const casts = bursts.flatMap((b, bi) =>
      b.casts.filter(positioned).map((c, ci) => ({
        id: `w:${b.index}:${ci}`,
        burst: b.index,
        c,
        until: bursts[bi + 1]?.t ?? win.endMs,
      })),
    );
    const soaks = win.marks.filter((m) => m.kind === 'soak' && positioned(m));
    return { tracks, carries, losses, casts, soaks };
  }, [win, bursts, eggLosses, players]);

  // ---- Per time: what is drawn at t ------------------------------------------------------------
  const frame = useMemo(() => {
    const burstStart = [...bursts].reverse().find((b) => b.t <= t)?.t ?? win.startMs;
    const markers: MapMarker[] = [];
    const tracks: MapTrack[] = [];

    const boss = markAt(win.marks, 'bossCast', t);
    if (boss && positioned(boss))
      markers.push({ id: 'boss', x: boss.x, y: boss.y, style: 'boss', icon: bossIcon, label: 'Boss', title: `Boss · ${mmssTenths(boss.t)} · cast position` });
    const tail = markAt(win.marks, 'tailCast', t);
    if (tail && positioned(tail))
      markers.push({ id: 'tail', x: tail.x, y: tail.y, style: 'tail', label: 'Tail', title: `Tail · ${mmssTenths(tail.t)} · cast position` });
    pre.soaks.forEach((m, i) =>
      markers.push({
        id: `soak:${i}`,
        x: m.x!,
        y: m.y!,
        style: 'soak',
        icon: abilityIcons.has(m.abilityId) ? iconUrl(abilityIcons.get(m.abilityId)!) : undefined,
        label: `Soak ${i + 1}`,
        title: `Soak ${i + 1} · ${mmssTenths(m.t)} · Coil impact`,
      }),
    );

    const waves: MapWave[] = [];
    for (const w of pre.casts) {
      if (w.c.t > t || t >= w.until) continue;
      markers.push({ id: w.id, x: w.c.x, y: w.c.y, style: 'emitter', heading: w.c.heading, title: `Emitter · ${mmssTenths(w.c.t)} · burst ${w.burst}` });
      if (w.c.heading == null) continue;
      const front = model ? waveFront(model, w.c.t, t) : null;
      waves.push({
        id: w.id,
        x: w.c.x,
        y: w.c.y,
        heading: w.c.heading,
        front,
        guide: model?.maxYards ?? GUIDE_YD,
        spent: model != null && front != null && front >= model.maxYards,
      });
    }

    // Losses since the current burst, where the Shell came off.
    const lossNow = pre.losses.filter((l) => l.t >= burstStart && l.t <= t);
    for (const l of lossNow) {
      const who = players.get(l.actorId);
      markers.push({
        id: `loss:${l.actorId}:${l.t}`,
        x: l.x,
        y: l.y,
        style: LOSS_STYLE[l.cause] ?? 'soaked',
        color: classColor(who?.class),
        title: `${who?.name ?? 'Unknown'} · ${mmssTenths(l.t)} · ${LOSS_WORD[l.cause] ?? LOSS_WORD.unknown}`,
      });
    }

    // Carriers only, at their own nearest sample, with their last 3 s of path.
    for (const p of pre.tracks) {
      if (!isCarrying(pre.carries.get(p.tr.actorId), t)) continue;
      const i = nearestSample(p.idx, t, SAMPLE_TOL_MS);
      if (i < 0) continue;
      markers.push({
        id: `p:${p.tr.actorId}`,
        x: p.idx.x[i]!,
        y: p.idx.y[i]!,
        style: 'player',
        color: p.color,
        icon: p.icon,
        title: `${p.tr.name} · ${mmssTenths(p.idx.t[i]!)} · carrying`,
      });
      const trail = trailTo(p.idx, i, TRAIL_MS);
      if (trail.length > 1) tracks.push({ id: `trail:${p.tr.actorId}`, color: p.color, segments: [trail] });
    }
    return { markers, tracks, waves };
  }, [t, pre, bursts, win, model, players, abilityIcons, bossIcon]);

  const activeBurst = [...bursts].reverse().find((b) => b.t <= t)?.index;

  return (
    <div className="waves">
      <div className="seg review-steps" role="group" aria-label="Burst">
        {bursts.map((b) => (
          <button
            key={b.index}
            type="button"
            className={activeBurst === b.index ? 'is-active' : ''}
            aria-pressed={activeBurst === b.index}
            onClick={() => {
              setPlaying(false);
              setT(b.t);
            }}
          >
            Burst {b.index}
            <span className="review-step-t">{mmssTenths(b.t)}</span>
          </button>
        ))}
      </div>
      <PositionMap
        bounds={bounds}
        markers={frame.markers}
        tracks={frame.tracks}
        waves={frame.waves}
        art={art}
        label={`${label}, ${mmssTenths(t)}`}
      />
      <div className="scrub">
        <button
          type="button"
          className="scrub-play"
          aria-label={playing ? 'Pause' : 'Play'}
          onClick={() => {
            if (!playing && t >= win.endMs) setT(win.startMs);
            setPlaying((v) => !v);
          }}
        >
          <svg width="12" height="12" viewBox="0 0 12 12" aria-hidden>
            {playing ? <path d="M2 1h3v10H2ZM7 1h3v10H7Z" /> : <path d="M2 1l9 5-9 5Z" />}
          </svg>
        </button>
        <input
          className="scrub-range"
          type="range"
          aria-label="Time"
          min={win.startMs}
          max={win.endMs}
          step={STEP_MS}
          value={t}
          onChange={(e) => {
            setPlaying(false);
            setT(Number(e.currentTarget.value));
          }}
        />
        <span className="scrub-t">{mmssTenths(t)}</span>
      </div>
      <Legend estimated={model != null} />
    </div>
  );
}

/** Key for what the map's marks mean; carriers and labels read for themselves. */
function Legend({ estimated }: { estimated: boolean }) {
  const sq = (style: string, extra?: React.ReactNode) => (
    <svg width="12" height="12" viewBox="0 0 12 12" aria-hidden className={`pm-mark pm-mark--${style} legend-mark`}>
      <rect x="1" y="1" width="10" height="10" />
      {extra}
    </svg>
  );
  return (
    <div className="review-legend">
      <span>
        <svg width="12" height="12" viewBox="0 0 12 12" aria-hidden className="pm-mark pm-mark--emitter">
          <path d={trianglePath(6, 6, 5.5, 0)} />
        </svg>
        Emitter
      </span>
      {estimated && (
        <span>
          <svg width="20" height="12" viewBox="0 0 20 12" aria-hidden>
            <line className="pm-wave-trail" x1="1" y1="6" x2="15" y2="6" />
            <line className="pm-wave-head" x1="15" y1="6" x2="19" y2="6" />
          </svg>
          Wave, estimated
        </span>
      )}
      <span>
        <svg width="18" height="12" viewBox="0 0 18 12" aria-hidden>
          <line className="pm-wave-guide" x1="1" y1="6" x2="17" y2="6" />
        </svg>
        Facing
      </span>
      <span>{sq('hit')}Wave loss</span>
      <span>{sq('bump', <rect className="pm-bump-core legend-core" x="4" y="4" width="4" height="4" />)}Bump</span>
      <span>{sq('soaked')}Soak</span>
      <span>
        <svg width="12" height="12" viewBox="0 0 12 12" aria-hidden className="pm-mark pm-mark--death">
          <rect x="1" y="1" width="10" height="10" />
          <path className="pm-death-x" d={crossPath(6, 6, 3)} />
        </svg>
        Death
      </span>
    </div>
  );
}
