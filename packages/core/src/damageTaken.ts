/**
 * M3.1 damage-taken normalizers (see docs/SPEC-M3.md). Two pure builders:
 *
 *  - `buildDamageMechanics` aggregates the WCL DamageTaken *table* (one entry per victim, each with a
 *    nested per-ability breakdown) into the encounter-wide ranked mechanic list that backs the picker,
 *    flagging the marquee (default-on) mechanics.
 *  - `normalizeDamageTaken` turns the per-pull DamageTaken *events* into `DamageTakenMark`s, coalescing
 *    DoT ticks so a rot that fires hundreds of times collapses into a few windowed markers instead of
 *    an unreadable wall of icons.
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
import { iconSlug } from './deaths.js';
import { phaseLabel } from './phases.js';

/**
 * Consecutive hits of the same ability on the same player within this gap fold into one windowed
 * marker (a DoT/channel reads as one window, not N icons). Discrete hits (larger gaps) stay separate.
 */
export const COALESCE_GAP_MS = 1500;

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

/** One in-progress coalesced window, before it's frozen into a `DamageTakenMark`. */
interface Window {
  firstOff: number;
  lastOff: number;
  amount: number;
  unmit: number;
  absorbed: number;
  overkill: number;
  hitCount: number;
  sourceId?: number;
}

/**
 * Normalize a single pull's DamageTaken events into marks, coalescing same-ability/same-player ticks
 * within {@link COALESCE_GAP_MS}. We key off `type === 'damage'` (the realized hit). Hits whose target
 * isn't a tracked player (pets/NPCs) are dropped. Absorbed-only hits (amount 0, absorbed > 0) are kept
 * — they still registered.
 */
export function normalizeDamageTaken(
  events: WclEvent[],
  opts: {
    pullId: number;
    pullStart: number;
    resolve: DamageAbilityResolver;
    isPlayer: (actorId: number) => boolean;
    actorName?: (actorId: number) => string | undefined;
  },
): DamageTakenMark[] {
  // Bucket hits by victim + ability, so coalescing is per (player, mechanic).
  const buckets = new Map<string, { actorId: number; abilityId: number; hits: WclEvent[] }>();
  for (const e of events) {
    if (e.type !== 'damage') continue;
    if (e.targetID == null || e.abilityGameID == null) continue;
    if (!opts.isPlayer(e.targetID)) continue;
    const key = `${e.targetID}:${e.abilityGameID}`;
    const b = buckets.get(key);
    if (b) b.hits.push(e);
    else buckets.set(key, { actorId: e.targetID, abilityId: e.abilityGameID, hits: [e] });
  }

  const actorName = opts.actorName ?? (() => undefined);
  const out: DamageTakenMark[] = [];
  for (const bucket of buckets.values()) {
    const meta = opts.resolve(bucket.abilityId);
    const hits = [...bucket.hits].sort((a, b) => a.timestamp - b.timestamp);

    const freeze = (w: Window) => {
      const mark: DamageTakenMark = {
        kind: 'damage',
        pullId: opts.pullId,
        actorId: bucket.actorId,
        abilityId: bucket.abilityId,
        abilityName: meta?.name ?? `#${bucket.abilityId}`,
        icon: iconSlug(meta?.icon),
        offsetMs: w.firstOff,
        amount: w.amount,
        unmitigatedAmount: w.unmit > 0 ? w.unmit : undefined,
        absorbed: w.absorbed > 0 ? w.absorbed : undefined,
        overkill: w.overkill > 0 ? w.overkill : undefined,
        hitCount: w.hitCount,
        durationMs: w.hitCount > 1 && w.lastOff > w.firstOff ? w.lastOff - w.firstOff : undefined,
        sourceId: w.sourceId,
        sourceName: w.sourceId != null ? actorName(w.sourceId) : undefined,
      };
      out.push(mark);
    };

    let cur: Window | null = null;
    for (const h of hits) {
      const off = Math.max(0, h.timestamp - opts.pullStart);
      if (cur && off - cur.lastOff <= COALESCE_GAP_MS) {
        cur.lastOff = off;
        cur.amount += num(h.amount);
        cur.unmit += num(h.unmitigatedAmount);
        cur.absorbed += num(h.absorbed);
        cur.overkill = Math.max(cur.overkill, num(h.overkill));
        cur.hitCount += 1;
      } else {
        if (cur) freeze(cur);
        cur = {
          firstOff: off,
          lastOff: off,
          amount: num(h.amount),
          unmit: num(h.unmitigatedAmount),
          absorbed: num(h.absorbed),
          overkill: num(h.overkill),
          hitCount: 1,
          sourceId: h.sourceID,
        };
      }
    }
    if (cur) freeze(cur);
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
