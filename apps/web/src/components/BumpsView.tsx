import { useMemo, useState } from 'react';
import type { ReviewBump, ReviewPullSummary, ReviewWaveBurst } from '@raid/core';
import { WavesMap } from './WavesMap.js';
import { padBounds } from './PositionMap.js';
import { DistanceStrip } from './DistanceStrip.js';
import { PullHead, type PlayerInfo, type ToolContext } from './ReviewView.js';
import { useReviewWindow } from '../reviewStore.js';
import { burstsFromCasts, distanceSeries, indexTrack } from '../reviewWaves.js';
import { classColor } from '../wow.js';
import { mmssTenths } from '../format.js';

/*
 * Egg losses, slice 2: what makes carriers bump (docs/SPEC-ULATEK-REVIEW.md, Tool 1). Per pull: one
 * button per bump, its window on the waves map and scrubber (carriers, the two victims emphasised,
 * estimated wave trails, soak points, losses), and the victims' distance over the window. Across
 * pulls: every bump of the report with the wave burst it followed, the likely cause.
 */

/** The distance strip samples every this many ms. */
const STRIP_STEP_MS = 50;
/** Margin around the bump window's own extent, yards. */
const BOUNDS_MARGIN_YD = 4;
/** Opening time without a closest approach: just before the first Splash. */
const OPEN_BEFORE_SPLASH_MS = 500;

/** A bump counts as following a burst only this soon after its cast. */
export const AFTER_BURST_MAX_MS = 10_000;

/**
 * The latest wave burst at or before `t` in a pull and how long before, when it is within
 * AFTER_BURST_MAX_MS; a bump long after any burst (Stage Two, Intermission) follows none.
 */
export function burstBefore(pull: ReviewPullSummary, t: number): { index: number; afterMs: number } | undefined {
  let best: ReviewWaveBurst | undefined;
  for (const b of pull.waveBursts) if (b.t <= t && (!best || b.t > best.t)) best = b;
  return best && t - best.t <= AFTER_BURST_MAX_MS ? { index: best.index, afterMs: t - best.t } : undefined;
}

export interface BumpRow {
  pull: ReviewPullSummary;
  bump: ReviewBump;
  burst?: { index: number; afterMs: number };
}

/** Every bump of the report, by pull then time, with the burst it followed. */
export function bumpRows(pulls: readonly ReviewPullSummary[]): BumpRow[] {
  return [...pulls]
    .sort((a, b) => a.pullId - b.pullId)
    .flatMap((pull) =>
      [...pull.bumps].sort((a, b) => a.t - b.t).map((bump) => ({ pull, bump, burst: burstBefore(pull, bump.t) })),
    );
}

const Name = ({ id, players }: { id: number; players: ReadonlyMap<number, PlayerInfo> }) => {
  const p = players.get(id);
  return <span style={{ color: classColor(p?.class) }}>{p?.name ?? 'Unknown'}</span>;
};
const Victims = ({ ids, players }: { ids: readonly number[]; players: ReadonlyMap<number, PlayerInfo> }) => (
  <span className="bump-victims">
    {ids.map((id, i) => (
      <span key={id}>
        {i > 0 && ', '}
        <Name id={id} players={players} />
      </span>
    ))}
  </span>
);

export function BumpsView({ ctx }: { ctx: ToolContext }) {
  const { index, pull, info, players, abilityIcons, frame, bossIcon } = ctx;
  const [sel, setSel] = useState<{ pullId: number; n: number } | null>(null);
  const n = sel?.pullId === pull.pullId ? sel.n : (pull.bumps[0]?.n ?? null);
  const bump = pull.bumps.find((b) => b.n === n);
  const { win, loading, error } = useReviewWindow(
    ctx.store,
    ctx.fetchWindow,
    bump ? { pullId: pull.pullId, tool: 'eggLosses', n: bump.n } : null,
    ctx.refreshSeq,
  );
  const winForBump = win && bump && win.pullId === pull.pullId ? win : null;
  const rows = useMemo(() => bumpRows(index.pulls), [index]);

  // The window's emitter casts as bursts, numbered as the index numbers them.
  const bursts = useMemo<ReviewWaveBurst[]>(() => {
    if (!winForBump) return [];
    return burstsFromCasts(winForBump.marks.filter((m) => m.kind === 'emitterCast')).map((casts) => {
      const t = casts[0]!.t;
      const known = pull.waveBursts.find((b) => Math.abs(b.t - t) <= 1500);
      return { index: known?.index ?? 0, t, layout: known?.layout ?? '', casts };
    });
  }, [winForBump, pull]);

  // The ring and platform always, widened to the window's own extent: a Stage Two or Intermission
  // bump happens on a side platform, outside the ring.
  const bounds = useMemo(() => {
    if (!winForBump) return frame;
    const b = padBounds(winForBump.bounds, BOUNDS_MARGIN_YD);
    return {
      minX: Math.min(b.minX, frame.minX),
      maxX: Math.max(b.maxX, frame.maxX),
      minY: Math.min(b.minY, frame.minY),
      maxY: Math.max(b.maxY, frame.maxY),
    };
  }, [winForBump, frame]);

  const pair = winForBump?.pairs?.[0];
  const victims = pair ? [pair.a, pair.b] : (bump?.victims ?? []);
  const emphasis = useMemo(() => new Set(victims), [victims.join(',')]); // eslint-disable-line react-hooks/exhaustive-deps

  // The victims' distance, from their own samples, interpolated only inside each one's segments.
  const series = useMemo(() => {
    if (!winForBump || !pair) return null;
    const ta = winForBump.tracks.find((tr) => tr.actorId === pair.a);
    const tb = winForBump.tracks.find((tr) => tr.actorId === pair.b);
    if (!ta || !tb) return null;
    return distanceSeries(indexTrack(ta), indexTrack(tb), winForBump.startMs, winForBump.endMs, STRIP_STEP_MS);
  }, [winForBump, pair]);
  // A lone victim with no guessed partner has no pair to measure.
  const showStrip = series != null && bump != null && (bump.victims.length > 1 || bump.partnerDerived);

  return (
    <>
      <div className="bypull-head review-head">
        <PullHead pull={pull} info={info} />
        {winForBump && !winForBump.complete && <span className="bypull-meta">Window incomplete</span>}
      </div>
      <div className="review-body">
        <div className="review-main">
          {pull.bumps.length === 0 ? (
            <div className="review-none">No bumps</div>
          ) : (
            <div className="bump-pick" role="group" aria-label="Bump">
              {pull.bumps.map((b) => (
                <button
                  key={b.n}
                  type="button"
                  className={`bump-btn${b.n === n ? ' is-active' : ''}`}
                  aria-pressed={b.n === n}
                  onClick={() => setSel({ pullId: pull.pullId, n: b.n })}
                >
                  <span className="bump-t">{mmssTenths(b.t)}</span>
                  <Victims ids={b.victims} players={players} />
                </button>
              ))}
            </div>
          )}
          {bump &&
            (error ? (
              <div className="banner error">{error}</div>
            ) : winForBump ? (
              <WavesMap
                window={winForBump}
                bursts={bursts}
                eggLosses={pull.eggLosses}
                players={players}
                abilityIcons={abilityIcons}
                bossIcon={bossIcon}
                art={ctx.artFor(winForBump.mapID)}
                bounds={bounds}
                label={`Pull ${info?.pullNumber ?? pull.pullId}, bump at ${mmssTenths(bump.t)}`}
                startAt={pair?.t ?? bump.t - OPEN_BEFORE_SPLASH_MS}
                emphasis={emphasis}
                burstButtons={false}
                below={
                  showStrip
                    ? (t, seek) => (
                        <DistanceStrip
                          series={series!}
                          start={winForBump.startMs}
                          end={winForBump.endMs}
                          splashT={bump.t}
                          closest={pair ? { t: pair.t, yards: pair.yards } : undefined}
                          t={t}
                          onSeek={seek}
                          partnerEstimated={bump.victims.length === 1 && bump.partnerDerived}
                        />
                      )
                    : undefined
                }
              />
            ) : (
              <div className="banner">{loading ? 'Loading…' : 'No data.'}</div>
            ))}
        </div>
        <section className="bump-table" aria-label="Bumps across pulls">
          <div className="bump-tr bump-th">
            <span>Pull</span>
            <span>Time</span>
            <span>After</span>
            <span>Victims</span>
          </div>
          {rows.map((r) => {
            const active = r.pull.pullId === pull.pullId && r.bump.n === n;
            const pinfo = ctx.pulls.get(r.pull.pullId);
            return (
              <button
                type="button"
                key={`${r.pull.pullId}:${r.bump.n}`}
                className={`bump-tr${active ? ' is-active' : ''}`}
                aria-pressed={active}
                onClick={() => {
                  setSel({ pullId: r.pull.pullId, n: r.bump.n });
                  ctx.onSelectPull(r.pull.pullId);
                }}
              >
                <span className="pull-num">#{pinfo?.pullNumber ?? r.pull.pullId}</span>
                <span className="bump-t">{mmssTenths(r.bump.t)}</span>
                <span className="bump-after">
                  {r.burst ? (
                    <>
                      <b>Burst {r.burst.index}</b> +{(r.burst.afterMs / 1000).toFixed(1)} s
                    </>
                  ) : (
                    ''
                  )}
                </span>
                <Victims ids={r.bump.victims} players={players} />
              </button>
            );
          })}
          {rows.length === 0 && <div className="review-none">No bumps</div>}
        </section>
      </div>
    </>
  );
}
