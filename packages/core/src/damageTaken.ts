/**
 * M3.1 damage-taken normalizers (see docs/SPEC-M3.md). Two pure builders:
 *
 *  - `buildDamageMechanics` aggregates the WCL DamageTaken *table* (one entry per victim, each with a
 *    nested per-ability breakdown) into the encounter-wide ranked mechanic list that backs the picker,
 *    flagging the marquee (default-on) mechanics.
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
import { iconSlug, PRE_DEATH_WINDOW_MS } from './deaths.js';
import { phaseLabel } from './phases.js';

/** The longest gap between two hits of one train. A larger gap starts a new mark. */
export const COALESCE_GAP_MS = 1500;

/**
 * Non-tick hits of one stream closer together than this are separate impacts, never a train.
 * Measured on 37 Midnight Falls pulls: Heaven's Glaives hits in one volley are at most 399 ms apart,
 * while Shattered Sky's 97,681 pulses are never closer than 700 ms. WCL `tick` hits always chain.
 */
export const TRAIN_MIN_GAP_MS = 500;

/** How many top-by-total mechanics are marquee (default-on) when not name-matched. SPEC-M3 §5. */
const MARQUEE_TOP_N = 4;

/**
 * Spell ids the DamageTaken table surfaces that are NOT enemy mechanics — friendly self-inflicted
 * damage (a class's own talent ticking on its owner), which pollutes the mechanic picker. Curated by
 * id from real reports (never model memory), the inverse of the `bossAbilities` whitelist. Extend as
 * more surface.
 */
const NON_MECHANIC_IDS = new Set<number>([
  210380, // Blessing of Dawn — Paladin self-damage, not a boss mechanic
]);

/** A name-only resolver (WCL masterData override) for mechanic identity. */
export type DamageAbilityResolver = (abilityId: number) => { name?: string; icon?: string } | undefined;

// ---------------------------------------------------------------------------
// Tier 1 — the mechanic list (from the DamageTaken table)
// ---------------------------------------------------------------------------

/** One ability in a victim's table breakdown (the nested `abilities[]`). */
export interface WclDamageTakenAbility {
  guid: number;
  name: string;
  total: number;
  totalReduced?: number;
  type?: number;
  icon?: string;
}

/** One entry in the DamageTaken table — a victim, with their per-ability damage-taken breakdown. */
export interface WclDamageTakenEntry {
  id: number; // report actor id of the victim
  name: string;
  type?: string; // class token
  icon?: string; // spec icon
  total?: number;
  abilities?: WclDamageTakenAbility[];
}

/** Normalize a mechanic name for matching (case/punctuation-insensitive). */
function normName(s: string): string {
  return s.toLowerCase().replace(/[^a-z0-9]/g, '');
}

/** Melee / auto-attack style abilities — excluded from the marquee defaults (kept in the full list). */
function isMeleeName(name: string): boolean {
  const n = normName(name);
  return n === 'melee' || n === 'swing' || n.startsWith('autoattack') || n.startsWith('autoshot');
}

/**
 * Aggregate the table's per-victim ability breakdowns into the encounter-wide mechanic list, ranked
 * by total damage. `marqueeNames` are the encounter's boss-cast names (`bossAbilities.ts`); a mechanic
 * is marquee when its name matches one of those OR it is among the top {@link MARQUEE_TOP_N} by total
 * (excluding melee/auto), so the dominant raid mechanics default on even when unnamed in the whitelist.
 */
export function buildDamageMechanics(args: {
  entries: WclDamageTakenEntry[];
  resolve?: DamageAbilityResolver;
  marqueeNames?: string[];
}): DamageMechanic[] {
  const agg = new Map<number, { total: number; victims: Set<number>; name: string; icon?: string }>();
  for (const victim of args.entries) {
    for (const a of victim.abilities ?? []) {
      if (NON_MECHANIC_IDS.has(a.guid)) continue; // drop friendly self-damage (e.g. Blessing of Dawn)
      const cur = agg.get(a.guid) ?? { total: 0, victims: new Set<number>(), name: a.name, icon: iconSlug(a.icon) };
      cur.total += a.total ?? 0;
      cur.victims.add(victim.id);
      agg.set(a.guid, cur);
    }
  }

  const list: DamageMechanic[] = [...agg.entries()].map(([abilityId, v]) => {
    const over = args.resolve?.(abilityId);
    return {
      abilityId,
      name: over?.name ?? v.name,
      icon: over?.icon ?? v.icon,
      total: v.total,
      victimCount: v.victims.size,
    };
  });
  list.sort((a, b) => b.total - a.total);

  const marqueeNameSet = new Set((args.marqueeNames ?? []).map(normName));
  const topIds = new Set(list.filter((m) => !isMeleeName(m.name)).slice(0, MARQUEE_TOP_N).map((m) => m.abilityId));
  for (const m of list) m.marquee = marqueeNameSet.has(normName(m.name)) || topIds.has(m.abilityId);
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

/**
 * The hit a death record names: same victim and life, the marker's ability and killer, with
 * overkill, inside the pre-death window. Overkill alone is not enough: a cheat death or self-damage
 * can log overkill on a hit the player survived. Ties resolve as in the death recap.
 */
function linkDeath(death: DeathRecord, streams: Stream[]): void {
  if (death.abilityId == null) return;
  let lethal: Hit | undefined;
  for (const s of streams) {
    if (s.abilityId !== death.abilityId) continue;
    if (death.killerId != null && s.sourceId != null && s.sourceId !== death.killerId) continue;
    for (const h of s.hits) {
      if (h.overkill <= 0 || h.offsetMs > death.offsetMs) continue;
      if (death.offsetMs - h.offsetMs > PRE_DEATH_WINDOW_MS) continue;
      if (!lethal || h.offsetMs > lethal.offsetMs ||
          (h.offsetMs === lethal.offsetMs && h.overkill >= lethal.overkill)) lethal = h;
    }
  }
  if (lethal) lethal.deathOffsetMs = death.offsetMs;
}

/**
 * Consecutive hits of one stream share a mark when the later one is a WCL tick, or arrives
 * {@link TRAIN_MIN_GAP_MS}..{@link COALESCE_GAP_MS} after the earlier one. A lethal hit is always
 * its own mark, so its amount, absorb and overkill match the death recap.
 */
function splitRuns(hits: Hit[]): Hit[][] {
  const runs: Hit[][] = [];
  let run: Hit[] = [];
  let prev: Hit | undefined;
  for (const h of hits) {
    const gap = prev ? h.offsetMs - prev.offsetMs : Infinity;
    const chains = prev != null && prev.deathOffsetMs == null && h.deathOffsetMs == null &&
      gap <= COALESCE_GAP_MS && (h.tick || gap >= TRAIN_MIN_GAP_MS);
    if (!chains && run.length) {
      runs.push(run);
      run = [];
    }
    run.push(h);
    prev = h;
  }
  if (run.length) runs.push(run);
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
      s = { actorId: e.targetID, abilityId: e.abilityGameID, life, sourceId: e.sourceID, hits: [] };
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
    deaths.forEach((d, life) =>
      linkDeath(d, [...streams.values()].filter((s) => s.actorId === actorId && s.life === life)),
    );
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
