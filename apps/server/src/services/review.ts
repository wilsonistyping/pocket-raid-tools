import {
  bumpClusters,
  buildTracks,
  carryMarks,
  classifyEggLosses,
  closestApproach,
  dominantMapID,
  eggShieldMarks,
  eggStates,
  findEncounterGroup,
  groupBursts,
  linkEggPickups,
  markFromRow,
  phaseLabel,
  resolveWavesWindow,
  reviewBounds,
  reviewToolsFor,
  shieldMax,
  soakMark,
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
  ReviewPair,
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
 * Mythic Ula'tek review tools (docs/SPEC-ULATEK-REVIEW.md): the index and the `waves`, `eggLosses`
 * and `stageTwo` windows. All position logic is the pure code in @raid/core `positions.ts`; this
 * file only fetches and assembles.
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
 * Page caps. A filtered pull is one page in practice (about 1,500 rows), a 33 s waves window about
 * four, a 6 s bump window one, and pull 7's Stage Two about four (about 30,000 rows). Hitting a cap is never silent: the pull or window reports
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
      bumps: bumpClusters(rows, def).map((c) => ({
        n: c.n,
        t: c.firstAbs - fight.startTime,
        victims: c.victims,
        partnerDerived: c.victims.length < 2,
      })),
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

/** Everything a window builder needs, resolved once per request. */
interface WindowContext {
  code: string;
  fresh: boolean;
  maxPages: number;
  def: ReviewToolDef;
  fight: Fight;
  actors: ReadonlyMap<number, Actor>;
  /** The pull's index rows (a cache hit once the index has loaded). */
  anchors: { rows: WclEvent[]; complete: boolean };
}

/**
 * One review window. Bounds are resolved on the server from the pull's anchor rows (the index
 * query, normally a cache hit); the tracks come from one positioned query limited to the window.
 * `n` selects the bump cluster for `eggLosses` (absent means 0) and is ignored by the other tools.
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
  if (!isReviewToolKey(tool)) throw new ReviewUnavailableError(`Unknown review tool "${tool}"`);

  const meta = await getReportMeta(code, { fresh, hydratePlayerScope: false });
  const { group, def } = resolveReview(meta, encounterID, difficulty);
  if (!def.tools.includes(tool)) throw new ReviewNotImplementedError(tool);
  const fight = group.pulls.find((f) => f.id === pullId);
  if (!fight) throw new ReviewUnavailableError(`Pull ${pullId} is not a pull of this encounter`);

  const actors = new Map(meta.actors.map((a) => [a.id, a]));
  const ctx: WindowContext = {
    code,
    fresh,
    maxPages: opts.maxPages ?? REVIEW_WINDOW_MAX_PAGES,
    def,
    fight,
    actors,
    anchors: await loadPullRows(code, fight, def, actors, fresh, REVIEW_INDEX_MAX_PAGES),
  };
  if (tool === 'eggLosses') return eggLossesWindow(ctx, n ?? 0);
  if (tool === 'stageTwo') return stageTwoWindow(ctx);
  return wavesWindow(ctx);
}

// ---- Shared window pieces ----------------------------------------------------------------------

/** Player tracks from positioned rows, plus an empty track for every pull player never positioned. */
function playerTracks(rows: readonly WclEvent[], ctx: WindowContext, bucketMs?: number): ReviewTrack[] {
  const tracks = buildTracks(rows, {
    fightStart: ctx.fight.startTime,
    actors: ctx.actors,
    include: (actor) => actor?.type === 'Player',
    ...(bucketMs ? { bucketMs } : {}),
  });
  const tracked = new Set(tracks.map((t) => t.actorId));
  for (const id of ctx.fight.friendlyPlayers ?? []) {
    const actor = ctx.actors.get(id);
    if (tracked.has(id) || actor?.type !== 'Player') continue;
    const empty: ReviewTrack = { kind: 'player', actorId: id, name: actor.name, segments: [] };
    if (actor.subType) empty.class = actor.subType;
    tracks.push(empty);
  }
  return tracks.sort((a, b) => a.name.localeCompare(b.name) || a.actorId - b.actorId);
}

const between = (from: number, to: number) => (e: WclEvent) => e.timestamp >= from && e.timestamp <= to;

function waveHitMarks(ctx: WindowContext, keep: (e: WclEvent) => boolean): ReviewMark[] {
  return ctx.anchors.rows
    .filter((e) => e.type === 'damage' && e.abilityGameID === ctx.def.anchors.waveDamage && !e.tick && keep(e))
    .map((e) => markFromRow('waveHit', e, ctx.fight.startTime));
}

function deathMarks(ctx: WindowContext, keep: (e: WclEvent) => boolean, tracks: readonly ReviewTrack[]): ReviewMark[] {
  return ctx.anchors.rows
    .filter((e) => e.type === 'death' && ctx.actors.get(e.targetID ?? -1)?.type === 'Player' && keep(e))
    .map((e) => placeDeath(markFromRow('death', e, ctx.fight.startTime), tracks));
}

function castMarks(ctx: WindowContext, kind: 'emitterCast' | 'soak', keep: (e: WclEvent) => boolean): ReviewMark[] {
  const ability = kind === 'emitterCast' ? ctx.def.anchors.emitterCast : ctx.def.anchors.coilCast;
  return ctx.anchors.rows
    .filter((e) => e.type === 'cast' && e.abilityGameID === ability && keep(e))
    .map((e) =>
      kind === 'soak' ? soakMark(ctx.anchors.rows, ctx.def, e, ctx.fight.startTime) : markFromRow(kind, e, ctx.fight.startTime),
    );
}

/** Cause of the Shell loss of `actorId` at `tMs`, from the same classification the index lists. */
function lossCauses(ctx: WindowContext): (actorId: number, tMs: number) => string | undefined {
  const losses = pullEggLosses(ctx.anchors.rows, ctx.def, ctx.fight);
  return (actorId, tMs) => losses.find((l) => l.actorId === actorId && l.t === tMs)?.cause;
}

/**
 * Who carries a small egg: `shellOn` / `shellOff` for every Noxious Shell carry overlapping the
 * window, true start kept, `cause` on `shellOff`. The one helper every window uses.
 */
function shellMarks(ctx: WindowContext, startAbs: number, endAbs: number): ReviewMark[] {
  return carryMarks(
    ctx.anchors.rows,
    ctx.def.anchors.shell,
    { startAbs, endAbs, fightStart: ctx.fight.startTime, fightEnd: ctx.fight.endTime },
    lossCauses(ctx),
  );
}

const mapField = (rows: readonly WclEvent[]): { mapID?: number } => {
  const mapID = dominantMapID(rows);
  return mapID == null ? {} : { mapID };
};

const byTime = (x: ReviewMark, y: ReviewMark) => x.t - y.t;

/** The measured wave-front model, the same object on every window (labelled derived). */
const waveModelField = (ctx: WindowContext): Pick<ReviewWindow, 'waveModel'> =>
  ctx.def.waveModel ? { waveModel: { ...ctx.def.waveModel, derived: true } } : {};

// ---- waves -------------------------------------------------------------------------------------

async function wavesWindow(ctx: WindowContext): Promise<ReviewWindow> {
  const { fight } = ctx;
  const { win } = analyseWaves(ctx.anchors.rows, ctx.def, fight);
  if (!win) throw new ReviewUnavailableError(`Pull ${fight.id} never reached the waves window`);

  const positioned = await fetchReviewEvents(ctx.code, fight.id, win.startAbs, win.endAbs, null, ctx.fresh, ctx.maxPages);
  const t0 = fight.startTime;
  const inWindow = between(win.startAbs, win.endAbs);
  const tracks = playerTracks(positioned.rows, ctx);

  const marks: ReviewMark[] = [
    ...shellMarks(ctx, win.startAbs, win.endAbs),
    ...anchorMarks(ctx.anchors.rows.filter(inWindow), ctx.def, t0),
    ...win.bursts.flatMap((b) => emitterMarks(b, t0)),
    ...win.coils.map((e) => soakMark(ctx.anchors.rows, ctx.def, e, t0)),
    ...waveHitMarks(ctx, inWindow),
    ...deathMarks(ctx, inWindow, tracks),
  ].sort(byTime);

  return {
    tool: 'waves',
    pullId: fight.id,
    startMs: win.startAbs - t0,
    endMs: win.endAbs - t0,
    complete: win.complete && positioned.complete && ctx.anchors.complete,
    bounds: reviewBounds(tracks, marks),
    tracks,
    marks,
    ...mapField(positioned.rows),
    ...waveModelField(ctx),
  };
}

// ---- eggLosses ---------------------------------------------------------------------------------

/** Spec Tool 1: the window is 5 s before the first Splash of the cluster to 1 s after the last. */
const BUMP_LEAD_MS = 5000;
const BUMP_TAIL_MS = 1000;
/** Emitter and Coil casts this long before the window start are drawn too (the usual cause). */
const BUMP_CONTEXT_MS = 12_000;

async function eggLossesWindow(ctx: WindowContext, n: number): Promise<ReviewWindow> {
  const { fight, def } = ctx;
  const cluster = bumpClusters(ctx.anchors.rows, def)[n];
  if (!cluster) throw new ReviewUnavailableError(`Pull ${fight.id} has no bump ${n}`);

  const wantStart = cluster.firstAbs - BUMP_LEAD_MS;
  const wantEnd = cluster.lastAbs + BUMP_TAIL_MS;
  const startAbs = Math.max(fight.startTime, wantStart);
  const endAbs = Math.min(fight.endTime, wantEnd);
  const positioned = await fetchReviewEvents(ctx.code, fight.id, startAbs, endAbs, null, ctx.fresh, ctx.maxPages);

  const t0 = fight.startTime;
  const inWindow = between(startAbs, endAbs);
  const withContext = between(startAbs - BUMP_CONTEXT_MS, endAbs);
  const tracks = playerTracks(positioned.rows, ctx);
  const a = def.anchors;

  const marks: ReviewMark[] = [
    ...shellMarks(ctx, startAbs, endAbs),
    ...ctx.anchors.rows
      .filter((e) => e.type === 'damage' && e.abilityGameID === a.splash && !e.tick && inWindow(e))
      .map((e) => markFromRow('bump', e, t0)),
    ...waveHitMarks(ctx, inWindow),
    ...deathMarks(ctx, inWindow, tracks),
    ...castMarks(ctx, 'emitterCast', withContext),
    ...castMarks(ctx, 'soak', withContext),
    ...anchorMarks(ctx.anchors.rows.filter(inWindow), def, t0),
  ].sort(byTime);

  // Closest approach for each victim pair, from the window start to the cluster's last Splash row;
  // a lone victim is paired with its guessed partner.
  const pairIds: Array<[number, number]> = [];
  const v = cluster.victims;
  for (let i = 0; i < v.length; i++) for (let j = i + 1; j < v.length; j++) pairIds.push([v[i]!, v[j]!]);
  if (v.length === 1) {
    const firstMs = cluster.firstAbs - t0;
    const loss = pullEggLosses(ctx.anchors.rows, def, fight).find(
      (l) => l.actorId === v[0] && l.partnerId != null && Math.abs(l.t - firstMs) <= def.timing.lossWindowMs,
    );
    if (loss) pairIds.push([v[0]!, loss.partnerId!]);
  }
  const pairs: ReviewPair[] = [];
  for (const [ia, ib] of pairIds) {
    const ta = tracks.find((t) => t.actorId === ia);
    const tb = tracks.find((t) => t.actorId === ib);
    // Up to the last Splash row: the contact comes before it (spec Tool 1), and the pair often stays
    // close after it (pull 5: 0.10 yd 0.6 s after the Splash, against 1.1 yd before it).
    const c = ta && tb ? closestApproach(ta, tb, startAbs - t0, cluster.lastAbs - t0) : undefined;
    if (!c) continue;
    pairs.push({
      a: ia,
      b: ib,
      t: Math.round(c.t),
      yards: Math.round(c.yards * 100) / 100,
      staleMs: Math.round(c.staleMs),
      derived: true,
    });
  }

  return {
    tool: 'eggLosses',
    pullId: fight.id,
    startMs: startAbs - t0,
    endMs: endAbs - t0,
    complete: startAbs === wantStart && endAbs === wantEnd && positioned.complete && ctx.anchors.complete,
    bounds: reviewBounds(tracks, marks),
    tracks,
    marks,
    ...mapField(positioned.rows),
    ...waveModelField(ctx),
    pairs,
  };
}

// ---- stageTwo ----------------------------------------------------------------------------------

/** Player tracks keep at most one sample per this many ms (4 per second). */
const STAGE_TWO_PLAYER_BUCKET_MS = 250;
/** Egg tracks and egg shield marks keep at most one per this many ms. */
const STAGE_TWO_EGG_BUCKET_MS = 500;
/** Linking a pickup to an egg (findings: carriers sat 0.6 to 4.1 yd from the egg). */
const EGG_LINK = { maxYards: 6, maxSampleAgeMs: 500 };

/**
 * The Stage Two filter. Fetching every positioned row of Stage Two costs about 16 points per pull,
 * so this asks only for rows that position players often enough (heals, player casts, damage taken:
 * about 7 per second), the Doomscale Shell carries, and the egg rows (damage on an egg positions it;
 * Hardened `absorbed` rows give its shield).
 *
 * Eggs are selected by NAME, taken from the report's masterData for the registry's egg gameIDs:
 * probed live 2026-11-23 on pull 7, `target.id in (...)`, `target.id = 25` and `target.gameID = ...`
 * all returned no rows, while `target.name = "..."` returned exactly the dump's egg rows (2,179
 * damage, 837 absorbed in 10 s). The text is stable per report, so it is a stable cache key.
 */
export function stageTwoFilter(def: ReviewToolDef, eggNames: readonly string[]): string {
  const a = def.anchors;
  const parts = [
    '(type = "heal")',
    '(type = "cast" and source.type = "player")',
    '(type = "damage" and target.type = "player")',
    `(ability.id = ${a.doomscaleShell})`,
  ];
  const names = [...new Set(eggNames)].filter((n) => n && !n.includes('"')).sort();
  if (names.length) {
    const byName = names.map((n) => `target.name = "${n}"`).join(' or ');
    parts.push(`((${byName}) and (type = "damage" or ability.id = ${a.hardened}))`);
  }
  return parts.join(' or ');
}

async function stageTwoWindow(ctx: WindowContext): Promise<ReviewWindow> {
  const { fight, def, actors } = ctx;
  const a = def.anchors;
  const range = phaseRange(fight, a.stageTwoPhaseId);
  if (!range) throw new ReviewUnavailableError(`Pull ${fight.id} never reached Stage Two`);
  const [startAbs, endAbs] = range;
  const t0 = fight.startTime;

  const eggNames = [...actors.values()].filter((x) => x.gameID != null && a.eggNpcs.includes(x.gameID)).map((x) => x.name);
  const fetched = await fetchReviewEvents(ctx.code, fight.id, startAbs, endAbs, stageTwoFilter(def, eggNames), ctx.fresh, ctx.maxPages);
  const inWindow = between(startAbs, endAbs);
  // The filter returns no death rows; the index's deaths break the tracks at a death.
  const deaths = ctx.anchors.rows.filter((e) => e.type === 'death' && inWindow(e));
  const rows = [...fetched.rows, ...deaths];

  const players = playerTracks(rows, ctx, STAGE_TWO_PLAYER_BUCKET_MS);
  const eggTracks = buildTracks(rows, {
    fightStart: t0,
    actors,
    include: (actor) => actor?.gameID != null && a.eggNpcs.includes(actor.gameID),
    bucketMs: STAGE_TWO_EGG_BUCKET_MS,
  }).sort((x, y) => (x.gameID ?? 0) - (y.gameID ?? 0) || (x.instance ?? 0) - (y.instance ?? 0));

  const eggs = eggStates(fetched.rows, a.eggNpcs, a.hardened, actors);
  const max = shieldMax(eggs);

  // Small-egg carries; pickups inside Stage Two are linked to an egg by proximity (derived).
  const noxious = shellMarks(ctx, startAbs, endAbs);
  const pickups = noxious.filter((m) => m.kind === 'shellOn' && m.t >= startAbs - t0);
  const links = linkEggPickups(
    pickups.map((m) => ({ t: m.t, actorId: m.actorId! })),
    eggs,
    players,
    t0,
    EGG_LINK,
  );
  pickups.forEach((m, i) => {
    const link = links[i];
    if (!link) return;
    m.eggGameID = link.gameID;
    m.eggInstance = link.instance;
    m.derived = true;
  });

  const marks: ReviewMark[] = [
    ...noxious,
    ...carryMarks(fetched.rows, a.doomscaleShell, { startAbs, endAbs, fightStart: t0, fightEnd: fight.endTime }),
    ...eggShieldMarks(eggs, a.hardened, { startAbs, endAbs, fightStart: t0 }, STAGE_TWO_EGG_BUCKET_MS, max),
    ...deathMarks(ctx, inWindow, players),
    ...castMarks(ctx, 'emitterCast', inWindow),
    ...waveHitMarks(ctx, inWindow),
  ].sort(byTime);

  const tracks = [...players, ...eggTracks];
  return {
    tool: 'stageTwo',
    pullId: fight.id,
    startMs: startAbs - t0,
    endMs: endAbs - t0,
    // A pull that ends in Stage Two ends inside the window.
    complete: endAbs < fight.endTime && fetched.complete && ctx.anchors.complete,
    bounds: reviewBounds(tracks, marks),
    tracks,
    marks,
    ...mapField(fetched.rows),
    ...waveModelField(ctx),
  };
}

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
