import { useCallback, useMemo, useRef, useState } from 'react';
import type {
  ReviewIndex,
  ReviewMark,
  ReviewPullSummary,
  ReviewToolKey,
  ReviewWaveBurst,
  TimelinePull,
} from '@raid/core';
import { liveEncounterID } from '@raid/core';
import { PositionMap, padBounds, screenSide, type MapAxis, type MapBounds, type MapMarker } from './PositionMap.js';
import { WavesMap } from './WavesMap.js';
import { BumpsView } from './BumpsView.js';
import { StageTwoView } from './StageTwoView.js';
import { newWindowStore, useReviewWindow, type FetchReviewWindow, type WindowStore } from '../reviewStore.js';
import { reviewMapFor, type ReviewMapArt } from '../reviewMaps.js';
import { bossIconUrls, bossPctColor, classColor } from '../wow.js';
import { healthPct, mmssTenths, pct2sf, progressPct } from '../format.js';

/*
 * Mythic Ula'tek review, slice 1: waves before the second soaks (docs/SPEC-ULATEK-REVIEW.md, Tool 2).
 * Per pull: the window on a scrubber (WavesMap). Across pulls: static small multiples from the index
 * alone, grouped by layout. Under the map: this pull's egg losses from the index.
 */

/** Same line on the small multiples: a direction tick, not a web across the centre. */
const AXIS_YD_COMPACT = 22;
/** Map margin around the frame, yards. */
const FRAME_MARGIN_YD = 3;

export type PullInfo = Pick<TimelinePull, 'pullId' | 'pullNumber' | 'kill' | 'fightPercentage' | 'bossPercentage'>;
export interface PlayerInfo {
  name: string;
  class?: string;
  spec?: string;
}

/**
 * The game map each review encounter is fought on, for its arena art (`reviewMaps.ts`), used only
 * until a window with its own `mapID` has loaded: the index-only cards need art before any window
 * does. Every positioned row of Ula'tek logs `mapID` 2610. Keyed by live encounter id.
 */
const REVIEW_MAP_ID: Record<number, number> = { 3492: 2610 };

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
 * The waves window of a pull from the index alone: the server's own bounds and burst indexes
 * (`wavesWindow`), so the cards and counts agree with the window route. Null when the pull never
 * reached it.
 */
export function indexWindow(
  pull: ReviewPullSummary,
): { bursts: ReviewWaveBurst[]; startMs: number; endMs: number } | null {
  const w = pull.wavesWindow;
  if (!w) return null;
  const bursts = pull.waveBursts.filter((b) => w.burstIndexes.includes(b.index));
  return bursts.length ? { bursts, startMs: w.startMs, endMs: w.endMs } : null;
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
  selectedPullId: number;
  onSelectPull: (pullId: number) => void;
  /** Loads one review window; the section caches what it loads. */
  fetchWindow: FetchReviewWindow;
  /** Bumped by Refresh: drop the cached windows and refetch fresh. */
  refreshSeq: number;
  /** Pull identity from the encounter timeline, by pull id. */
  pulls: ReadonlyMap<number, PullInfo>;
  /** Player names, classes and specs, by actor id. */
  players: ReadonlyMap<number, PlayerInfo>;
  /** Ability icon slugs from the report's masterData, by ability id. */
  abilityIcons: ReadonlyMap<number, string>;
}

const TOOL_ORDER: readonly ReviewToolKey[] = ['waves', 'eggLosses', 'stageTwo'];
const TOOL_LABEL: Record<ReviewToolKey, string> = { waves: 'Waves', eggLosses: 'Bumps', stageTwo: 'Stage two' };
/** The tool last opened, remembered for the browser session. */
const TOOL_SESSION_KEY = 'prt.review.tool';

function readTool(tools: readonly ReviewToolKey[]): ReviewToolKey | undefined {
  try {
    const v = sessionStorage.getItem(TOOL_SESSION_KEY) as ReviewToolKey | null;
    return v && tools.includes(v) ? v : undefined;
  } catch {
    return undefined;
  }
}

/** What every tool view shares: the index, the selection, the window cache and the lookups. */
export interface ToolContext {
  index: ReviewIndex;
  pull: ReviewPullSummary;
  info: PullInfo | undefined;
  onSelectPull: (pullId: number) => void;
  store: WindowStore;
  fetchWindow: FetchReviewWindow;
  refreshSeq: number;
  pulls: ReadonlyMap<number, PullInfo>;
  players: ReadonlyMap<number, PlayerInfo>;
  abilityIcons: ReadonlyMap<number, string>;
  /** The emitter ring and platform: one frame in every pull. */
  frame: MapBounds;
  /** Arena art for a map id (falls back to the encounter's map). */
  artFor: (mapID: number | undefined) => ReviewMapArt | undefined;
  bossIcon?: string;
}

export function ReviewView({
  index,
  selectedPullId,
  onSelectPull,
  fetchWindow,
  refreshSeq,
  pulls,
  players,
  abilityIcons,
}: Props) {
  const tools = TOOL_ORDER.filter((t) => index.tools.includes(t));
  const [tool, setTool] = useState<ReviewToolKey>(() => readTool(tools) ?? tools[0] ?? 'waves');
  const storeRef = useRef<WindowStore | null>(null);
  storeRef.current ??= newWindowStore();
  const pull = index.pulls.find((p) => p.pullId === selectedPullId) ?? index.pulls[0];
  const frame = useMemo(() => frameOf(index), [index]);
  const fallbackMap = REVIEW_MAP_ID[liveEncounterID(index.encounterID)];
  const artFor = useCallback((mapID: number | undefined) => reviewMapFor(mapID ?? fallbackMap), [fallbackMap]);

  if (!pull) return null;
  const ctx: ToolContext = {
    index,
    pull,
    info: pulls.get(pull.pullId),
    onSelectPull,
    store: storeRef.current,
    fetchWindow,
    refreshSeq,
    pulls,
    players,
    abilityIcons,
    frame,
    artFor,
    bossIcon: bossIconUrls(index.encounterID)[0],
  };

  return (
    <div className="review">
      {tools.length > 1 && (
        <div className="seg review-tools" role="group" aria-label="Tool">
          {tools.map((t) => (
            <button
              key={t}
              type="button"
              className={tool === t ? 'is-active' : ''}
              aria-pressed={tool === t}
              onClick={() => {
                setTool(t);
                try {
                  sessionStorage.setItem(TOOL_SESSION_KEY, t);
                } catch {
                  /* a private window: the switch still works for this view */
                }
              }}
            >
              {TOOL_LABEL[t]}
            </button>
          ))}
        </div>
      )}
      {tool === 'waves' && <WavesTool ctx={ctx} />}
      {tool === 'eggLosses' && <BumpsView ctx={ctx} />}
      {tool === 'stageTwo' && <StageTwoView ctx={ctx} />}
    </div>
  );
}

/** The waves before the second soaks: the map on a scrubber, the pull's losses, static multiples. */
function WavesTool({ ctx }: { ctx: ToolContext }) {
  const { index, pull, info, players, abilityIcons, frame, bossIcon } = ctx;
  const centre = useMemo(() => ringCentre(index), [index]);
  const idxWin = useMemo(() => indexWindow(pull), [pull]);
  // The window's bursts: the server's own burst indexes for this pull.
  const bursts = idxWin?.bursts ?? [];
  const { win, loading, error } = useReviewWindow(
    ctx.store,
    ctx.fetchWindow,
    idxWin ? { pullId: pull.pullId, tool: 'waves' } : null,
    ctx.refreshSeq,
  );
  const art = ctx.artFor(win?.mapID);

  // The tell: where the boss resurfaced before the first window burst.
  const firstT = bursts[0]?.t;
  const bossMark =
    firstT != null ? ((win && markAt(win.marks, 'bossCast', firstT)) ?? markAt(pull.anchors, 'bossCast', firstT)) : undefined;
  const layout = pull.waveBursts.find((b) => b.layout)?.layout ?? '';

  return (
    <>
      <div className="bypull-head review-head">
        <PullHead pull={pull} info={info} />
        {layout && <span className="review-layout">Layout {layout}</span>}
        {bossMark && positioned(bossMark) && (
          <span className="bypull-meta">Boss {screenSide(bossMark, centre, art)}</span>
        )}
        {win && !win.complete && <span className="bypull-meta">Window incomplete</span>}
      </div>

      <div className="review-body">
        {!idxWin ? (
          <div className="review-main">
            <div className="banner">Ended before the window</div>
            <EggLosses pull={pull} players={players} />
          </div>
        ) : (
          <div className="review-main">
            {error ? (
              <div className="banner error">{error}</div>
            ) : win ? (
              <WavesMap
                window={win}
                bursts={bursts}
                eggLosses={pull.eggLosses}
                players={players}
                abilityIcons={abilityIcons}
                bossIcon={bossIcon}
                art={art}
                // The emitter ring and platform, the same frame in every pull: a stray track far
                // off the platform must not zoom the map out.
                bounds={frame}
                label={`Pull ${info?.pullNumber ?? pull.pullId}`}
              />
            ) : (
              <div className="banner">{loading ? 'Loading…' : 'No data.'}</div>
            )}
            <EggLosses pull={pull} players={players} />
          </div>
        )}
        {/* Desktop: beside the map, so the pull can be read against the night. Phone: below. */}
        <AcrossPulls
          index={index}
          frame={frame}
          selectedPullId={pull.pullId}
          onSelectPull={ctx.onSelectPull}
          pulls={ctx.pulls}
          art={ctx.artFor(undefined)}
        />
      </div>
    </>
  );
}

export function PullHead({ pull, info }: { pull: ReviewPullSummary; info?: PullInfo }) {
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
  frame,
  selectedPullId,
  onSelectPull,
  pulls,
  art,
}: {
  index: ReviewIndex;
  frame: MapBounds;
  selectedPullId: number;
  onSelectPull: (pullId: number) => void;
  pulls: ReadonlyMap<number, PullInfo>;
  art: ReviewMapArt | undefined;
}) {
  const cards = useMemo(
    () =>
      index.pulls.flatMap((p) => {
        const w = indexWindow(p);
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
    [index],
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
