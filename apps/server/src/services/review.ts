import {
  carryMarks,
  buildTracks,
  classifyEggLosses,
  dominantMapID,
  findEncounterGroup,
  groupBursts,
  markFromRow,
  phaseLabel,
  resolveWavesWindow,
  reviewBounds,
  reviewToolsFor,
  TRACK_GAP_MS,
  waveLayout,
} from '@raid/core';
import type {
  Actor,
  EncounterGroup,
  Fight,
  ReportMeta,
  ReviewIndex,
  ReviewMark,
  ReviewPullSummary,
  ReviewToolDef,
  ReviewToolKey,
  ReviewTrack,
  ReviewWindow,
  WclEvent,
} from '@raid/core';
import { wclRequest } from '../wcl/client.js';
import { REVIEW_EVENTS_QUERY } from '../wcl/queries.js';
import { getReportMeta } from './report.js';

/**
 * Mythic Ula'tek review tools (docs/SPEC-ULATEK-REVIEW.md), slice 1: the index and the `waves`
 * window. All position logic is the pure code in @raid/core `positions.ts`; this file only fetches.
 */

/** The encounter, difficulty, pull or window has no review data. Mapped to 404. */
export class ReviewUnavailableError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'ReviewUnavailableError';
  }
}

/** A known review tool whose window is not built yet. Mapped to 404. */
export class ReviewNotImplementedError extends Error {
  constructor(tool: string) {
    super(`Review tool "${tool}" is not available yet`);
    this.name = 'ReviewNotImplementedError';
  }
}

const TOOL_KEYS: readonly ReviewToolKey[] = ['eggLosses', 'waves', 'stageTwo'];
export const isReviewToolKey = (s: string): s is ReviewToolKey => (TOOL_KEYS as readonly string[]).includes(s);

/**
 * Page caps. A filtered pull is one page in practice (about 1,500 rows) and a 25 s window about
 * three (about 24,000 rows). Hitting a cap is never silent: the pull or window reports
 * `complete: false`.
 */
export const REVIEW_INDEX_MAX_PAGES = 10;
export const REVIEW_WINDOW_MAX_PAGES = 10;

export interface ReviewFetchOptions {
  /** Override the page cap (tests). */
  maxPages?: number;
}

interface ReviewEventsResult {
  reportData: {
    report: { events: { data: WclEvent[]; nextPageTimestamp: number | null } | null } | null;
  };
}

/** Follow pagination up to `maxPages`. `complete` is false when the cap stopped it early. */
async function fetchReviewEvents(
  code: string,
  fightId: number,
  start: number,
  end: number,
  filter: string | null,
  fresh: boolean,
  maxPages: number,
): Promise<{ rows: WclEvent[]; complete: boolean }> {
  const rows: WclEvent[] = [];
  let cursor = start;
  for (let page = 0; page < maxPages; page++) {
    const res = await wclRequest<ReviewEventsResult>(
      REVIEW_EVENTS_QUERY,
      { code, start: cursor, end, fightIDs: [fightId], filter },
      { refresh: fresh },
    );
    const events = res.reportData.report?.events;
    if (!events) throw new Error(`Report not found or not accessible: ${code}`);
    rows.push(...events.data);
    if (events.nextPageTimestamp == null) return { rows, complete: true };
    cursor = events.nextPageTimestamp;
  }
  return { rows, complete: false };
}

/**
 * The index filter: every anchor ability of the encounter, plus deaths (a death row's
 * `abilityGameID` is 0, so it needs its own branch). Built from the registry, so it is stable text
 * and therefore a stable cache key.
 */
export function reviewIndexFilter(def: ReviewToolDef): string {
  const a = def.anchors;
  const ids = [
    a.emitterCast,
    ...a.waveCasts,
    a.coilSetup,
    a.coilCast,
    ...a.bossCasts,
    ...a.tailCasts,
    a.shell,
    a.shellTick,
    a.splash,
    a.yolk,
    a.waveDamage,
    a.soulConstrictor,
    a.coilDamage,
  ];
  return `(ability.id in (${[...new Set(ids)].join(', ')})) or (type = "death")`;
}

function resolveReview(
  meta: ReportMeta,
  encounterID: number,
  difficulty: number | undefined,
): { group: EncounterGroup; def: ReviewToolDef } {
  const group = findEncounterGroup(meta.encounters, encounterID, difficulty);
  const def = group ? reviewToolsFor(group.encounterID, group.difficulty) : undefined;
  if (!group || !def) {
    throw new ReviewUnavailableError(`No review tools for encounter ${encounterID} at this difficulty`);
  }
  return { group, def };
}

/**
 * A pull's anchor rows, with positions. Rows whose ability belongs to the emitter, the Coil, the
 * boss or the tail but whose caster is another unit are dropped: each NPC is identified by gameID
 * (the emitter and the tail share a name).
 */
async function loadPullRows(
  code: string,
  fight: Fight,
  def: ReviewToolDef,
  actors: ReadonlyMap<number, Actor>,
  fresh: boolean,
  maxPages: number,
): Promise<{ rows: WclEvent[]; complete: boolean }> {
  const { rows, complete } = await fetchReviewEvents(
    code,
    fight.id,
    fight.startTime,
    fight.endTime,
    reviewIndexFilter(def),
    fresh,
    maxPages,
  );
  const a = def.anchors;
  const casterIs = (e: WclEvent, gameID: number) => actors.get(e.sourceID ?? -1)?.gameID === gameID;
  const kept = rows.filter((e) => {
    if (e.abilityGameID === a.emitterCast) return casterIs(e, a.emitterNpc);
    if (e.abilityGameID === a.coilCast) return casterIs(e, a.coilNpc);
    if (a.bossCasts.includes(e.abilityGameID ?? -1)) return casterIs(e, a.bossNpc);
    if (a.tailCasts.includes(e.abilityGameID ?? -1)) return casterIs(e, a.tailNpc);
    return true;
  });
  kept.sort((x, y) => x.timestamp - y.timestamp);
  return { rows: kept, complete };
}

/** Phase transitions after the pull start, named by the report's own phase names when it has them. */
function pullPhases(meta: ReportMeta, encounterID: number, fight: Fight): ReviewPullSummary['phases'] {
  return (fight.phaseTransitions ?? [])
    .filter((pt) => pt.startTime > fight.startTime)
    .map((pt) => ({
      id: pt.id,
      name: meta.phaseNames?.[encounterID]?.[pt.id] ?? phaseLabel(encounterID, pt.id),
      offsetMs: pt.startTime - fight.startTime,
    }));
}

/** Absolute [start, end) of the first span of `phaseId` in a pull. */
function phaseRange(fight: Fight, phaseId: number): [number, number] | undefined {
  const pts = [...(fight.phaseTransitions ?? [])].sort((a, b) => a.startTime - b.startTime);
  const i = pts.findIndex((pt) => pt.id === phaseId);
  if (i < 0) return undefined;
  return [pts[i]!.startTime, pts[i + 1]?.startTime ?? fight.endTime];
}

const emitterMarks = (burst: readonly WclEvent[], fightStart: number): ReviewMark[] =>
  burst.map((e) => markFromRow('emitterCast', e, fightStart));

/** Every boss (`bossCast`) and tail (`tailCast`) `cast` row of the pull, in time order. */
function anchorMarks(rows: readonly WclEvent[], def: ReviewToolDef, fightStart: number): ReviewMark[] {
  const a = def.anchors;
  const marks: ReviewMark[] = [];
  for (const e of rows) {
    if (e.type !== 'cast') continue;
    const id = e.abilityGameID ?? -1;
    if (a.bossCasts.includes(id)) marks.push(markFromRow('bossCast', e, fightStart));
    else if (a.tailCasts.includes(id)) marks.push(markFromRow('tailCast', e, fightStart));
  }
  return marks;
}

/**
 * The waves analysis of one pull, shared by the index and the `waves` window so their bounds cannot
 * drift: bursts numbered from 1 at the pull start (Stage One's are 1..8; later bursts keep
 * counting), the resolved waves window, and the layout letter from geometry (burst 4 against
 * bursts 2 and 3, see `waveLayout`).
 */
function analyseWaves(
  rows: readonly WclEvent[],
  def: ReviewToolDef,
  fight: Fight,
): { bursts: WclEvent[][]; win: ReturnType<typeof resolveWavesWindow>; layout: string } {
  const casts = rows.filter((e) => e.type === 'cast' && e.abilityGameID === def.anchors.emitterCast);
  const bursts = groupBursts(casts, def.timing.burstGapMs);
  const win = resolveWavesWindow(rows, def, fight);
  const burst4 = win?.bursts[0];
  const reference = bursts.slice(1, 3).filter((b) => !win || b[0]!.timestamp < win.startAbs);
  const layout =
    burst4 && reference.length === 2
      ? waveLayout(
          reference.flat().map((e) => markFromRow('emitterCast', e, fight.startTime)),
          emitterMarks(burst4, fight.startTime),
        )
      : '';
  return { bursts, win, layout };
}

/** A pull's egg losses: the index list, and the causes on the windows' `shellOff` marks. */
const pullEggLosses = (rows: readonly WclEvent[], def: ReviewToolDef, fight: Fight) =>
  classifyEggLosses(rows, def, {
    fightStart: fight.startTime,
    fightEnd: fight.endTime,
    handInRange: phaseRange(fight, def.anchors.handInPhaseId),
  });

/**
 * The review index: per Mythic pull, phases, egg losses and wave bursts with a computed layout.
 * One filtered, positioned query per pull.
 */
export async function getReviewIndex(
  code: string,
  encounterID: number,
  difficulty: number | undefined,
  fresh: boolean,
  opts: ReviewFetchOptions = {},
): Promise<ReviewIndex> {
  const meta = await getReportMeta(code, { fresh, hydratePlayerScope: false });
  const { group, def } = resolveReview(meta, encounterID, difficulty);
  const actors = new Map(meta.actors.map((a) => [a.id, a]));
  const maxPages = opts.maxPages ?? REVIEW_INDEX_MAX_PAGES;

  const loaded = await Promise.all(
    group.pulls.map(async (fight) => ({ fight, ...(await loadPullRows(code, fight, def, actors, fresh, maxPages)) })),
  );

  const pulls = loaded.map(({ fight, rows, complete }): ReviewPullSummary => {
    const { bursts, win, layout } = analyseWaves(rows, def, fight);
    const wavesWindow = win
      ? {
          startMs: win.startAbs - fight.startTime,
          endMs: win.endAbs - fight.startTime,
          // Window bursts are built from the same row objects, so a burst is found by its first cast.
          burstIndexes: win.bursts.map((b) => bursts.findIndex((x) => x[0] === b[0]) + 1).filter((i) => i > 0),
        }
      : undefined;

    return {
      pullId: fight.id,
      kill: fight.kill === true,
      durationMs: fight.endTime - fight.startTime,
      phases: pullPhases(meta, group.encounterID, fight),
      eggLosses: pullEggLosses(rows, def, fight),
      waveBursts: bursts.map((b, i) => ({
        index: i + 1,
        t: b[0]!.timestamp - fight.startTime,
        layout,
        casts: emitterMarks(b, fight.startTime),
      })),
      anchors: anchorMarks(rows, def, fight.startTime),
      ...(wavesWindow ? { wavesWindow } : {}),
      complete,
    };
  });

  return { encounterID: group.encounterID, tools: [...def.tools], pulls };
}

/**
 * One review window. Only `waves` exists in slice 1. Bounds come from the pull's anchor rows (the
 * index query, normally a cache hit); the tracks come from one unfiltered positioned query limited
 * to the window. `n` selects an incident and is unused by `waves`.
 */
export async function getReviewWindow(
  code: string,
  encounterID: number,
  pullId: number,
  tool: string,
  n: number | undefined,
  difficulty: number | undefined,
  fresh: boolean,
  opts: ReviewFetchOptions = {},
): Promise<ReviewWindow> {
  void n;
  if (!isReviewToolKey(tool)) throw new ReviewUnavailableError(`Unknown review tool "${tool}"`);
  if (tool !== 'waves') throw new ReviewNotImplementedError(tool);

  const meta = await getReportMeta(code, { fresh, hydratePlayerScope: false });
  const { group, def } = resolveReview(meta, encounterID, difficulty);
  if (!def.tools.includes(tool)) throw new ReviewNotImplementedError(tool);
  const fight = group.pulls.find((f) => f.id === pullId);
  if (!fight) throw new ReviewUnavailableError(`Pull ${pullId} is not a pull of this encounter`);

  const actors = new Map(meta.actors.map((a) => [a.id, a]));
  const maxPages = opts.maxPages ?? REVIEW_WINDOW_MAX_PAGES;
  const anchors = await loadPullRows(code, fight, def, actors, fresh, REVIEW_INDEX_MAX_PAGES);
  const { win } = analyseWaves(anchors.rows, def, fight);
  if (!win) throw new ReviewUnavailableError(`Pull ${pullId} never reached the waves window`);

  const positioned = await fetchReviewEvents(code, fight.id, win.startAbs, win.endAbs, null, fresh, maxPages);

  const t0 = fight.startTime;
  const inWindow = (e: WclEvent) => e.timestamp >= win.startAbs && e.timestamp <= win.endAbs;
  const isPlayer = (id: number | undefined) => id != null && actors.get(id)?.type === 'Player';

  const tracks = buildTracks(positioned.rows, {
    fightStart: t0,
    actors,
    include: (actor) => actor?.type === 'Player',
  });
  // Players present in the pull but never positioned in the window still get an (empty) track.
  const tracked = new Set(tracks.map((t) => t.actorId));
  for (const id of fight.friendlyPlayers ?? []) {
    const actor = actors.get(id);
    if (tracked.has(id) || actor?.type !== 'Player') continue;
    const empty: ReviewTrack = { kind: 'player', actorId: id, name: actor.name, segments: [] };
    if (actor.subType) empty.class = actor.subType;
    tracks.push(empty);
  }
  tracks.sort((a, b) => a.name.localeCompare(b.name) || a.actorId - b.actorId);

  const a = def.anchors;
  const marks: ReviewMark[] = [
    // Who carries an egg: every Noxious Shell carry overlapping the window (true start kept).
    ...carryMarks(
      anchors.rows,
      a.shell,
      { startAbs: win.startAbs, endAbs: win.endAbs, fightStart: t0, fightEnd: fight.endTime },
      lossCauses(anchors.rows, def, fight),
    ),
    ...anchorMarks(anchors.rows.filter(inWindow), def, t0),
    ...win.bursts.flatMap((b) => emitterMarks(b, t0)),
    ...win.coils.map((e) => markFromRow('soak', e, t0)),
    ...anchors.rows
      .filter((e) => e.type === 'damage' && e.abilityGameID === a.waveDamage && !e.tick && inWindow(e))
      .map((e) => markFromRow('waveHit', e, t0)),
    ...anchors.rows
      .filter((e) => e.type === 'death' && isPlayer(e.targetID) && inWindow(e))
      .map((e) => placeDeath(markFromRow('death', e, t0), tracks)),
  ].sort((x, y) => x.t - y.t);

  return {
    tool,
    pullId: fight.id,
    startMs: win.startAbs - t0,
    endMs: win.endAbs - t0,
    complete: win.complete && positioned.complete && anchors.complete,
    bounds: reviewBounds(tracks, marks),
    tracks,
    marks,
    ...mapField(positioned.rows),
    ...(def.waveModel ? { waveModel: { ...def.waveModel, derived: true as const } } : {}),
  };
}

/**
 * Cause of the Shell loss of `actorId` at `tMs`, from the same classification the index lists, for
 * the `cause` on `shellOff` marks.
 */
function lossCauses(rows: readonly WclEvent[], def: ReviewToolDef, fight: Fight): (actorId: number, tMs: number) => string | undefined {
  const losses = pullEggLosses(rows, def, fight);
  return (actorId, tMs) => losses.find((l) => l.actorId === actorId && l.t === tMs)?.cause;
}

const mapField = (rows: readonly WclEvent[]): { mapID?: number } => {
  const mapID = dominantMapID(rows);
  return mapID == null ? {} : { mapID };
};

/** A death row has no position: place it at the player's last sample, if one is recent enough. */
function placeDeath(mark: ReviewMark, tracks: readonly ReviewTrack[]): ReviewMark {
  const track = tracks.find((t) => t.actorId === mark.actorId);
  let last: { t: number; x: number; y: number } | undefined;
  for (const seg of track?.segments ?? []) {
    for (const s of seg) if (s.t <= mark.t && (!last || s.t > last.t)) last = s;
  }
  if (last && mark.t - last.t <= TRACK_GAP_MS) return { ...mark, x: last.x, y: last.y };
  return mark;
}
