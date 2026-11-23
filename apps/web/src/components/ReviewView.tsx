import { useMemo, useState } from 'react';
import type {
  ReviewIndex,
  ReviewMark,
  ReviewPullSummary,
  ReviewToolDef,
  ReviewTrack,
  ReviewWaveBurst,
  ReviewWindow,
  TimelinePull,
} from '@raid/core';
import { WAVES_WINDOW_BURSTS, liveEncounterID } from '@raid/core';
import {
  PositionMap,
  crossPath,
  padBounds,
  screenSide,
  trianglePath,
  type MapAxis,
  type MapBounds,
  type MapMarker,
} from './PositionMap.js';
import { reviewMapFor, type ReviewMapArt } from '../reviewMaps.js';
import { bossIconUrls, bossPctColor, classColor, iconUrl, playerIconSlug } from '../wow.js';
import { healthPct, mmssTenths, pct2sf, progressPct } from '../format.js';

/*
 * Mythic Ula'tek review, slice 1: waves before the second soaks (docs/SPEC-ULATEK-REVIEW.md, Tool 2).
 * Per pull: one map per emitter burst of the window, plus "All". Across pulls: small multiples from
 * the index alone, grouped by layout. Under the map: this pull's egg losses from the index.
 *
 * Drawn: emitter points and a dashed facing line (derived), boss and tail cast positions, the two
 * soak points, players at the burst's cast time, wave hits and deaths. Never wave fronts, widths,
 * lanes or radius rings: none of those are in the log.
 */

/** Emitter facing line, yards. Long enough to cross the ring centre; clipped to the map. */
const AXIS_YD = 60;
/** Same line on the small multiples: a direction tick, not a web across the centre. */
const AXIS_YD_COMPACT = 22;
/** A player is placed at a cast only from a sample this close to it. */
const SAMPLE_TOL_MS = 500;
/** Map margin around the frame, yards. */
const FRAME_MARGIN_YD = 3;

export type PullInfo = Pick<TimelinePull, 'pullId' | 'pullNumber' | 'kill' | 'fightPercentage' | 'bossPercentage'>;
export interface PlayerInfo {
  name: string;
  class?: string;
  spec?: string;
}

/**
 * The game map each review encounter is fought on, for its arena art (`reviewMaps.ts`). The
 * window payload carries no `mapID` yet; every positioned row of Ula'tek logs `mapID` 2610 (spec
 * "What the log carries"). Keyed by live encounter id.
 */
const REVIEW_MAP_ID: Record<number, number> = { 3492: 2610 };
type Step = number | 'all';

const CAUSE_ORDER = ['bump', 'wave', 'death', 'soak', 'handIn', 'unknown'] as const;
const FOLDED_CAUSES = new Set(['soak', 'handIn']);
const CAUSE_LABEL: Record<string, string> = {
  bump: 'Bump',
  wave: 'Wave',
  death: 'Death',
  soak: 'Soak',
  handIn: 'Hand-in',
  unknown: 'Unknown',
};

const positioned = (m: ReviewMark): m is ReviewMark & { x: number; y: number } => m.x != null && m.y != null;

/**
 * The waves window of a pull from the index alone. The index carries no window bounds, so this
 * mirrors the server's anchor rule: the three bursts after the Nth boss or tail wave cast. The
 * range runs from that cast to the next burst (or the pull's end); the server's own window opens a
 * few seconds earlier and closes 1 s after the last Coil impact, before that next burst.
 */
export function indexWindow(
  pull: ReviewPullSummary,
  def: ReviewToolDef,
): { bursts: ReviewWaveBurst[]; startMs: number; endMs: number } | null {
  const waves = pull.anchors
    .filter((a) => def.anchors.waveCasts.includes(a.abilityId))
    .sort((a, b) => a.t - b.t);
  const nth = waves[def.anchors.waveCastsBeforeWindow - 1];
  if (!nth) return null;
  const after = pull.waveBursts.filter((b) => b.t > nth.t);
  if (after.length < WAVES_WINDOW_BURSTS) return null;
  return {
    bursts: after.slice(0, WAVES_WINDOW_BURSTS),
    startMs: nth.t,
    endMs: after[WAVES_WINDOW_BURSTS]?.t ?? pull.durationMs,
  };
}

/** The latest mark of a kind at or before `t`, else the earliest after it. */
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

/** A track's sample nearest `t`, within SAMPLE_TOL_MS. Never interpolated. */
export function sampleNear(track: ReviewTrack, t: number): { t: number; x: number; y: number } | undefined {
  let best: { t: number; x: number; y: number } | undefined;
  for (const seg of track.segments) {
    for (const s of seg) {
      const d = Math.abs(s.t - t);
      if (d <= SAMPLE_TOL_MS && (!best || d < Math.abs(best.t - t))) best = s;
    }
  }
  return best;
}

/** One frame for every pull: every emitter cast and anchor the index positions, plus `extra`. */
function frameOf(index: ReviewIndex, extra?: MapBounds): MapBounds {
  const b = extra ? { ...extra } : { minX: Infinity, maxX: -Infinity, minY: Infinity, maxY: -Infinity };
  const add = (m: ReviewMark) => {
    if (!positioned(m)) return;
    b.minX = Math.min(b.minX, m.x);
    b.maxX = Math.max(b.maxX, m.x);
    b.minY = Math.min(b.minY, m.y);
    b.maxY = Math.max(b.maxY, m.y);
  };
  for (const p of index.pulls) {
    p.anchors.forEach(add);
    for (const burst of p.waveBursts) burst.casts.forEach(add);
  }
  if (!Number.isFinite(b.minX)) return { minX: -1, maxX: 1, minY: -1, maxY: 1 };
  return padBounds(b, FRAME_MARGIN_YD);
}

/** The ring's centre: the midpoint of every emitter cast in the index, per axis. */
function ringCentre(index: ReviewIndex): { x: number; y: number } {
  const lo = { x: Infinity, y: Infinity };
  const hi = { x: -Infinity, y: -Infinity };
  for (const p of index.pulls)
    for (const b of p.waveBursts)
      for (const c of b.casts)
        if (positioned(c)) {
          lo.x = Math.min(lo.x, c.x);
          hi.x = Math.max(hi.x, c.x);
          lo.y = Math.min(lo.y, c.y);
          hi.y = Math.max(hi.y, c.y);
        }
  return Number.isFinite(lo.x) ? { x: (lo.x + hi.x) / 2, y: (lo.y + hi.y) / 2 } : { x: 0, y: 0 };
}

function emitterMarks(bursts: readonly ReviewWaveBurst[], labelled: boolean, axisYd: number) {
  const markers: MapMarker[] = [];
  const axes: MapAxis[] = [];
  for (const b of bursts) {
    b.casts.forEach((c, i) => {
      if (!positioned(c)) return;
      const id = `e:${b.index}:${i}`;
      markers.push({
        id,
        x: c.x,
        y: c.y,
        style: 'emitter',
        heading: c.heading,
        label: labelled ? String(b.index) : undefined,
        title: `Emitter · ${mmssTenths(c.t)} · burst ${b.index}`,
      });
      if (c.heading != null) axes.push({ id, x: c.x, y: c.y, heading: c.heading, length: axisYd });
    });
  }
  return { markers, axes };
}

function npcMarker(
  m: ReviewMark | undefined,
  style: 'boss' | 'tail',
  withLabel: boolean,
  icon?: string,
): MapMarker[] {
  if (!m || !positioned(m)) return [];
  const name = style === 'boss' ? 'Boss' : 'Tail';
  return [
    {
      id: `${style}:${m.t}`,
      x: m.x,
      y: m.y,
      style,
      icon,
      label: withLabel ? name : undefined,
      title: `${name} · ${mmssTenths(m.t)} · cast position`,
    },
  ];
}

interface Props {
  index: ReviewIndex;
  def: ReviewToolDef;
  selectedPullId: number;
  onSelectPull: (pullId: number) => void;
  /** The selected pull's waves window; null while it loads or when it failed. */
  window: ReviewWindow | null;
  windowLoading: boolean;
  windowError: string | null;
  /** Pull identity from the encounter timeline, by pull id. */
  pulls: ReadonlyMap<number, PullInfo>;
  /** Player names, classes and specs, by actor id. */
  players: ReadonlyMap<number, PlayerInfo>;
  /** Ability icon slugs from the report's masterData, by ability id. */
  abilityIcons: ReadonlyMap<number, string>;
}

export function ReviewView({
  index,
  def,
  selectedPullId,
  onSelectPull,
  window: win,
  windowLoading,
  windowError,
  pulls,
  players,
  abilityIcons,
}: Props) {
  // Null until picked: the first burst. A picked burst number carries across pulls, so the same
  // moment can be compared pull to pull.
  const [step, setStep] = useState<Step | null>(null);
  const pull = index.pulls.find((p) => p.pullId === selectedPullId) ?? index.pulls[0];
  const frame = useMemo(() => frameOf(index), [index]);
  const centre = useMemo(() => ringCentre(index), [index]);
  const art = reviewMapFor(REVIEW_MAP_ID[liveEncounterID(index.encounterID)]);
  const bossIcon = bossIconUrls(index.encounterID)[0];
  const idxWin = useMemo(() => (pull ? indexWindow(pull, def) : null), [pull, def]);

  // The window's bursts: the index bursts inside the fetched window's bounds (the server's own
  // grouping), falling back to the index rule while the window loads.
  const bursts = useMemo(() => {
    if (!pull) return [];
    if (win && win.pullId === pull.pullId) {
      const inside = pull.waveBursts.filter((b) => b.t >= win.startMs && b.t <= win.endMs);
      if (inside.length) return inside.slice(0, WAVES_WINDOW_BURSTS);
    }
    return idxWin?.bursts ?? [];
  }, [pull, win, idxWin]);

  const activeStep: Step =
    step == null
      ? (bursts[0]?.index ?? 'all')
      : step === 'all' || bursts.some((b) => b.index === step)
        ? step
        : 'all';
  const winForPull = win && pull && win.pullId === pull.pullId ? win : null;

  const nameOf = (id: number | undefined) => (id != null ? players.get(id) : undefined);

  const map = useMemo(() => {
    if (!winForPull || bursts.length === 0) return null;
    const first = bursts[0]!;
    const shown = activeStep === 'all' ? bursts : bursts.filter((b) => b.index === activeStep);
    const burst = shown[0]!;
    const next = bursts[bursts.indexOf(burst) + 1];
    const t0 = activeStep === 'all' ? winForPull.startMs : burst.t;
    const t1 = activeStep === 'all' ? winForPull.endMs : (next?.t ?? winForPull.endMs);
    const tRef = activeStep === 'all' ? first.t : burst.t;

    const em = emitterMarks(shown, activeStep === 'all', AXIS_YD);
    const markers: MapMarker[] = [
      ...npcMarker(markAt(winForPull.marks, 'bossCast', tRef), 'boss', true, bossIcon),
      ...npcMarker(markAt(winForPull.marks, 'tailCast', tRef), 'tail', true),
      ...winForPull.marks
        .filter((m) => m.kind === 'soak' && positioned(m))
        .map((m, i) => ({
          id: `soak:${i}`,
          x: m.x!,
          y: m.y!,
          style: 'soak' as const,
          icon: abilityIcons.has(m.abilityId) ? iconUrl(abilityIcons.get(m.abilityId)!) : undefined,
          label: `Soak ${i + 1}`,
          title: `Soak ${i + 1} · ${mmssTenths(m.t)} · Coil impact`,
        })),
      ...em.markers,
    ];

    const events = winForPull.marks
      .filter(positioned)
      .filter((m) => (m.kind === 'waveHit' || m.kind === 'death') && m.t >= t0 && m.t < t1);
    // Players hit or killed in this step sit on top of the stack.
    const affected = new Set(events.map((m) => m.actorId));

    if (activeStep !== 'all') {
      for (const tr of winForPull.tracks) {
        if (tr.kind !== 'player') continue;
        const s = sampleNear(tr, burst.t);
        if (!s) continue;
        const who = nameOf(tr.actorId);
        const cls = tr.class ?? who?.class;
        const slug = playerIconSlug(cls, who?.spec);
        markers.push({
          id: `p:${tr.actorId}`,
          x: s.x,
          y: s.y,
          style: 'player',
          color: classColor(cls),
          icon: slug ? iconUrl(slug) : undefined,
          emphasis: affected.has(tr.actorId),
          title: `${tr.name} · ${mmssTenths(s.t)} · position`,
        });
      }
    }

    for (const m of events) {
      const who = nameOf(m.actorId) ?? winForPull.tracks.find((t) => t.actorId === m.actorId);
      const name = who?.name ?? 'Unknown';
      markers.push({
        id: `${m.kind}:${m.actorId}:${m.t}`,
        x: m.x,
        y: m.y,
        style: m.kind === 'death' ? 'death' : 'hit',
        color: classColor(who?.class),
        title: `${name} · ${mmssTenths(m.t)} · ${m.kind === 'death' ? 'death' : 'wave hit'}`,
      });
    }
    return { markers, axes: em.axes };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [winForPull, bursts, activeStep, players, abilityIcons, bossIcon]);

  // The tell: where the boss resurfaced before the first window burst.
  const firstT = bursts[0]?.t;
  const bossMark =
    firstT != null
      ? (winForPull && markAt(winForPull.marks, 'bossCast', firstT)) ?? (pull && markAt(pull.anchors, 'bossCast', firstT))
      : undefined;
  const layout = pull?.waveBursts.find((b) => b.layout)?.layout ?? '';
  const mapBounds = useMemo(
    () => (winForPull ? unionBounds(frame, padBounds(winForPull.bounds, FRAME_MARGIN_YD)) : frame),
    [frame, winForPull],
  );

  if (!pull) return null;
  const info = pulls.get(pull.pullId);

  return (
    <div className="review">
      <div className="bypull-head review-head">
        <PullHead pull={pull} info={info} />
        {layout && <span className="review-layout">Layout {layout}</span>}
        {bossMark && positioned(bossMark) && (
          <span className="bypull-meta">Boss {screenSide(bossMark, centre, art)}</span>
        )}
        {winForPull && !winForPull.complete && <span className="bypull-meta">Window incomplete</span>}
      </div>

      <div className="review-body">
        {!idxWin && bursts.length === 0 ? (
          <div className="review-main">
            <div className="banner">Ended before the window</div>
            <EggLosses pull={pull} players={players} />
          </div>
        ) : (
          <div className="review-main">
            <div className="seg review-steps" role="group" aria-label="Burst">
              {bursts.map((b) => (
                <button
                  key={b.index}
                  type="button"
                  className={activeStep === b.index ? 'is-active' : ''}
                  aria-pressed={activeStep === b.index}
                  onClick={() => setStep(b.index)}
                >
                  Burst {b.index}
                  <span className="review-step-t">{mmssTenths(b.t)}</span>
                </button>
              ))}
              <button
                type="button"
                className={activeStep === 'all' ? 'is-active' : ''}
                aria-pressed={activeStep === 'all'}
                onClick={() => setStep('all')}
              >
                All
              </button>
            </div>
            {windowError ? (
              <div className="banner error">{windowError}</div>
            ) : map ? (
              <>
                <PositionMap
                  bounds={mapBounds}
                  markers={map.markers}
                  axes={map.axes}
                  art={art}
                  label={`Pull ${info?.pullNumber ?? pull.pullId}, ${activeStep === 'all' ? 'all bursts' : `burst ${activeStep}`}`}
                />
                <Legend />
              </>
            ) : (
              <div className="banner">{windowLoading ? 'Loading…' : 'No data.'}</div>
            )}
            <EggLosses pull={pull} players={players} />
          </div>
        )}
        {/* Desktop: beside the map, so the pull can be read against the night. Phone: below. */}
        <AcrossPulls
          index={index}
          def={def}
          frame={frame}
          selectedPullId={pull.pullId}
          onSelectPull={onSelectPull}
          pulls={pulls}
          art={art}
        />
      </div>
    </div>
  );
}

function unionBounds(a: MapBounds, b: MapBounds): MapBounds {
  return {
    minX: Math.min(a.minX, b.minX),
    maxX: Math.max(a.maxX, b.maxX),
    minY: Math.min(a.minY, b.minY),
    maxY: Math.max(a.maxY, b.maxY),
  };
}

function PullHead({ pull, info }: { pull: ReviewPullSummary; info?: PullInfo }) {
  const pct = info ? healthPct(info) : null;
  return (
    <span className="pull-head">
      <span className="pull-num">#{info?.pullNumber ?? pull.pullId}</span>
      <span
        className="pull-pct"
        style={{ color: bossPctColor(info ? progressPct(info) : null, pull.kill) }}
      >
        {pull.kill ? 'Kill' : pct == null ? '' : `${pct2sf(pct)}%`}
      </span>
    </span>
  );
}

/** Key for what the map's grayscale and dashed marks mean; players and labels read for themselves. */
function Legend() {
  const sq = (cls: string) => (
    <svg width="11" height="11" viewBox="0 0 11 11" aria-hidden className={`pm-mark pm-mark--${cls}`}>
      <rect x="1.5" y="1.5" width="8" height="8" />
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
      <span>
        <svg width="18" height="11" viewBox="0 0 18 11" aria-hidden>
          <line className="pm-axis" x1="1" y1="5.5" x2="17" y2="5.5" />
        </svg>
        Emitter facing
      </span>
      <span>{sq('hit legend-hit')}Wave hit</span>
      <span>
        <svg width="11" height="11" viewBox="0 0 11 11" aria-hidden className="pm-mark pm-mark--death">
          <rect x="0.5" y="0.5" width="10" height="10" />
          <path className="pm-death-x" d={crossPath(5.5, 5.5, 3)} />
        </svg>
        Death
      </span>
    </div>
  );
}

/** This pull's egg losses from the index, grouped by cause. Bumps list one row per loss. */
function EggLosses({ pull, players }: { pull: ReviewPullSummary; players: ReadonlyMap<number, PlayerInfo> }) {
  const groups = CAUSE_ORDER.map((cause) => ({
    cause,
    rows: pull.eggLosses.filter((l) => l.cause === cause),
  })).filter((g) => g.rows.length > 0);
  if (groups.length === 0) return null;

  const who = (id: number | undefined) => {
    const p = id != null ? players.get(id) : undefined;
    return <span style={{ color: classColor(p?.class) }}>{p?.name ?? 'Unknown'}</span>;
  };

  return (
    <section className="review-losses" aria-label="Egg losses">
      <div className="review-sub">Egg losses</div>
      {groups.map((g) => {
        // Non-bump losses land in clusters at one moment (a soak hatches several eggs at once):
        // one row per moment keeps the list short. Bumps stay one row per loss with the partner.
        const rows =
          g.cause === 'bump'
            ? g.rows.map((l) => ({ t: l.t, losses: [l] }))
            : g.rows.reduce<{ t: number; losses: typeof g.rows }[]>((acc, l) => {
                const last = acc[acc.length - 1];
                if (last && l.t - last.t <= 100) last.losses.push(l);
                else acc.push({ t: l.t, losses: [l] });
                return acc;
              }, []);
        return (
          // The intended outcomes (soak, hand-in) start folded: the review is about the rest.
          <details className="review-loss-group" key={g.cause} open={!FOLDED_CAUSES.has(g.cause)}>
            <summary className="review-loss-head">
              <span>{CAUSE_LABEL[g.cause]}</span>
              <span className="review-count">{g.rows.length}</span>
            </summary>
            {rows.map((r) => (
              <div className="review-loss-row" key={`${r.t}:${r.losses[0]!.actorId}`}>
                <span className="review-loss-t">{mmssTenths(r.t)}</span>
                <span className="review-loss-who">
                  {g.cause === 'bump' ? (
                    <>
                      {who(r.losses[0]!.actorId)}
                      <span className="review-loss-sep"> with </span>
                      {r.losses[0]!.partnerId != null ? who(r.losses[0]!.partnerId) : <span>partner unknown</span>}
                      {r.losses[0]!.derived && <span className="review-loss-sep"> (guess)</span>}
                    </>
                  ) : (
                    r.losses.map((l, i) => (
                      <span key={`${l.actorId}:${i}`}>
                        {i > 0 && ', '}
                        {who(l.actorId)}
                      </span>
                    ))
                  )}
                </span>
              </div>
            ))}
          </details>
        );
      })}
    </section>
  );
}

/** Small multiples from the index alone: the window's emitters, boss and tail, grouped by layout. */
function AcrossPulls({
  index,
  def,
  frame,
  selectedPullId,
  onSelectPull,
  pulls,
  art,
}: {
  index: ReviewIndex;
  def: ReviewToolDef;
  frame: MapBounds;
  selectedPullId: number;
  onSelectPull: (pullId: number) => void;
  pulls: ReadonlyMap<number, PullInfo>;
  art: ReviewMapArt | undefined;
}) {
  const cards = useMemo(
    () =>
      index.pulls.flatMap((p) => {
        const w = indexWindow(p, def);
        if (!w) return [];
        const layout = p.waveBursts.find((b) => b.layout)?.layout || '?';
        const inWin = p.eggLosses.filter((l) => l.t >= w.startMs && l.t < w.endMs);
        const em = emitterMarks(w.bursts, false, AXIS_YD_COMPACT);
        const t = w.bursts[0]!.t;
        return [
          {
            pull: p,
            layout,
            wave: inWin.filter((l) => l.cause === 'wave').length,
            bump: inWin.filter((l) => l.cause === 'bump').length,
            markers: [
              ...npcMarker(markAt(p.anchors, 'bossCast', t), 'boss', false),
              ...npcMarker(markAt(p.anchors, 'tailCast', t), 'tail', false),
              ...em.markers,
            ],
            axes: em.axes,
          },
        ];
      }),
    [index, def],
  );
  const layouts = [...new Set(cards.map((c) => c.layout))].sort();
  if (cards.length === 0) return null;

  return (
    <section className="review-across" aria-label="Across pulls">
      {layouts.map((l) => {
        const group = cards.filter((c) => c.layout === l);
        return (
          <div className="review-layout-group" key={l}>
            <div className="review-sub">
              Layout {l}
              <span className="review-sub-meta">
                egg losses: wave {group.reduce((a, c) => a + c.wave, 0)} · bump{' '}
                {group.reduce((a, c) => a + c.bump, 0)}
              </span>
            </div>
            <div className="review-grid">
              {group.map((c) => {
                const info = pulls.get(c.pull.pullId);
                return (
                  <button
                    type="button"
                    key={c.pull.pullId}
                    className={`review-card${c.pull.pullId === selectedPullId ? ' is-active' : ''}`}
                    aria-pressed={c.pull.pullId === selectedPullId}
                    aria-label={`Pull ${info?.pullNumber ?? c.pull.pullId}, layout ${c.layout}, wave ${c.wave}, bump ${c.bump}`}
                    onClick={() => onSelectPull(c.pull.pullId)}
                  >
                    <span className="review-card-head">
                      <PullHead pull={c.pull} info={info} />
                    </span>
                    <PositionMap bounds={frame} markers={c.markers} axes={c.axes} art={art} compact label="" />
                    <span className="review-card-counts">
                      wave {c.wave} · bump {c.bump}
                    </span>
                  </button>
                );
              })}
            </div>
          </div>
        );
      })}
    </section>
  );
}
