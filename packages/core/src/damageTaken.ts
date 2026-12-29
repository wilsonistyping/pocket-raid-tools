/**
 * M3.1 damage-taken normalizers (see docs/SPEC-M3.md). Two pure builders:
 *
 *  - `buildDamageMechanics` ranks the complete WCL ability table and flags marquee mechanics.
 *  - `normalizeDamageTaken` turns the per-pull DamageTaken *events* into `DamageTakenMark`s, coalescing
 *    sustained trains (DoT ticks, 1 s pulses) into windows while separate impacts stay separate marks,
 *    and links each death to the one hit that killed.
 *
 * Currency rule (CLAUDE.md / SPEC §7): mechanic identity (name/icon) comes from the loaded report —
 * the table's embedded values, overridable by WCL `masterData` — never from model memory.
 */
import type {
  Actor,
  Role,
  WclEvent,
  EncounterGroup,
  CooldownUse,
  DamageTakenMark,
  DamageMechanic,
  PlayerPullDamage,
  PullDamageTimeline,
  EncounterDamageTimeline,
} from './types.js';
import type { DeathRecord } from './normalize.js';
import { pullLabel } from './normalize.js';
import { deathSaveInLife, fatalImpact, iconSlug, PRE_DEATH_WINDOW_MS } from './deaths.js';
import { phaseLabel } from './phases.js';

/** Default upper gap for consecutive pulses. */
export const COALESCE_GAP_MS = 1500;

/** Default lower gap for non-tick hits. Closer hits may be distinct volley impacts. */
export const TRAIN_MIN_GAP_MS = 500;

// Allow jitter on two-second pulses. Require both duration and repetition before relaxing
// the default gaps: Heaven's Glaives had up to eight nonlethal impacts in just 2.6 seconds.
const PULSE_MAX_GAP_MS = 2300;
const SUSTAINED_MIN_HITS = 5;
const SUSTAINED_MIN_MS = 4000;

/** How many top-by-total mechanics are marquee (default-on) when not name-matched. SPEC-M3 §5. */
const MARQUEE_TOP_N = 4;

/** Player self-damage sometimes logged under Environment, even with the enemy source filter. */
const NON_MECHANIC_IDS = new Set([
  210380, // Blessing of Dawn
  32409, // Shadow Word: Death backlash (The Coiled Altar and Ula'tek)
]);

export type DamageAbilityResolver = (abilityId: number) => { name?: string; icon?: string } | undefined;

/** Per-victim table rows still used for the player summary. WCL limits abilities to the top five. */
export interface WclDamageTakenEntry {
  id: number;
  name: string;
  type?: string;
  icon?: string;
  total?: number;
  abilities?: WclDamageTakenAbility[];
}

export interface WclDamageTakenAbility {
  guid: number;
  name: string;
  total: number;
  totalReduced?: number;
  type?: number;
  icon?: string;
}

/** A top-level entry from DamageTaken viewed by Ability. Its nested targets are also capped. */
export interface WclDamageByAbility {
  guid: number;
  name: string;
  abilityIcon?: string;
  total: number;
  /** Direct hits and periodic ticks. Misses are counted separately. */
  hitCount?: number;
  tickCount?: number;
}

function normName(name: string): string {
  return name.normalize('NFKC').toLowerCase().replace(/[^\p{L}\p{N}]/gu, '');
}

/** Rank damage-effect IDs. A cast can share a name with several distinct damage effects. */
export function buildDamageMechanics(args: {
  entries: WclDamageByAbility[];
  resolve?: DamageAbilityResolver;
  marqueeNames?: string[];
}): DamageMechanic[] {
  const names = new Set(args.marqueeNames?.map(normName).filter(Boolean));
  const list: DamageMechanic[] = [];
  for (const row of args.entries) {
    // Table total includes absorbed damage. A row made entirely of misses has no impact.
    if (!(row.total > 0) || !Number.isSafeInteger(row.guid) || row.guid <= 0 || NON_MECHANIC_IDS.has(row.guid)) continue;
    const live = args.resolve?.(row.guid);
    list.push({
      abilityId: row.guid,
      name: live?.name || row.name || `#${row.guid}`,
      icon: iconSlug(live?.icon || row.abilityIcon),
      total: row.total,
    });
  }
  list.sort((a, b) => b.total - a.total || a.abilityId - b.abilityId);
  let ranked = 0;
  for (const mechanic of list) {
    const name = normName(mechanic.name);
    const auto = mechanic.abilityId === 1 || /^(melee|swing|autoattack|autoshot)/.test(name);
    if (!auto) ranked++;
    mechanic.marquee = !auto && (ranked <= MARQUEE_TOP_N || names.has(name));
  }
  return list;
}

// ---------------------------------------------------------------------------
// Tier 2 — the marks (from the DamageTaken events)
// ---------------------------------------------------------------------------

const num = (x: unknown): number => (typeof x === 'number' ? x : 0);

/** One realized hit on a tracked player. */
interface Hit {
  offsetMs: number;
  amount: number;
  unmitigated: number;
  absorbed: number;
  overkill: number;
  tick: boolean;
  /** The victim's max HP at the hit, when the event carries the target's resources. */
  maxHp?: number;
  /** Set on the one hit a death record attributes that death to. */
  deathOffsetMs?: number;
}

/** Every hit of one ability from one source instance on one player during one life. */
interface Stream {
  actorId: number;
  abilityId: number;
  life: number;
  sourceId?: number;
  sourceInstance?: number;
  hits: Hit[];
}

/** No damage, absorb or overkill: a miss, dodge, parry or immune. */
const isMiss = (e: WclEvent): boolean =>
  num(e.amount) === 0 && num(e.absorbed) === 0 && num(e.overkill) === 0;

/**
 * Present only when the events were fetched with `includeResources`. `resourceActor` 2 marks the
 * hit points as the target's; 1 would be the attacker's and says nothing about the victim.
 */
function targetMaxHp(e: WclEvent): number | undefined {
  const max = e.maxHitPoints;
  return e.resourceActor === 2 && typeof max === 'number' && max > 0 ? max : undefined;
}

/** Deaths before this offset. A hit at or before a death belongs to the life that death ends. */
function lifeAt(deaths: DeathRecord[] | undefined, offsetMs: number): number {
  let life = 0;
  while (deaths && life < deaths.length && deaths[life]!.offsetMs < offsetMs) life++;
  return life;
}

/** The damage timeline and the death recap must identify the same hit, including delayed deaths. */
function linkDeath(death: DeathRecord, streams: Stream[], previousDeathMs: number | undefined): void {
  if (death.abilityId == null) return;
  const candidates = streams.filter((s) => s.abilityId === death.abilityId &&
    (death.killerId == null || s.sourceId == null || s.sourceId === death.killerId) &&
    (death.killerInstance == null || s.sourceInstance == null || s.sourceInstance === death.killerInstance))
    .flatMap((s) => s.hits)
    .filter((h) => h.offsetMs <= death.offsetMs && death.offsetMs - h.offsetMs <= PRE_DEATH_WINDOW_MS);
  const lethal = fatalImpact(candidates, deathSaveInLife(death, previousDeathMs));
  if (lethal) lethal.deathOffsetMs = death.offsetMs;
}

/**
 * WCL does not flag Coalesced Venom or Dreadful Presence as ticks. Infer rapid or slow pulses
 * only when at least half the gaps in a sustained sequence support that cadence. A lethal hit
 * is a break on both sides, even if the death marker itself arrives several seconds later.
 */
function splitRuns(hits: Hit[]): Hit[][] {
  const runs: Hit[][] = [];
  let start = 0;
  while (start < hits.length) {
    let end = start + 1;
    let rapidGaps = 0;
    let slowGaps = 0;
    for (; end < hits.length; end++) {
      const prev = hits[end - 1]!;
      const next = hits[end]!;
      const gap = next.offsetMs - prev.offsetMs;
      if (gap > PULSE_MAX_GAP_MS || prev.deathOffsetMs != null || next.deathOffsetMs != null) break;
      if (gap < TRAIN_MIN_GAP_MS) rapidGaps++;
      if (gap > COALESCE_GAP_MS) slowGaps++;
    }

    const count = end - start;
    const sustained = count >= SUSTAINED_MIN_HITS &&
      hits[end - 1]!.offsetMs - hits[start]!.offsetMs >= SUSTAINED_MIN_MS;
    const rapid = sustained && rapidGaps >= (count - 1) / 2;
    const slow = sustained && slowGaps >= (count - 1) / 2;
    let first = start;
    for (let i = start + 1; i < end; i++) {
      const prev = hits[i - 1]!;
      const next = hits[i]!;
      const gap = next.offsetMs - prev.offsetMs;
      // A tick can follow its initial impact, but a direct hit after a tick starts a new window.
      const ordinary = gap <= COALESCE_GAP_MS && (next.tick || (!prev.tick && gap >= TRAIN_MIN_GAP_MS));
      // Extending a window must not swallow a DoT's direct hit or a double impact on a slow pulse.
      const inferred = next.tick === prev.tick && (rapid || (slow && gap >= TRAIN_MIN_GAP_MS));
      if (ordinary || inferred) continue;
      runs.push(hits.slice(first, i));
      first = i;
    }
    runs.push(hits.slice(first, end));
    start = end;
  }
  return runs;
}

/** Sum of each damaging hit over max HP; omitted when any damaging hit lacks the target's max HP. */
function hpFraction(run: Hit[]): number | undefined {
  let frac = 0;
  let measured = false;
  for (const h of run) {
    if (h.amount === 0) continue;
    if (h.maxHp == null) return undefined;
    frac += h.amount / h.maxHp;
    measured = true;
  }
  return measured ? Math.round(frac * 10_000) / 10_000 : undefined;
}

/**
 * Normalize a single pull's DamageTaken events into marks. Hits are grouped per victim, ability,
 * source, source instance and life (split at each of the victim's deaths), then cut into trains and
 * separate impacts by {@link splitRuns}. Misses are dropped; fully absorbed hits stay. Pass the
 * pull's `deaths` to link each one to its lethal hit via `deathOffsetMs`.
 */
export function normalizeDamageTaken(
  events: WclEvent[],
  opts: {
    pullId: number;
    pullStart: number;
    resolve: DamageAbilityResolver;
    isPlayer: (actorId: number) => boolean;
    actorName?: (actorId: number) => string | undefined;
    /** This pull's death markers, in pull time. */
    deaths?: DeathRecord[];
  },
): DamageTakenMark[] {
  const deathsOf = new Map<number, DeathRecord[]>();
  for (const d of opts.deaths ?? []) {
    const list = deathsOf.get(d.actorId);
    if (list) list.push(d);
    else deathsOf.set(d.actorId, [d]);
  }
  for (const list of deathsOf.values()) list.sort((a, b) => a.offsetMs - b.offsetMs);

  const streams = new Map<string, Stream>();
  const ordered = [...events].sort((a, b) => a.timestamp - b.timestamp);
  for (const e of ordered) {
    if (e.type !== 'damage' || e.targetID == null || e.abilityGameID == null) continue;
    if (!opts.isPlayer(e.targetID) || isMiss(e)) continue;
    const offsetMs = Math.max(0, e.timestamp - opts.pullStart);
    const life = lifeAt(deathsOf.get(e.targetID), offsetMs);
    const instance = typeof e.sourceInstance === 'number' ? e.sourceInstance : '';
    const key = `${e.targetID}:${e.abilityGameID}:${e.sourceID ?? ''}:${instance}:${life}`;
    let s = streams.get(key);
    if (!s) {
      s = {
        actorId: e.targetID, abilityId: e.abilityGameID, life, sourceId: e.sourceID,
        sourceInstance: instance === '' ? undefined : instance, hits: [],
      };
      streams.set(key, s);
    }
    s.hits.push({
      offsetMs,
      amount: num(e.amount),
      unmitigated: num(e.unmitigatedAmount),
      absorbed: num(e.absorbed),
      overkill: num(e.overkill),
      tick: e.tick === true,
      maxHp: targetMaxHp(e),
    });
  }

  for (const [actorId, deaths] of deathsOf) {
    deaths.forEach((d, life) => {
      const inLife = [...streams.values()].filter((s) => s.actorId === actorId && s.life === life);
      linkDeath(d, inLife, deaths[life - 1]?.offsetMs);
    });
  }

  const actorName = opts.actorName ?? (() => undefined);
  const out: DamageTakenMark[] = [];
  for (const s of streams.values()) {
    const meta = opts.resolve(s.abilityId);
    for (const run of splitRuns(s.hits)) {
      const first = run[0]!;
      const last = run[run.length - 1]!;
      const total = (pick: (h: Hit) => number) => run.reduce((acc, h) => acc + pick(h), 0);
      const unmitigated = total((h) => h.unmitigated);
      const absorbed = total((h) => h.absorbed);
      const overkill = total((h) => h.overkill);
      out.push({
        kind: 'damage',
        pullId: opts.pullId,
        actorId: s.actorId,
        abilityId: s.abilityId,
        abilityName: meta?.name ?? `#${s.abilityId}`,
        icon: iconSlug(meta?.icon),
        offsetMs: first.offsetMs,
        amount: total((h) => h.amount),
        unmitigatedAmount: unmitigated > 0 ? unmitigated : undefined,
        absorbed: absorbed > 0 ? absorbed : undefined,
        overkill: overkill > 0 ? overkill : undefined,
        deathOffsetMs: first.deathOffsetMs,
        hitCount: run.length,
        durationMs: last.offsetMs > first.offsetMs ? last.offsetMs - first.offsetMs : undefined,
        hpPctMax: hpFraction(run),
        sourceId: s.sourceId,
        sourceName: s.sourceId != null ? actorName(s.sourceId) : undefined,
      });
    }
  }

  out.sort((a, b) => a.offsetMs - b.offsetMs);
  return out;
}

// ---------------------------------------------------------------------------
// Assembly
// ---------------------------------------------------------------------------

/**
 * Build per-player damage rows for a pull. The roster is the union of the fight's friendly players,
 * anyone with a mark, and anyone who died — so a player who avoided every selected mechanic still gets
 * a (revealing-by-its-emptiness) row. Pets/NPCs are excluded.
 */
function buildPlayerDamage(args: {
  friendlyPlayers: number[];
  marks: DamageTakenMark[];
  deaths: DeathRecord[];
  actors: Map<number, Actor>;
  roleMap?: Map<number, Role>;
}): PlayerPullDamage[] {
  const marksByActor = new Map<number, DamageTakenMark[]>();
  for (const m of args.marks) {
    const list = marksByActor.get(m.actorId);
    if (list) list.push(m);
    else marksByActor.set(m.actorId, [m]);
  }

  const deathsByActor = new Map<number, number[]>();
  for (const d of args.deaths) {
    const list = deathsByActor.get(d.actorId);
    if (list) list.push(d.offsetMs);
    else deathsByActor.set(d.actorId, [d.offsetMs]);
  }

  const rosterIds = new Set<number>(args.friendlyPlayers);
  for (const id of marksByActor.keys()) rosterIds.add(id);
  for (const id of deathsByActor.keys()) rosterIds.add(id);

  const rows: PlayerPullDamage[] = [];
  for (const actorId of rosterIds) {
    const actor = args.actors.get(actorId);
    if (actor && actor.type !== 'Player') continue;
    const deaths = deathsByActor.get(actorId);
    rows.push({
      actorId,
      name: actor?.name ?? `#${actorId}`,
      class: actor?.subType,
      spec: actor?.spec,
      heroSpec: actor?.heroSpec,
      role: args.roleMap?.get(actorId),
      marks: marksByActor.get(actorId) ?? [],
      deaths: deaths ? deaths.sort((a, b) => a - b) : undefined,
    });
  }
  rows.sort((a, b) => a.name.localeCompare(b.name));
  return rows;
}

/**
 * Assemble the M3.1 payload: the mechanic list + per-pull player marks, reusing the cooldown
 * timeline's boss-cast row, phases (from `fight.phaseTransitions`), and deaths for context.
 */
export function buildEncounterDamageTimeline(args: {
  encounter: EncounterGroup;
  actors: Actor[];
  mechanics: DamageMechanic[];
  /** Normalized, coalesced marks per pull (empty when no mechanics were requested). */
  marksByPull: Map<number, DamageTakenMark[]>;
  bossUsesByPull?: Map<number, CooldownUse[]>;
  deathsByPull?: Map<number, DeathRecord[]>;
  roleMap?: Map<number, Role>;
}): EncounterDamageTimeline {
  const actorMap = new Map(args.actors.map((a) => [a.id, a]));
  const pulls: PullDamageTimeline[] = args.encounter.pulls.map((fight, i) => {
    const phases = (fight.phaseTransitions ?? [])
      .filter((pt) => pt.startTime > fight.startTime)
      .map((pt) => ({
        id: pt.id,
        name: phaseLabel(args.encounter.encounterID, pt.id),
        offsetMs: pt.startTime - fight.startTime,
      }));
    return {
      pullId: fight.id,
      pullNumber: i + 1,
      label: pullLabel(fight, i + 1),
      kill: fight.kill,
      fightPercentage: fight.fightPercentage,
      bossPercentage: fight.bossPercentage ?? null,
      durationMs: fight.endTime - fight.startTime,
      phases,
      players: buildPlayerDamage({
        friendlyPlayers: fight.friendlyPlayers ?? [],
        marks: args.marksByPull.get(fight.id) ?? [],
        deaths: args.deathsByPull?.get(fight.id) ?? [],
        actors: actorMap,
        roleMap: args.roleMap,
      }),
      bossUses: args.bossUsesByPull?.get(fight.id) ?? [],
    };
  });
  return {
    encounterID: args.encounter.encounterID,
    encounterName: args.encounter.name,
    mechanics: args.mechanics,
    pulls,
  };
}
