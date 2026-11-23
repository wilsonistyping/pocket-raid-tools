import { useEffect, useMemo, useState } from 'react';
import type { ReviewMark, ReviewWindow } from '@raid/core';
import { MYTHIC_DIFFICULTY, reviewToolsFor } from '@raid/core';
import { PositionMap, padBounds, type MapMarker, type MapTrack, type MapWave } from './PositionMap.js';
import { Scrubber } from './Scrubber.js';
import { SpellIcon } from './SpellIcon.js';
import { timeAtX, useMeasuredWidth } from './DistanceStrip.js';
import { PullHead, type PlayerInfo, type ToolContext } from './ReviewView.js';
import { useReviewWindow } from '../reviewStore.js';
import {
  burstsFromCasts,
  carriesByPlayer,
  indexTrack,
  isCarrying,
  nearestSample,
  sampleAtOrBefore,
  trailTo,
  waveFront,
  type Carry,
  type SampleIndex,
} from '../reviewWaves.js';
import { classColor, iconUrl, playerIconSlug } from '../wow.js';
import { fmtAmount, mmssTenths } from '../format.js';
import { ICON } from '../tokens.js';

/*
 * Stage Two, slice 3: movement and health (docs/SPEC-ULATEK-REVIEW.md, Tool 3). The whole stage on a
 * scrubber (1x or 4x) with jumps to every carry start and death; the players picked below, each with
 * 10 s of path and a badge while carrying; eggs as small markers showing what the log shows of them
 * (shield, then health, then picked up); one health strip per picked player with carries shaded.
 */

const SAMPLE_TOL_MS = 500;
const TRAIL_MS = 10_000;
/** Same-kind events closer than this share one jump button. */
const JUMP_CLUSTER_MS = 3000;
/** Health at the cursor reads only from a sample this close. */
const HP_TOL_MS = 1500;
const MAP_MARGIN_YD = 4;
/** A spent wave stays this long after it reaches its cap. */
const WAVE_LINGER_MS = 2000;

const positioned = (m: ReviewMark): m is ReviewMark & { x: number; y: number } => m.x != null && m.y != null;
const pct = (f: number) => `${Math.round(f * 100)}%`;
/** Like pct, but a sliver under 1% reads with a decimal instead of rounding to 0%. */
const pctFine = (f: number) => (f > 0 && f < 0.01 ? `${(f * 100).toFixed(1)}%` : pct(f));

export interface JumpEvent {
  kind: 'egg' | 'doom' | 'death';
  t: number;
  count: number;
  actors: number[];
}

const JUMP_LABEL: Record<JumpEvent['kind'], string> = { egg: 'Egg', doom: 'Doomscale', death: 'Death' };

/** Carry starts (inside the stage) and deaths, same-kind events within JUMP_CLUSTER_MS merged. */
export function jumpEvents(win: ReviewWindow, shell: number, doom: number): JumpEvent[] {
  const raw = win.marks.flatMap((m): { kind: JumpEvent['kind']; t: number; actorId: number }[] => {
    if (m.actorId == null || m.t < win.startMs || m.t > win.endMs) return [];
    if (m.kind === 'shellOn' && m.abilityId === shell) return [{ kind: 'egg', t: m.t, actorId: m.actorId }];
    if (m.kind === 'shellOn' && m.abilityId === doom) return [{ kind: 'doom', t: m.t, actorId: m.actorId }];
    if (m.kind === 'death') return [{ kind: 'death', t: m.t, actorId: m.actorId }];
    return [];
  });
  raw.sort((a, b) => a.t - b.t);
  const out: JumpEvent[] = [];
  for (const e of raw) {
    const last = [...out].reverse().find((o) => o.kind === e.kind);
    if (last && e.t - last.t <= JUMP_CLUSTER_MS && last === out[out.length - 1]) {
      last.count++;
      last.actors.push(e.actorId);
    } else out.push({ kind: e.kind, t: e.t, count: 1, actors: [e.actorId] });
  }
  return out;
}

/**
 * Everyone who carries anything (small egg or Doomscale) at some point in the stage; when nobody
 * does (a pull that ended early in it), every player, so the map is never empty by default.
 */
export function defaultPicks(win: ReviewWindow, shell: number, doom: number): Set<number> {
  const ids = new Set<number>();
  for (const id of [...carriesByPlayer(win.marks, shell).keys(), ...carriesByPlayer(win.marks, doom).keys()]) ids.add(id);
  if (ids.size === 0) for (const tr of win.tracks) if (tr.kind === 'player' && tr.segments.length) ids.add(tr.actorId);
  return ids;
}

/** Health-strip paths per segment: x across [start, end], y over a shared 0 to 100% scale. */
export function healthPaths(idx: SampleIndex, start: number, end: number, width: number, height: number): string[] {
  const x = (t: number) => ((t - start) / Math.max(end - start, 1)) * width;
  const y = (f: number) => height - Math.max(0, Math.min(1, f)) * height;
  const paths: string[] = [];
  let cur = '';
  let curSeg = -1;
  for (let i = 0; i < idx.t.length; i++) {
    const f = idx.hp[i]!;
    if (Number.isNaN(f) || idx.seg[i] !== curSeg) {
      if (cur) paths.push(`${cur}V${height}Z`);
      cur = '';
      curSeg = idx.seg[i]!;
      if (Number.isNaN(f)) continue;
    }
    cur += cur ? `L${x(idx.t[i]!).toFixed(1)} ${y(f).toFixed(1)}` : `M${x(idx.t[i]!).toFixed(1)} ${height}V${y(f).toFixed(1)}`;
  }
  if (cur) paths.push(`${cur}V${height}Z`);
  return paths;
}

interface PlayerPre {
  id: number;
  name: string;
  color: string;
  icon?: string;
  idx: SampleIndex;
  nox: Carry[];
  doom: Carry[];
  deaths: number[];
}

interface EggPre {
  key: string;
  x: number;
  y: number;
  idx: SampleIndex;
  shield: { t: number; value: number; max?: number }[];
  pickedAt?: number;
  firstT: number;
}

export function StageTwoView({ ctx }: { ctx: ToolContext }) {
  const { pull, info, players } = ctx;
  const def = reviewToolsFor(ctx.index.encounterID, MYTHIC_DIFFICULTY);
  const phaseId = def?.anchors.stageTwoPhaseId ?? 2;
  const reached = pull.phases.some((p) => p.id === phaseId);
  const { win, loading, error } = useReviewWindow(
    ctx.store,
    ctx.fetchWindow,
    reached ? { pullId: pull.pullId, tool: 'stageTwo' } : null,
    ctx.refreshSeq,
  );
  const w = win && win.pullId === pull.pullId ? win : null;
  const notReached = !reached || (error != null && /never reached Stage Two/i.test(error));

  return (
    <>
      <div className="bypull-head review-head">
        <PullHead pull={pull} info={info} />
        {w && !w.complete && <span className="bypull-meta">Ended in stage two</span>}
      </div>
      {notReached ? (
        <div className="review-none">Did not reach stage two</div>
      ) : error ? (
        <div className="banner error">{error}</div>
      ) : w && def ? (
        <StageTwoMap key={w.pullId} win={w} ctx={ctx} shell={def.anchors.shell} doom={def.anchors.doomscaleShell} players={players} />
      ) : (
        <div className="banner">{loading ? 'Loading…' : 'No data.'}</div>
      )}
    </>
  );
}

function StageTwoMap({
  win,
  ctx,
  shell,
  doom,
  players,
}: {
  win: ReviewWindow;
  ctx: ToolContext;
  shell: number;
  doom: number;
  players: ReadonlyMap<number, PlayerInfo>;
}) {
  const [t, setT] = useState(win.startMs);
  const [stopSeq, setStopSeq] = useState(0);
  const [picked, setPicked] = useState<Set<number>>(() => defaultPicks(win, shell, doom));
  useEffect(() => setPicked(defaultPicks(win, shell, doom)), [win, shell, doom]);
  const model = win.waveModel;
  const seek = (next: number) => {
    setStopSeq((n) => n + 1);
    setT(next);
  };

  // ---- Once per window: lookups -----------------------------------------------------------------
  const pre = useMemo(() => {
    const nox = carriesByPlayer(win.marks, shell);
    const dm = carriesByPlayer(win.marks, doom);
    const deathsBy = new Map<number, number[]>();
    for (const m of win.marks) if (m.kind === 'death' && m.actorId != null) deathsBy.set(m.actorId, [...(deathsBy.get(m.actorId) ?? []), m.t]);
    const people: PlayerPre[] = win.tracks
      .filter((tr) => tr.kind === 'player')
      .map((tr) => {
        const who = players.get(tr.actorId);
        const cls = tr.class ?? who?.class;
        const slug = playerIconSlug(cls, who?.spec);
        return {
          id: tr.actorId,
          name: tr.name,
          color: classColor(cls),
          icon: slug ? iconUrl(slug) : undefined,
          idx: indexTrack(tr),
          nox: nox.get(tr.actorId) ?? [],
          doom: dm.get(tr.actorId) ?? [],
          deaths: deathsBy.get(tr.actorId) ?? [],
        };
      })
      .sort((a, b) => a.name.localeCompare(b.name));

    // Eggs: static points from their own samples; shield from the running absorbed total; picked up
    // when a pickup is linked to that egg (a proximity link, so derived).
    const keyOf = (gameID: number | undefined, instance: number | undefined) => `${gameID ?? 0}:${instance ?? 0}`;
    const shields = new Map<string, EggPre['shield']>();
    for (const m of win.marks)
      if (m.kind === 'eggShield' && m.value != null) {
        const k = keyOf(m.gameID, m.instance);
        shields.set(k, [...(shields.get(k) ?? []), { t: m.t, value: m.value, max: m.max }]);
      }
    const picks = new Map<string, number>();
    for (const m of win.marks)
      if (m.kind === 'shellOn' && m.eggInstance != null) {
        const k = keyOf(m.eggGameID, m.eggInstance);
        if (!picks.has(k)) picks.set(k, m.t);
      }
    const eggs: EggPre[] = win.tracks
      .filter((tr) => tr.kind === 'npc' && tr.segments.some((s) => s.length))
      .map((tr) => {
        const k = keyOf(tr.gameID, tr.instance);
        const idx = indexTrack(tr);
        const sh = (shields.get(k) ?? []).sort((a, b) => a.t - b.t);
        return {
          key: k,
          x: idx.x[0]!,
          y: idx.y[0]!,
          idx,
          shield: sh,
          pickedAt: picks.get(k),
          firstT: Math.min(idx.t[0]!, sh[0]?.t ?? Infinity),
        };
      });

    const casts = burstsFromCasts(win.marks.filter((m) => m.kind === 'emitterCast' && positioned(m))).flatMap((b, bi, all) =>
      b.map((c, ci) => ({ id: `w:${bi}:${ci}`, c, next: all[bi + 1]?.[0]?.t ?? win.endMs })),
    );
    return { people, eggs, casts, jumps: jumpEvents(win, shell, doom) };
  }, [win, shell, doom, players]);

  // ---- Per time: the map --------------------------------------------------------------------------
  const frame = useMemo(() => {
    const markers: MapMarker[] = [];
    const tracks: MapTrack[] = [];
    const waves: MapWave[] = [];

    for (const e of pre.eggs) {
      if (t < e.firstT) continue;
      let state: 'shield' | 'health' | 'taken' | 'broken';
      let level = 0;
      let detail: string;
      const sh = e.shield.filter((s) => s.t <= t).pop();
      const max = sh?.max ?? e.shield.find((s) => s.max != null)?.max;
      if (e.pickedAt != null && e.pickedAt <= t) {
        state = 'taken';
        detail = 'picked up (linked by distance, estimated)';
      } else if (max != null && (!sh || sh.value < max)) {
        state = 'shield';
        level = 1 - (sh?.value ?? 0) / max;
        detail = `shield ${pct(level)} (${fmtAmount(max - (sh?.value ?? 0))} of ${fmtAmount(max)})`;
      } else {
        const i = sampleAtOrBefore(e.idx, t);
        if (i >= 0 && e.idx.hpAbs[i]! <= 1) {
          // At 1 HP an egg has been picked up or cracked; with no linked pickup the log cannot
          // say which, so it reads broken, with no percent.
          state = 'broken';
          detail = 'broken';
        } else {
          state = 'health';
          level = i >= 0 && !Number.isNaN(e.idx.hp[i]!) ? e.idx.hp[i]! : 1;
          detail = `health ${pctFine(level)}`;
        }
      }
      markers.push({ id: `egg:${e.key}`, x: e.x, y: e.y, style: 'egg', egg: { state, level }, title: `Egg · ${mmssTenths(t)} · ${detail}` });
    }

    for (const w of pre.casts) {
      if (w.c.t > t || w.c.heading == null) continue;
      const front = model ? waveFront(model, w.c.t, t) : null;
      const capT = model ? w.c.t + ((model.maxYards - model.leadYards) / model.speedYps) * 1000 : w.c.t;
      if (t >= Math.min(w.next, capT + WAVE_LINGER_MS)) continue;
      markers.push({ id: w.id, x: w.c.x!, y: w.c.y!, style: 'emitter', heading: w.c.heading, title: `Emitter · ${mmssTenths(w.c.t)}` });
      waves.push({
        id: w.id,
        x: w.c.x!,
        y: w.c.y!,
        heading: w.c.heading,
        front,
        guide: model?.maxYards ?? 60,
        spent: model != null && front != null && front >= model.maxYards,
      });
    }

    for (const p of pre.people) {
      if (!picked.has(p.id)) continue;
      for (const dt of p.deaths) {
        if (dt > t) continue;
        const i = nearestSample(p.idx, dt, 2000);
        if (i >= 0)
          markers.push({ id: `death:${p.id}:${dt}`, x: p.idx.x[i]!, y: p.idx.y[i]!, style: 'death', title: `${p.name} · ${mmssTenths(dt)} · death` });
      }
      const i = nearestSample(p.idx, t, SAMPLE_TOL_MS);
      if (i < 0) continue;
      const doomNow = isCarrying(p.doom, t);
      const noxNow = isCarrying(p.nox, t);
      markers.push({
        id: `p:${p.id}`,
        x: p.idx.x[i]!,
        y: p.idx.y[i]!,
        style: 'player',
        color: p.color,
        icon: p.icon,
        badge: doomNow ? 'doom' : noxNow ? 'egg' : undefined,
        title: `${p.name} · ${mmssTenths(p.idx.t[i]!)}${doomNow ? ' · carrying the Doomscale egg' : noxNow ? ' · carrying an egg' : ''}`,
      });
      const trail = trailTo(p.idx, i, TRAIL_MS);
      if (trail.length > 1) tracks.push({ id: `trail:${p.id}`, color: p.color, segments: [trail] });
    }
    return { markers, tracks, waves };
  }, [t, pre, picked, model]);

  // The payload's bounds cover where people and eggs were; a pull that died early in the stage
  // covers a few yards, so the centre platform and its ring are always in frame too.
  const bounds = useMemo(() => {
    const b = padBounds(win.bounds, MAP_MARGIN_YD);
    const f = ctx.frame;
    return {
      minX: Math.min(b.minX, f.minX),
      maxX: Math.max(b.maxX, f.maxX),
      minY: Math.min(b.minY, f.minY),
      maxY: Math.max(b.maxY, f.maxY),
    };
  }, [win.bounds, ctx.frame]);

  return (
    <div className="review-body s2">
      <div className="review-main">
        {pre.jumps.length > 0 && (
          <div className="s2-jumps" role="group" aria-label="Jump to">
            {pre.jumps.map((j) => (
              <button
                key={`${j.kind}:${j.t}`}
                type="button"
                className={`s2-jump s2-jump--${j.kind}`}
                title={j.actors.map((id) => players.get(id)?.name ?? '').join(', ')}
                onClick={() => seek(j.t)}
              >
                <span>
                  {JUMP_LABEL[j.kind]}
                  {j.count > 1 ? ` ×${j.count}` : ''}
                </span>
                <span className="review-step-t">{mmssTenths(j.t)}</span>
              </button>
            ))}
          </div>
        )}
        <PositionMap
          bounds={bounds}
          markers={frame.markers}
          tracks={frame.tracks}
          waves={frame.waves}
          art={ctx.artFor(win.mapID)}
          label={`Stage two, ${mmssTenths(t)}`}
        />
        <Scrubber startMs={win.startMs} endMs={win.endMs} t={t} onChange={setT} speeds={[1, 4]} stopSeq={stopSeq} />
        <S2Legend estimated={model != null} />
      </div>
      <div className="s2-side">
        <div className="s2-picker" role="group" aria-label="Players">
          {pre.people.map((p) => {
            const on = picked.has(p.id);
            const who = players.get(p.id);
            return (
              <button
                key={p.id}
                type="button"
                className={`s2-chip${on ? ' is-on' : ''}`}
                style={on ? { borderBottomColor: p.color } : undefined}
                aria-pressed={on}
                aria-label={p.name}
                title={p.name}
                onClick={() =>
                  setPicked((cur) => {
                    const next = new Set(cur);
                    if (next.has(p.id)) next.delete(p.id);
                    else next.add(p.id);
                    return next;
                  })
                }
              >
                <SpellIcon slug={playerIconSlug(who?.class, who?.spec)} size={ICON.md} title={p.name} fallbackColor={p.color} />
              </button>
            );
          })}
        </div>
        <HealthStrips people={pre.people.filter((p) => picked.has(p.id))} start={win.startMs} end={win.endMs} t={t} onSeek={seek} />
      </div>
    </div>
  );
}

const STRIP_H = 18;

/** One thin health strip per picked player: hp across the stage, carries shaded, deaths, the cursor. */
function HealthStrips({
  people,
  start,
  end,
  t,
  onSeek,
}: {
  people: readonly PlayerPre[];
  start: number;
  end: number;
  t: number;
  onSeek: (t: number) => void;
}) {
  const [ref, width] = useMeasuredWidth();
  // The static parts depend on the players and the width only, never on the scrub time.
  const drawn = useMemo(
    () =>
      people.map((p) => {
        const x = (ms: number) => ((ms - start) / Math.max(end - start, 1)) * width;
        const band = (c: Carry) => ({ x: x(Math.max(c.on, start)), w: x(Math.min(c.off ?? end, end)) - x(Math.max(c.on, start)) });
        return {
          p,
          paths: healthPaths(p.idx, start, end, width, STRIP_H),
          nox: p.nox.filter((c) => (c.off ?? end) >= start).map(band),
          doom: p.doom.filter((c) => (c.off ?? end) >= start).map(band),
          deaths: p.deaths.map(x),
        };
      }),
    [people, start, end, width],
  );
  const cx = ((t - start) / Math.max(end - start, 1)) * width;

  return (
    <div className="s2-health" ref={ref}>
      {drawn.map(({ p, paths, nox, doom, deaths }) => {
        const i = nearestSample(p.idx, t, HP_TOL_MS);
        const hp = i >= 0 ? p.idx.hp[i]! : NaN;
        return (
          <div className="s2-hrow" key={p.id}>
            <div className="s2-hname">
              <span style={{ color: p.color }}>{p.name}</span>
              <span className="s2-hpct">{Number.isNaN(hp) ? '' : pct(hp)}</span>
            </div>
            <svg
              className="s2-hsvg"
              width={width}
              height={STRIP_H}
              viewBox={`0 0 ${width} ${STRIP_H}`}
              role="img"
              aria-label={`${p.name} health`}
              onClick={(e) => onSeek(timeAtX(e.clientX, e.currentTarget.getBoundingClientRect(), start, end))}
            >
              {nox.map((b, k) => (
                <rect key={`n${k}`} className="s2-carry" x={b.x} y={0} width={Math.max(b.w, 1)} height={STRIP_H} />
              ))}
              {doom.map((b, k) => (
                <rect key={`d${k}`} className="s2-carry s2-carry--doom" x={b.x} y={0} width={Math.max(b.w, 1)} height={STRIP_H} />
              ))}
              {paths.map((d, k) => (
                <path key={k} className="s2-hp" d={d} style={{ fill: p.color, stroke: p.color }} />
              ))}
              {deaths.map((x, k) => (
                <line key={`x${k}`} className="s2-death" x1={x} x2={x} y1={0} y2={STRIP_H} />
              ))}
              <line className="s2-cursor" x1={cx} x2={cx} y1={0} y2={STRIP_H} />
            </svg>
          </div>
        );
      })}
    </div>
  );
}

function S2Legend({ estimated }: { estimated: boolean }) {
  return (
    <div className="review-legend">
      <span>
        <svg width="12" height="12" viewBox="0 0 12 12" aria-hidden className="pm-mark">
          <path className="pm-badge" d="M2.5 2.5h7v7h-7Z" />
        </svg>
        Egg
      </span>
      <span>
        <svg width="12" height="12" viewBox="0 0 12 12" aria-hidden className="pm-mark">
          <path className="pm-badge" d="M6 1l5 5-5 5-5-5Z" />
        </svg>
        Doomscale
      </span>
      <span>
        <svg width="12" height="12" viewBox="0 0 12 12" aria-hidden className="pm-mark pm-mark--egg">
          <rect className="pm-egg" x="1" y="1" width="10" height="10" />
          <rect className="pm-egg-fill pm-egg-fill--shield" x="2.5" y="5" width="7" height="4.5" />
        </svg>
        Egg on the ground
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
    </div>
  );
}
