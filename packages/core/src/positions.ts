import type {
  Actor,
  ReviewEggLoss,
  ReviewLossCause,
  ReviewMark,
  ReviewMarkKind,
  ReviewPair,
  ReviewSample,
  ReviewTrack,
  WclEvent,
} from './types.js';
import type { ReviewToolDef } from './reviewTools.js';

/**
 * Pure position normalizer and classifiers for the review tools (docs/SPEC-ULATEK-REVIEW.md).
 *
 * What the log carries (verified, findings "Data completeness" and "Claim 4"):
 *  - Position and health exist only on rows fetched with `includeResources: true`, and belong to ONE
 *    unit per row: `resourceActor: 1` is the source, `2` the target. Rows without it give no sample.
 *  - Units are 1/100 yard. Heading is `-facing / 100` radians, read as atan2(dy, dx). It is passed
 *    through unwrapped (raw facing spans -786 to -158, so headings run about 1.58 to 7.86).
 *  - One NPC spans several actor ids, so NPCs are keyed by (gameID, instance), never by actor id.
 *
 * Nothing here interpolates: a track is the samples the log holds, broken where it cannot be
 * trusted to be continuous.
 */

export const UNITS_PER_YARD = 100;
/** A track breaks when two samples of one unit are further apart than this. */
export const TRACK_GAP_MS = 2000;

export const toYards = (units: number): number => units / UNITS_PER_YARD;
export const headingFromFacing = (facing: number): number => -facing / 100;

const num = (v: unknown): number | undefined => (typeof v === 'number' && Number.isFinite(v) ? v : undefined);

/** The unit whose position and health a row carries, or undefined when it carries none. */
export interface ResourceUnit {
  actorId: number;
  /** WCL omits the instance on players and single-instance units. */
  instance?: number;
}

export function resourceUnit(e: WclEvent): ResourceUnit | undefined {
  const ra = e.resourceActor;
  let actorId: number | undefined;
  let instance: number | undefined;
  if (ra === 1) {
    actorId = num(e.sourceID);
    instance = num(e.sourceInstance);
  } else if (ra === 2) {
    actorId = num(e.targetID);
    instance = num(e.targetInstance);
  } else {
    return undefined;
  }
  if (actorId == null || actorId < 0) return undefined;
  return instance == null ? { actorId } : { actorId, instance };
}

/**
 * Identity of a unit across actor ids. Players and pets are their actor id. NPCs are their gameID
 * plus instance, because WCL splits one NPC over several actor ids (findings: Blightscale Spawn
 * 265644 is actors 55 and 56).
 */
export function unitKey(actorId: number, instance: number | undefined, actors: ReadonlyMap<number, Actor>): string {
  const actor = actors.get(actorId);
  if (actor && actor.type !== 'Player' && actor.type !== 'Pet' && actor.gameID != null) {
    return `n:${actor.gameID}:${instance ?? 1}`;
  }
  return `a:${actorId}`;
}

/** The positioned sample a row carries, in yards and ms from pull start, or undefined. */
export function rowSample(e: WclEvent, fightStart: number): (ReviewSample & { mapID?: number }) | undefined {
  if (!resourceUnit(e)) return undefined;
  const x = num(e.x);
  const y = num(e.y);
  if (x == null || y == null) return undefined;
  const s: ReviewSample & { mapID?: number } = { t: e.timestamp - fightStart, x: toYards(x), y: toYards(y) };
  const hp = num(e.hitPoints);
  const maxHp = num(e.maxHitPoints);
  if (hp != null) s.hp = hp;
  if (maxHp != null) s.maxHp = maxHp;
  const mapID = num(e.mapID);
  if (mapID != null) s.mapID = mapID;
  return s;
}

export interface BuildTracksOptions {
  fightStart: number;
  actors: ReadonlyMap<number, Actor>;
  /** Which units get a track. Called with the actor behind the unit's first sample. */
  include: (actor: Actor | undefined, unit: ResourceUnit) => boolean;
  gapMs?: number;
  /**
   * Thin to the FIRST sample in each `bucketMs` bucket of pull time, per unit. Samples are kept as
   * logged, never moved or synthesized. Omitted: every sample is kept.
   */
  bucketMs?: number;
}

/**
 * Tracks from every positioned row. A segment breaks at a gap over `gapMs`, at the unit's death
 * (a `death` row naming it as target between two samples) and at a mapID change. Samples sharing a
 * timestamp keep the first. Nothing is interpolated.
 */
export function buildTracks(rows: readonly WclEvent[], opts: BuildTracksOptions): ReviewTrack[] {
  const gapMs = opts.gapMs ?? TRACK_GAP_MS;
  interface Acc {
    actorId: number;
    instance?: number;
    actor?: Actor;
    samples: Array<ReviewSample & { mapID?: number }>;
  }
  const byKey = new Map<string, Acc>();
  const excluded = new Set<string>();
  const deathsByKey = new Map<string, number[]>();

  for (const e of rows) {
    if (e.type === 'death') {
      const id = num(e.targetID);
      if (id != null && id >= 0) {
        const key = unitKey(id, num(e.targetInstance), opts.actors);
        const list = deathsByKey.get(key) ?? [];
        list.push(e.timestamp - opts.fightStart);
        deathsByKey.set(key, list);
      }
      continue;
    }
    const unit = resourceUnit(e);
    if (!unit) continue;
    const sample = rowSample(e, opts.fightStart);
    if (!sample) continue;
    const key = unitKey(unit.actorId, unit.instance, opts.actors);
    if (excluded.has(key)) continue;
    let acc = byKey.get(key);
    if (!acc) {
      const actor = opts.actors.get(unit.actorId);
      if (!opts.include(actor, unit)) {
        excluded.add(key);
        continue;
      }
      acc = { actorId: unit.actorId, instance: unit.instance, actor, samples: [] };
      byKey.set(key, acc);
    }
    acc.samples.push(sample);
  }

  const tracks: ReviewTrack[] = [];
  for (const [key, acc] of byKey) {
    const samples = [...acc.samples].sort((a, b) => a.t - b.t);
    const deaths = (deathsByKey.get(key) ?? []).sort((a, b) => a - b);
    const segments: ReviewSample[][] = [];
    let current: ReviewSample[] = [];
    let prev: (ReviewSample & { mapID?: number }) | undefined;
    for (const s of samples) {
      if (prev && s.t === prev.t) continue;
      if (opts.bucketMs && prev && Math.floor(s.t / opts.bucketMs) === Math.floor(prev.t / opts.bucketMs)) continue;
      const brk =
        prev != null &&
        (s.t - prev.t > gapMs ||
          (s.mapID != null && prev.mapID != null && s.mapID !== prev.mapID) ||
          deaths.some((d) => d >= prev!.t && d < s.t));
      if (brk && current.length) {
        segments.push(current);
        current = [];
      }
      const { mapID: _mapID, ...plain } = s;
      current.push(plain);
      prev = s;
    }
    if (current.length) segments.push(current);

    const actor = acc.actor;
    const isPlayer = actor?.type === 'Player';
    const track: ReviewTrack = {
      kind: isPlayer ? 'player' : 'npc',
      actorId: acc.actorId,
      name: actor?.name ?? `Unit ${acc.actorId}`,
      segments,
    };
    if (isPlayer) {
      if (actor?.subType) track.class = actor.subType;
    } else {
      if (acc.instance != null) track.instance = acc.instance;
      if (actor?.gameID != null) track.gameID = actor.gameID;
    }
    tracks.push(track);
  }
  return tracks;
}

/** Yard bounds over tracks and positioned marks. All zero when nothing is positioned. */
export function reviewBounds(
  tracks: readonly ReviewTrack[],
  marks: readonly ReviewMark[],
): { minX: number; maxX: number; minY: number; maxY: number } {
  let minX = Infinity;
  let maxX = -Infinity;
  let minY = Infinity;
  let maxY = -Infinity;
  const add = (x: number, y: number) => {
    if (x < minX) minX = x;
    if (x > maxX) maxX = x;
    if (y < minY) minY = y;
    if (y > maxY) maxY = y;
  };
  for (const t of tracks) for (const seg of t.segments) for (const s of seg) add(s.x, s.y);
  for (const m of marks) if (m.x != null && m.y != null) add(m.x, m.y);
  if (minX === Infinity) return { minX: 0, maxX: 0, minY: 0, maxY: 0 };
  return { minX, maxX, minY, maxY };
}

/** The most common `mapID` over positioned rows (ties: the lowest id), or undefined when none. */
export function dominantMapID(rows: readonly WclEvent[]): number | undefined {
  const counts = new Map<number, number>();
  for (const e of rows) {
    if (!resourceUnit(e)) continue;
    const id = num(e.mapID);
    if (id != null) counts.set(id, (counts.get(id) ?? 0) + 1);
  }
  let best: [number, number] | undefined;
  for (const [id, c] of counts) if (!best || c > best[1] || (c === best[1] && id < best[0])) best = [id, c];
  return best?.[0];
}

// ---- Marks ------------------------------------------------------------------------------------

/** Mark kinds that name the caster of a `cast` row. */
const CASTER_MARKS: ReadonlySet<ReviewMarkKind> = new Set(['emitterCast', 'soak', 'bossCast', 'tailCast']);
/** Mark kinds that carry the caster's facing as `heading`. */
const HEADING_MARKS: ReadonlySet<ReviewMarkKind> = new Set(['emitterCast', 'bossCast', 'tailCast']);

/**
 * A mark for one row. It names the caster for cast marks (`emitterCast`, `soak`, `bossCast`,
 * `tailCast`), otherwise the target (the unit hit, the unit that died). It is positioned only when
 * the row's resource unit is that same unit, so a damage row never places a hit at the attacker.
 * `heading` is set for emitter, boss and tail casts.
 */
export function markFromRow(kind: ReviewMarkKind, e: WclEvent, fightStart: number): ReviewMark {
  const unit = resourceUnit(e);
  const mark: ReviewMark = { kind, t: e.timestamp - fightStart, abilityId: num(e.abilityGameID) ?? 0 };
  const byCaster = CASTER_MARKS.has(kind);
  const actorId = byCaster ? num(e.sourceID) : num(e.targetID);
  const instance = byCaster ? num(e.sourceInstance) : num(e.targetInstance);
  if (actorId != null && actorId >= 0) mark.actorId = actorId;
  if (instance != null) mark.instance = instance;
  const x = num(e.x);
  const y = num(e.y);
  // Only place the mark when the row's position belongs to the unit the mark names.
  if (unit && unit.actorId === actorId && x != null && y != null) {
    mark.x = toYards(x);
    mark.y = toYards(y);
    const facing = num(e.facing);
    if (HEADING_MARKS.has(kind) && facing != null) mark.heading = headingFromFacing(facing);
  }
  return mark;
}

/**
 * The `soak` mark for one Coil `cast`, placed at the estimated impact centre.
 *
 * The Coil's `cast` row carries the NPC's position, but that is not where the soak lands. Checked
 * 2026-11-23 on report knHDMChY7Rd3JbcQ, both Stage One sets of pulls 1, 7 and 8:
 *  - Spectral Coils damage hits the whole raid (19 to 20 players) with one identical unmitigated
 *    amount per impact, so neither the hit set nor the damage locates the impact.
 *  - Soul Constrictor lands on a tight group: within 2 to 12 yd of its own centroid, with the
 *    other players from 1 to 18 yd out (mostly 8 to 16). Every soak egg loss is in that group.
 *  - That centroid sits 16 to 25 yd from the cast position (second set: about +9, +19 yd and
 *    -9, +22 yd), and the cast position is the same fixed point in every pull.
 *  - No other row positions the Coil or the impact (aura rows carry no position).
 * So the mark is placed at the centroid of the constricted players, read from their own Coils damage
 * rows of that impact, and flagged `derived`; the NPC's logged position is kept as `npcX`, `npcY`.
 * When no constricted player is positioned, the mark stays at the cast position, not derived.
 */
export function soakMark(rows: readonly WclEvent[], def: ReviewToolDef, cast: WclEvent, fightStart: number): ReviewMark {
  const base = markFromRow('soak', cast, fightStart);
  const a = def.anchors;
  const sameImpact = (e: WclEvent) =>
    e.sourceID === cast.sourceID &&
    e.sourceInstance === cast.sourceInstance &&
    e.timestamp >= cast.timestamp &&
    e.timestamp <= cast.timestamp + def.timing.soakHitWindowMs;
  const constricted = new Set(
    rows.filter((e) => isType(e, 'applydebuff', a.soulConstrictor) && sameImpact(e)).map((e) => e.targetID),
  );
  const seen = new Set<unknown>();
  const points: Array<{ x: number; y: number }> = [];
  for (const e of rows) {
    if (!isType(e, 'damage', a.coilDamage) || !sameImpact(e) || !constricted.has(e.targetID) || seen.has(e.targetID)) continue;
    const s = e.resourceActor === 2 ? rowSample(e, fightStart) : undefined;
    if (!s) continue;
    seen.add(e.targetID);
    points.push(s);
  }
  if (!points.length) return base;
  const mark: ReviewMark = {
    ...base,
    x: points.reduce((sum, p) => sum + p.x, 0) / points.length,
    y: points.reduce((sum, p) => sum + p.y, 0) / points.length,
    derived: true,
  };
  if (base.x != null && base.y != null) {
    mark.npcX = base.x;
    mark.npcY = base.y;
  }
  return mark;
}

// ---- Wave bursts and layouts -------------------------------------------------------------------

/** Group casts (any order) into bursts: a cast within `gapMs` of the previous one joins its burst. */
export function groupBursts<T extends { timestamp: number }>(casts: readonly T[], gapMs: number): T[][] {
  const sorted = [...casts].sort((a, b) => a.timestamp - b.timestamp);
  const bursts: T[][] = [];
  for (const c of sorted) {
    const last = bursts[bursts.length - 1];
    if (last && c.timestamp - last[last.length - 1]!.timestamp <= gapMs) last.push(c);
    else bursts.push([c]);
  }
  return bursts;
}

const isType = (e: WclEvent, type: string, ability: number) => e.type === type && e.abilityGameID === ability;

/** Where the waves window sits in one pull, resolved from anchor events only. */
export interface WavesWindowResolution {
  /** Absolute report ms. */
  startAbs: number;
  endAbs: number;
  /** Up to three bursts of emitter `cast` rows (fewer when the pull ended first). */
  bursts: WclEvent[][];
  /** The Coil `cast` rows of the set that closes the window (fewer than coilsPerSet when cut short). */
  coils: WclEvent[];
  /** False when the pull ended before the window closed. */
  complete: boolean;
}

export const WAVES_WINDOW_BURSTS = 3;

/**
 * Resolve the waves window (spec Tool 2) from a pull's anchor rows, or undefined when the pull never
 * reaches it. The window holds the three bursts from the first emitter `begincast` after the Nth
 * boss or tail wave cast, and ends `windowTailMs` after the last Coil impact of the first Coils set
 * whose setup cast follows that begincast. It starts at that begincast, or earlier: at the begincast
 * of the boss wave cast that precedes it, less `bossCastLeadMs`, so the boss resurfacing (which
 * decides the emitters' side) is inside the window. No clock times are assumed.
 */
export function resolveWavesWindow(
  rows: readonly WclEvent[],
  def: ReviewToolDef,
  fight: { startTime: number; endTime: number },
): WavesWindowResolution | undefined {
  const a = def.anchors;
  const sorted = [...rows].sort((x, y) => x.timestamp - y.timestamp);
  const waveCasts = sorted.filter((e) => e.type === 'cast' && a.waveCasts.includes(e.abilityGameID ?? -1));
  const nth = waveCasts[a.waveCastsBeforeWindow - 1];
  if (!nth) return undefined;
  const begin = sorted.find((e) => isType(e, 'begincast', a.emitterCast) && e.timestamp > nth.timestamp);
  if (!begin) return undefined;
  const burstStart = begin.timestamp;

  // The boss wave cast before the first burst, and its own begincast.
  const bossCast = sorted.filter((e) => isType(e, 'cast', a.bossWaveCast) && e.timestamp < burstStart).pop();
  const bossBegin = bossCast
    ? sorted.filter((e) => isType(e, 'begincast', a.bossWaveCast) && e.timestamp <= bossCast.timestamp).pop()
    : undefined;
  const startAbs = Math.max(
    fight.startTime,
    Math.min(burstStart, bossBegin ? bossBegin.timestamp - def.timing.bossCastLeadMs : burstStart),
  );

  const casts = sorted.filter((e) => isType(e, 'cast', a.emitterCast) && e.timestamp >= burstStart);
  const bursts = groupBursts(casts, def.timing.burstGapMs).slice(0, WAVES_WINDOW_BURSTS);

  const setup = sorted.find((e) => isType(e, 'cast', a.coilSetup) && e.timestamp > burstStart);
  const nextSetup = setup
    ? sorted.find((e) => isType(e, 'cast', a.coilSetup) && e.timestamp > setup.timestamp)
    : undefined;
  const coils = setup
    ? sorted
        .filter(
          (e) =>
            isType(e, 'cast', a.coilCast) &&
            e.timestamp > setup.timestamp &&
            (nextSetup == null || e.timestamp < nextSetup.timestamp),
        )
        .slice(0, a.coilsPerSet)
    : [];

  const closed = coils.length === a.coilsPerSet && bursts.length === WAVES_WINDOW_BURSTS;
  const wantedEnd = closed ? coils[coils.length - 1]!.timestamp + def.timing.windowTailMs : fight.endTime;
  const endAbs = Math.min(wantedEnd, fight.endTime);
  return { startAbs, endAbs, bursts, coils, complete: closed && wantedEnd <= fight.endTime };
}

/** Mean x of the positioned marks, or undefined when none is positioned. */
function meanX(marks: readonly ReviewMark[]): number | undefined {
  const xs = marks.flatMap((m) => (m.x != null ? [m.x] : []));
  return xs.length ? xs.reduce((a, b) => a + b, 0) / xs.length : undefined;
}

/**
 * The waves layout of one pull, from geometry alone, so a letter means the same thing in every
 * report: 'A' when the first window burst (burst 4) spawns on the low-x side of the ring, 'B' on the
 * high-x side, '' when it cannot be told.
 *
 * The side is measured against the pull's own reference, not a curated coordinate: the mean x of the
 * Stage One bursts 2 and 3 emitter casts, which are the same in every pull and sit symmetrically
 * about the ring centre. Burst 4 follows the boss: it spawns opposite where the boss resurfaces at
 * about 112.9 s (21 pulls in 6 reports).
 */
export function waveLayout(reference: readonly ReviewMark[], burst4: readonly ReviewMark[]): '' | 'A' | 'B' {
  const ref = meanX(reference);
  const x = meanX(burst4);
  if (ref == null || x == null || x === ref) return '';
  return x < ref ? 'A' : 'B';
}

// ---- Egg losses --------------------------------------------------------------------------------

export interface ClassifyEggLossesOptions {
  fightStart: number;
  fightEnd: number;
  /** Absolute [start, end) of the phase where a Yolk-only loss is a hand-in. Absent: never. */
  handInRange?: readonly [number, number];
}

/**
 * One egg loss per Noxious Shell `removedebuff`, its cause read from the carrier's own rows within
 * `lossWindowMs` after the removal (spec Tool 1 table):
 *
 *   bump    non-tick Noxious Splash damage
 *   wave    non-tick Caustic Waves damage
 *   death   a `death` row
 *   soak    Soul Constrictor and Spectral Coils damage, both
 *   handIn  Rancid Yolk and nothing above, inside the hand-in phase
 *   unknown anything else
 *
 * The spec gives no order for rows that match two causes. The order above is a choice, fixed by the
 * real rows: a wave hit that killed (pull 5, 134.35 s) is listed as a wave loss in the findings, and
 * a death at a Coil impact (pull 7, 350.44 s, with both soak rows) is listed as a death, not a soak.
 *
 * Bump partner: the other Splash victim within `partnerWindowMs` of this victim's Splash row, either
 * side, nearest in time. Failing that, the nearest other carrier holding a Shell during the
 * `carrierLookbackMs` before the Splash, placed by its latest Shell tick (at most
 * `carrierSampleMaxAgeMs` old), flagged `derived`. Failing that, no partner.
 */
export function classifyEggLosses(
  rows: readonly WclEvent[],
  def: ReviewToolDef,
  opts: ClassifyEggLossesOptions,
): ReviewEggLoss[] {
  const a = def.anchors;
  const tm = def.timing;
  const sorted = [...rows].sort((x, y) => x.timestamp - y.timestamp);

  const byTarget = new Map<number, WclEvent[]>();
  for (const e of sorted) {
    const id = num(e.targetID);
    if (id == null) continue;
    const list = byTarget.get(id) ?? [];
    list.push(e);
    byTarget.set(id, list);
  }

  // Carry intervals per player, from Shell apply/remove (open carries run to the pull end).
  const carries = new Map<number, Array<[number, number]>>();
  const open = new Map<number, number>();
  for (const e of sorted) {
    if (e.abilityGameID !== a.shell) continue;
    const id = num(e.targetID);
    if (id == null) continue;
    if (e.type === 'applydebuff') open.set(id, e.timestamp);
    else if (e.type === 'removedebuff') {
      const start = open.get(id) ?? opts.fightStart;
      open.delete(id);
      const list = carries.get(id) ?? [];
      list.push([start, e.timestamp]);
      carries.set(id, list);
    }
  }
  for (const [id, start] of open) {
    const list = carries.get(id) ?? [];
    list.push([start, opts.fightEnd]);
    carries.set(id, list);
  }

  const splashes = sorted.filter((e) => isType(e, 'damage', a.splash) && !e.tick);
  const ticks = sorted.filter((e) => isType(e, 'damage', a.shellTick) && e.resourceActor === 2);

  const losses: ReviewEggLoss[] = [];
  for (const r of sorted) {
    if (!isType(r, 'removedebuff', a.shell)) continue;
    const p = num(r.targetID);
    if (p == null) continue;
    const near = (byTarget.get(p) ?? []).filter(
      (e) => e !== r && e.timestamp >= r.timestamp && e.timestamp <= r.timestamp + tm.lossWindowMs,
    );
    const has = (pred: (e: WclEvent) => boolean) => near.find(pred);

    const splash = has((e) => isType(e, 'damage', a.splash) && !e.tick);
    let cause: ReviewLossCause;
    if (splash) cause = 'bump';
    else if (has((e) => isType(e, 'damage', a.waveDamage) && !e.tick)) cause = 'wave';
    else if (has((e) => e.type === 'death')) cause = 'death';
    else if (has((e) => e.abilityGameID === a.soulConstrictor) && has((e) => isType(e, 'damage', a.coilDamage)))
      cause = 'soak';
    else if (
      has((e) => isType(e, 'applydebuff', a.yolk)) &&
      opts.handInRange != null &&
      r.timestamp >= opts.handInRange[0] &&
      r.timestamp < opts.handInRange[1]
    )
      cause = 'handIn';
    else cause = 'unknown';

    const loss: ReviewEggLoss = { t: r.timestamp - opts.fightStart, actorId: p, cause };
    if (splash) {
      const partner = bumpPartner(splash, p, { splashes, ticks, carries, def });
      if (partner) {
        loss.partnerId = partner.actorId;
        if (partner.derived) loss.derived = true;
      }
    }
    losses.push(loss);
  }
  return losses;
}

function bumpPartner(
  splash: WclEvent,
  victim: number,
  ctx: {
    splashes: readonly WclEvent[];
    ticks: readonly WclEvent[];
    carries: ReadonlyMap<number, Array<[number, number]>>;
    def: ReviewToolDef;
  },
): { actorId: number; derived: boolean } | undefined {
  const tm = ctx.def.timing;
  const ts = splash.timestamp;

  let best: { id: number; dt: number } | undefined;
  for (const s of ctx.splashes) {
    const id = num(s.targetID);
    if (id == null || id === victim) continue;
    const dt = Math.abs(s.timestamp - ts);
    if (dt <= tm.partnerWindowMs && (!best || dt < best.dt)) best = { id, dt };
  }
  if (best) return { actorId: best.id, derived: false };

  // Fallback (an assumption): the nearest carrier, placed by its latest 1 Hz Shell tick.
  const vx = num(splash.x);
  const vy = num(splash.y);
  if (splash.resourceActor !== 2 || vx == null || vy == null) return undefined;
  let nearest: { id: number; d: number } | undefined;
  for (const [id, intervals] of ctx.carries) {
    if (id === victim) continue;
    const held = intervals.some(([s, e]) => s <= ts && e >= ts - tm.carrierLookbackMs);
    if (!held) continue;
    let last: WclEvent | undefined;
    for (const t of ctx.ticks) {
      if (t.targetID !== id || t.timestamp > ts) continue;
      if (!last || t.timestamp > last.timestamp) last = t;
    }
    if (!last || ts - last.timestamp > tm.carrierSampleMaxAgeMs) continue;
    const x = num(last.x);
    const y = num(last.y);
    if (x == null || y == null) continue;
    const d = Math.hypot(x - vx, y - vy);
    if (!nearest || d < nearest.d) nearest = { id, d };
  }
  return nearest ? { actorId: nearest.id, derived: true } : undefined;
}

// ---- Bump clusters and closest approach (Tool 1) ------------------------------------------------

/** A bump cluster in absolute report ms. */
export interface BumpCluster {
  n: number;
  /** The first and last Splash row of the cluster. */
  firstAbs: number;
  lastAbs: number;
  /** Victims in Splash order, each once. */
  victims: number[];
  /** The non-tick Splash damage rows of the cluster. */
  splashes: WclEvent[];
}

/**
 * Bump clusters of a pull: non-tick Noxious Splash damage rows chained within `partnerWindowMs` of
 * the previous one, numbered from 0 in time order. Two Splash rows on one victim further apart than
 * that are two clusters (seen once: 199 ms apart, report 9H7 fight 17).
 */
export function bumpClusters(rows: readonly WclEvent[], def: ReviewToolDef): BumpCluster[] {
  const splashes = rows
    .filter((e) => isType(e, 'damage', def.anchors.splash) && !e.tick && num(e.targetID) != null)
    .sort((a, b) => a.timestamp - b.timestamp);
  const groups = groupBursts(splashes, def.timing.partnerWindowMs);
  return groups.map((g, n) => ({
    n,
    firstAbs: g[0]!.timestamp,
    lastAbs: g[g.length - 1]!.timestamp,
    victims: [...new Set(g.map((e) => e.targetID as number))],
    splashes: g,
  }));
}

/**
 * Closest approach of two tracks between `fromMs` and `toMs` (ms from pull start).
 *
 * Each track is read as straight lines between its OWN consecutive samples inside one segment, never
 * across a segment break, so a gap is never bridged. Within any span where both are on such a line,
 * the distance is minimised exactly. `staleMs` at the minimum is the larger, over the two tracks, of
 * the time to the nearer of the two samples the position was interpolated between: 0 on a sample.
 * Undefined when the tracks never overlap in time inside the range.
 */
export function closestApproach(
  a: ReviewTrack,
  b: ReviewTrack,
  fromMs: number,
  toMs: number,
): { t: number; yards: number; staleMs: number } | undefined {
  const pieces = (track: ReviewTrack) => {
    const out: Array<[ReviewSample, ReviewSample]> = [];
    for (const seg of track.segments) {
      if (seg.length === 1) out.push([seg[0]!, seg[0]!]);
      for (let i = 0; i + 1 < seg.length; i++) out.push([seg[i]!, seg[i + 1]!]);
    }
    return out.filter(([p, q]) => q.t >= fromMs && p.t <= toMs).sort((x, y) => x[0].t - y[0].t);
  };
  const at = ([p, q]: [ReviewSample, ReviewSample], t: number) => {
    const f = q.t === p.t ? 0 : (t - p.t) / (q.t - p.t);
    return { x: p.x + (q.x - p.x) * f, y: p.y + (q.y - p.y) * f, stale: Math.min(t - p.t, q.t - t) };
  };

  const pa = pieces(a);
  const pb = pieces(b);
  let best: { t: number; yards: number; staleMs: number } | undefined;
  let j0 = 0;
  for (const A of pa) {
    while (j0 < pb.length && pb[j0]![1].t < A[0].t) j0++;
    for (let j = j0; j < pb.length && pb[j]![0].t <= A[1].t; j++) {
      const B = pb[j]!;
      const lo = Math.max(A[0].t, B[0].t, fromMs);
      const hi = Math.min(A[1].t, B[1].t, toMs);
      if (lo > hi) continue;
      // Relative position is linear on [lo, hi]: minimise |d0 + (d1 - d0) s| for s in [0, 1].
      const a0 = at(A, lo), a1 = at(A, hi), b0 = at(B, lo), b1 = at(B, hi);
      const dx0 = a0.x - b0.x, dy0 = a0.y - b0.y;
      const vx = a1.x - b1.x - dx0, vy = a1.y - b1.y - dy0;
      const vv = vx * vx + vy * vy;
      const s = vv === 0 ? 0 : Math.min(1, Math.max(0, -(dx0 * vx + dy0 * vy) / vv));
      const t = lo + (hi - lo) * s;
      const yards = Math.hypot(dx0 + vx * s, dy0 + vy * s);
      if (!best || yards < best.yards) {
        best = { t, yards, staleMs: Math.max(at(A, t).stale, at(B, t).stale) };
      }
    }
  }
  return best;
}

// ---- Carries -----------------------------------------------------------------------------------

/**
 * `shellOn` / `shellOff` marks for every carry of `ability` that overlaps [startAbs, endAbs]. A carry
 * that began earlier keeps its true start (so the client knows who carries at the window start); a
 * `shellOff` is emitted only when the carry ends inside the window, with `cause` from `causeAt`.
 * Marks carry no position: the aura rows have none.
 */
export function carryMarks(
  rows: readonly WclEvent[],
  ability: number,
  range: { startAbs: number; endAbs: number; fightStart: number; fightEnd: number },
  causeAt?: (actorId: number, tMs: number) => string | undefined,
): ReviewMark[] {
  const open = new Map<number, number>();
  const carries: Array<{ id: number; on?: number; off?: number }> = [];
  for (const e of [...rows].sort((x, y) => x.timestamp - y.timestamp)) {
    if (e.abilityGameID !== ability) continue;
    const id = num(e.targetID);
    if (id == null) continue;
    if (e.type === 'applydebuff') open.set(id, e.timestamp);
    else if (e.type === 'removedebuff') {
      carries.push({ id, on: open.get(id), off: e.timestamp });
      open.delete(id);
    }
  }
  for (const [id, on] of open) carries.push({ id, on });

  const marks: ReviewMark[] = [];
  for (const c of carries) {
    const start = c.on ?? range.fightStart;
    const end = c.off ?? range.fightEnd;
    if (start > range.endAbs || end < range.startAbs) continue;
    if (c.on != null) marks.push({ kind: 'shellOn', t: c.on - range.fightStart, abilityId: ability, actorId: c.id });
    if (c.off != null && c.off <= range.endAbs) {
      const t = c.off - range.fightStart;
      const mark: ReviewMark = { kind: 'shellOff', t, abilityId: ability, actorId: c.id };
      const cause = causeAt?.(c.id, t);
      if (cause) mark.cause = cause;
      marks.push(mark);
    }
  }
  return marks.sort((x, y) => x.t - y.t);
}

// ---- Eggs (Tool 3) -----------------------------------------------------------------------------

/** What the log says about one egg NPC instance. Times are absolute report ms. */
export interface EggState {
  actorId: number;
  gameID: number;
  instance: number;
  /** Yards; the egg is static, so its first positioned sample. */
  x?: number;
  y?: number;
  /** Last sample with HP above 1 and first sample at HP 1 (the pickup bracket), when both exist. */
  bracket?: [number, number];
  /** When its Hardened shield came off. */
  shieldBrokenAbs?: number;
  /** Running Hardened absorbed total, one entry per absorbed row. */
  absorbed: Array<{ t: number; total: number }>;
}

/** Egg instances of the given gameIDs, from rows that position them, Hardened absorbed and removebuff rows. */
export function eggStates(
  rows: readonly WclEvent[],
  eggGameIds: readonly number[],
  hardened: number,
  actors: ReadonlyMap<number, Actor>,
): EggState[] {
  const byKey = new Map<string, EggState & { lastAbove1?: number }>();
  const get = (actorId: number, instance: number | undefined) => {
    const gameID = actors.get(actorId)?.gameID;
    if (gameID == null || !eggGameIds.includes(gameID)) return undefined;
    const key = unitKey(actorId, instance, actors);
    let s = byKey.get(key);
    if (!s) {
      s = { actorId, gameID, instance: instance ?? 1, absorbed: [] };
      byKey.set(key, s);
    }
    return s;
  };
  for (const e of [...rows].sort((x, y) => x.timestamp - y.timestamp)) {
    if (e.abilityGameID === hardened && (e.type === 'absorbed' || e.type === 'removebuff')) {
      const egg = get(num(e.targetID) ?? -1, num(e.targetInstance));
      if (!egg) continue;
      if (e.type === 'absorbed') {
        const prev = egg.absorbed[egg.absorbed.length - 1]?.total ?? 0;
        egg.absorbed.push({ t: e.timestamp, total: prev + (num(e.amount) ?? 0) });
      } else if (egg.shieldBrokenAbs == null) egg.shieldBrokenAbs = e.timestamp;
      continue;
    }
    const unit = resourceUnit(e);
    if (!unit) continue;
    const egg = get(unit.actorId, unit.instance);
    if (!egg) continue;
    const x = num(e.x);
    const y = num(e.y);
    if (egg.x == null && x != null && y != null) {
      egg.x = toYards(x);
      egg.y = toYards(y);
    }
    const hp = num(e.hitPoints);
    if (hp == null || egg.bracket) continue;
    if (hp > 1) egg.lastAbove1 = e.timestamp;
    else if (hp === 1 && egg.lastAbove1 != null) egg.bracket = [egg.lastAbove1, e.timestamp];
  }
  return [...byKey.values()].map(({ lastAbove1: _drop, ...s }) => s);
}

/**
 * The shield's full size, when the data pins it: every egg whose shield broke, and whose absorbs
 * were seen, had absorbed the same total. Undefined when no such egg exists or the totals disagree.
 */
export function shieldMax(eggs: readonly EggState[]): number | undefined {
  const totals = new Set<number>();
  for (const egg of eggs) {
    if (egg.shieldBrokenAbs == null || egg.absorbed.length === 0) continue;
    const before = egg.absorbed.filter((a) => a.t <= egg.shieldBrokenAbs!);
    totals.add(before[before.length - 1]?.total ?? 0);
  }
  return totals.size === 1 ? [...totals][0] : undefined;
}

/**
 * `eggShield` marks: each egg's running Hardened total, at most one mark per `bucketMs` (the last
 * total in the bucket), inside [startAbs, endAbs]. Positioned at the egg when known.
 */
export function eggShieldMarks(
  eggs: readonly EggState[],
  hardened: number,
  range: { startAbs: number; endAbs: number; fightStart: number },
  bucketMs: number,
  max?: number,
): ReviewMark[] {
  const marks: ReviewMark[] = [];
  for (const egg of eggs) {
    const inRange = egg.absorbed.filter((a) => a.t >= range.startAbs && a.t <= range.endAbs);
    for (let i = 0; i < inRange.length; i++) {
      const cur = inRange[i]!;
      const next = inRange[i + 1];
      const bucket = Math.floor((cur.t - range.fightStart) / bucketMs);
      if (next && Math.floor((next.t - range.fightStart) / bucketMs) === bucket) continue;
      const mark: ReviewMark = {
        kind: 'eggShield',
        t: cur.t - range.fightStart,
        abilityId: hardened,
        actorId: egg.actorId,
        instance: egg.instance,
        gameID: egg.gameID,
        value: cur.total,
      };
      if (max != null) mark.max = max;
      if (egg.x != null && egg.y != null) {
        mark.x = egg.x;
        mark.y = egg.y;
      }
      marks.push(mark);
    }
  }
  return marks.sort((x, y) => x.t - y.t);
}

/** Options for linking pickups to eggs. */
export interface EggLinkOptions {
  /** Farthest an egg may be from the carrier at pickup. */
  maxYards: number;
  /** The carrier's position must come from a sample this close to the pickup. */
  maxSampleAgeMs: number;
}

/**
 * Link each pickup (a Noxious Shell `applydebuff`, ms from pull start) to the egg it came from, by
 * proximity only, so every link is an assumption. An egg is eligible when it is positioned, within
 * `maxYards` of the carrier's nearest-in-time sample, and either its HP bracket contains the pickup
 * or its shield broke before it. The link is made only when exactly one egg is eligible, counting
 * every egg (an egg linked to an earlier pickup still counts, so links never depend on pickup
 * order); otherwise the pickup stays unlinked (ambiguous).
 */
export function linkEggPickups(
  pickups: ReadonlyArray<{ t: number; actorId: number }>,
  eggs: readonly EggState[],
  players: readonly ReviewTrack[],
  fightStart: number,
  opts: EggLinkOptions,
): Array<{ gameID: number; instance: number } | undefined> {
  return pickups.map((p) => {
    const track = players.find((t) => t.actorId === p.actorId);
    let near: ReviewSample | undefined;
    for (const seg of track?.segments ?? []) {
      for (const s of seg) if (!near || Math.abs(s.t - p.t) < Math.abs(near.t - p.t)) near = s;
    }
    if (!near || Math.abs(near.t - p.t) > opts.maxSampleAgeMs) return undefined;
    const abs = p.t + fightStart;
    const eligible = eggs.filter(
      (egg) =>
        egg.x != null &&
        egg.y != null &&
        Math.hypot(egg.x - near!.x, egg.y - near!.y) <= opts.maxYards &&
        ((egg.bracket != null && egg.bracket[0] <= abs && abs <= egg.bracket[1]) ||
          (egg.shieldBrokenAbs != null && egg.shieldBrokenAbs <= abs)),
    );
    if (eligible.length !== 1) return undefined;
    return { gameID: eligible[0]!.gameID, instance: eligible[0]!.instance };
  });
}
