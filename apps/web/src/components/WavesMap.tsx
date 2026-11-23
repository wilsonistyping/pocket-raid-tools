import { useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import type { ReviewEggLoss, ReviewMark, ReviewWaveBurst, ReviewWindow } from '@raid/core';
import { ULATEK_REVIEW } from '@raid/core';
import { Scrubber } from './Scrubber.js';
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
  type WaveModel,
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
  /** Emitter bursts on this window, in time order; a cast before the window start draws already travelled. */
  bursts: readonly ReviewWaveBurst[];
  eggLosses: readonly ReviewEggLoss[];
  players: ReadonlyMap<number, PlayerInfo>;
  abilityIcons: ReadonlyMap<number, string>;
  bossIcon?: string;
  art?: ReviewMapArt;
  bounds: MapBounds;
  label: string;
  /** The wave model when the window itself carries none (the bump window borrows the waves one). */
  waveModel?: WaveModel;
  /** Open (and reopen on a new window) at this time; without it a new window keeps the shown time. */
  startAt?: number;
  /** Players drawn larger, with a heavier ring (a bump's victims). */
  emphasis?: ReadonlySet<number>;
  /** One jump button per burst over the map. */
  burstButtons?: boolean;
  /** Drawn under the scrubber with the shown time (the bump distance strip). */
  below?: (t: number, setT: (t: number) => void) => ReactNode;
}

export function WavesMap({
  window: win,
  bursts,
  eggLosses,
  players,
  abilityIcons,
  bossIcon,
  art,
  bounds,
  label,
  waveModel,
  startAt,
  emphasis,
  burstButtons = true,
  below,
}: Props) {
  const model = win.waveModel ?? waveModel;
  const openAt = startAt ?? bursts.find((b) => b.t >= win.startMs)?.t ?? win.startMs;
  const [t, setT] = useState(openAt);
  const [stopSeq, setStopSeq] = useState(0);

  // A new window: the bump view reopens at its own start time; the waves view keeps the shown time
  // when it falls inside, so the same moment can be compared pull to pull.
  const lastWin = useRef(win);
  useEffect(() => {
    if (lastWin.current === win) return;
    lastWin.current = win;
    setStopSeq((n) => n + 1);
    setT((cur) => (startAt == null && cur >= win.startMs && cur <= win.endMs ? cur : openAt));
  }, [win, openAt, startAt]);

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
    const carries = carriesByPlayer(win.marks, ULATEK_REVIEW.anchors.shell);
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
        title: `Soak ${i + 1} · ${mmssTenths(m.t)} · ${m.derived ? 'impact, estimated' : 'Coil impact'}`,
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
        emphasis: emphasis?.has(p.tr.actorId),
        title: `${p.tr.name} · ${mmssTenths(p.idx.t[i]!)} · carrying`,
      });
      const trail = trailTo(p.idx, i, TRAIL_MS);
      if (trail.length > 1) tracks.push({ id: `trail:${p.tr.actorId}`, color: p.color, segments: [trail] });
    }
    return { markers, tracks, waves };
  }, [t, pre, bursts, win, model, players, abilityIcons, bossIcon, emphasis]);

  const activeBurst = [...bursts].reverse().find((b) => b.t <= t)?.index;

  return (
    <div className="waves">
      {burstButtons && (
        <div className="seg review-steps" role="group" aria-label="Burst">
          {bursts.map((b) => (
            <button
              key={b.index}
              type="button"
              className={activeBurst === b.index ? 'is-active' : ''}
              aria-pressed={activeBurst === b.index}
              onClick={() => {
                setStopSeq((n) => n + 1);
                setT(b.t);
              }}
            >
              Burst {b.index}
              <span className="review-step-t">{mmssTenths(b.t)}</span>
            </button>
          ))}
        </div>
      )}
      <PositionMap
        bounds={bounds}
        markers={frame.markers}
        tracks={frame.tracks}
        waves={frame.waves}
        art={art}
        label={`${label}, ${mmssTenths(t)}`}
      />
      <Scrubber startMs={win.startMs} endMs={win.endMs} t={t} onChange={setT} stopSeq={stopSeq} />
      {below?.(t, (next) => {
        setStopSeq((n) => n + 1);
        setT(next);
      })}
      <Legend estimated={model != null} soakEstimated={pre.soaks.some((m) => m.derived)} />
    </div>
  );
}

/** Key for what the map's marks mean; carriers and labels read for themselves. */
function Legend({ estimated, soakEstimated }: { estimated: boolean; soakEstimated: boolean }) {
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
      {soakEstimated && (
        <span>
          <svg width="12" height="12" viewBox="0 0 12 12" aria-hidden className="pm-mark pm-mark--soak">
            <rect className="pm-icon-frame" x="1" y="1" width="10" height="10" />
          </svg>
          Soak, estimated
        </span>
      )}
      <span>{sq('soaked')}Soaked</span>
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
