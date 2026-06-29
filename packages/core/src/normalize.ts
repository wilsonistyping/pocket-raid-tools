import type {
  Actor,
  Fight,
  Role,
  EncounterGroup,
  WclEvent,
  AbilityDef,
  CooldownUse,
  PlayerPullTimeline,
  EncounterCooldownTimeline,
} from './types.js';
import { CATEGORY_TO_LANE } from './types.js';
import type { BossAbilityDef } from './bossAbilities.js';
import { phaseLabel } from './phases.js';

/** Resolve a spellID to its taxonomy entry (server backs this with SQLite + the seed). */
export type AbilityResolver = (abilityId: number) => AbilityDef | undefined;

/** Resolve a spellID to its tracked boss-ability entry (name/icon may be WCL-overridden upstream). */
export type BossAbilityResolver = (abilityId: number) => BossAbilityDef | undefined;

/** A normalized death within a pull. */
export interface DeathRecord {
  actorId: number;
  offsetMs: number;
}

/** Group a report's fights into encounters (encounterID > 0 are real bosses; 0 = trash). */
export function groupFightsByEncounter(fights: Fight[]): EncounterGroup[] {
  const byId = new Map<number, EncounterGroup>();
  for (const f of fights) {
    if (f.encounterID === 0) continue; // skip trash for the encounter view
    let group = byId.get(f.encounterID);
    if (!group) {
      group = { encounterID: f.encounterID, name: f.name, pulls: [] };
      byId.set(f.encounterID, group);
    }
    group.pulls.push(f);
  }
  for (const g of byId.values()) g.pulls.sort((a, b) => a.startTime - b.startTime);
  return [...byId.values()];
}

/** Human label for a pull, e.g. "Pull 3 — Kill" or "Pull 7 — Wipe (42%)". */
export function pullLabel(fight: Fight, pullNumber: number): string {
  if (fight.kill) return `Pull ${pullNumber} — Kill`;
  const pct = fight.fightPercentage;
  return pct == null ? `Pull ${pullNumber} — Wipe` : `Pull ${pullNumber} — Wipe (${pct}%)`;
}

/**
 * The phase number the raid reached in a fight — the last mid-fight transition's id, or 1 when
 * there were none. Mirrors the `pt.startTime > fight.startTime` filter used to build a pull's
 * `phases` (see `buildEncounterCooldownTimeline`), so the overview and the timeline agree on
 * which phase a pull got to. Works straight off raw `fight.phaseTransitions`, before the timeline
 * (which needs a per-encounter event fetch) is built.
 */
export function reachedPhaseId(fight: Pick<Fight, 'startTime' | 'phaseTransitions'>): number {
  const mid = (fight.phaseTransitions ?? []).filter((pt) => pt.startTime > fight.startTime);
  return mid.length ? Math.max(...mid.map((pt) => pt.id)) : 1;
}

/**
 * Normalize raw "cast" events for a single pull into tracked CooldownUse markers.
 *
 * We key off `type === "cast"` (the successful press). Cast-time spells also emit
 * "begincast"; we ignore those so each press shows once at completion. Unknown or
 * untracked abilities are dropped.
 */
export function normalizeCasts(
  events: WclEvent[],
  opts: { pullId: number; pullStart: number; resolve: AbilityResolver },
): CooldownUse[] {
  const out: CooldownUse[] = [];
  for (const e of events) {
    if (e.type !== 'cast') continue;
    if (e.sourceID == null || e.abilityGameID == null) continue;
    const def = opts.resolve(e.abilityGameID);
    if (!def) continue;
    out.push({
      pullId: opts.pullId,
      actorId: e.sourceID,
      abilityId: def.id,
      abilityName: def.name,
      category: def.category,
      lane: CATEGORY_TO_LANE[def.category],
      offsetMs: Math.max(0, e.timestamp - opts.pullStart),
      durationMs: def.durationSec != null ? def.durationSec * 1000 : undefined,
      icon: def.icon,
      // For a folded consumable, the resolver returns the canonical def but the actual variant's icon;
      // remember which variant id logged so the marker can show that variant's own tooltip.
      variantId: e.abilityGameID !== def.id ? e.abilityGameID : undefined,
      // Retain the target for externals (e.g. Pain Suppression on an ally) so M2 can
      // attribute who received a defensive; harmless for self-casts (target == source).
      targetId: e.targetID ?? undefined,
    });
  }
  out.sort((a, b) => a.offsetMs - b.offsetMs);
  return out;
}

/**
 * Normalize the boss's cast events for a pull into the tracked-mechanic markers shown on the
 * "Boss" timeline row (comments.md #11). Same `type === "cast"` keying as player casts, but
 * resolved against the boss-ability whitelist; untracked enemy casts are dropped. The result
 * reuses CooldownUse with a nominal category/lane so the timeline renders it like any cast.
 */
export function normalizeBossCasts(
  events: WclEvent[],
  opts: { pullId: number; pullStart: number; resolve: BossAbilityResolver },
): CooldownUse[] {
  const out: CooldownUse[] = [];
  for (const e of events) {
    if (e.type !== 'cast') continue;
    if (e.sourceID == null || e.abilityGameID == null) continue;
    const def = opts.resolve(e.abilityGameID);
    if (!def) continue;
    out.push({
      pullId: opts.pullId,
      actorId: e.sourceID,
      abilityId: def.spellId,
      abilityName: def.name,
      category: 'other',
      lane: 'utility',
      offsetMs: Math.max(0, e.timestamp - opts.pullStart),
      durationMs: def.durationSec != null ? def.durationSec * 1000 : undefined,
      icon: def.icon,
    });
  }
  out.sort((a, b) => a.offsetMs - b.offsetMs);
  return out;
}

/**
 * Build per-player timelines for a pull. The roster is the union of the fight's friendly
 * players and anyone who has a tracked cast or a death (so a player who died but cast
 * nothing still gets a row). Pets/NPCs are excluded.
 */
export function buildPlayerTimelines(args: {
  friendlyPlayers: number[];
  uses: CooldownUse[];
  deaths: DeathRecord[];
  actors: Map<number, Actor>;
  roleMap?: Map<number, Role>;
}): PlayerPullTimeline[] {
  const usesByActor = new Map<number, CooldownUse[]>();
  for (const u of args.uses) {
    const list = usesByActor.get(u.actorId);
    if (list) list.push(u);
    else usesByActor.set(u.actorId, [u]);
  }

  const deathsByActor = new Map<number, number[]>();
  for (const d of args.deaths) {
    const list = deathsByActor.get(d.actorId);
    if (list) list.push(d.offsetMs);
    else deathsByActor.set(d.actorId, [d.offsetMs]);
  }

  const rosterIds = new Set<number>(args.friendlyPlayers);
  for (const id of usesByActor.keys()) rosterIds.add(id);
  for (const id of deathsByActor.keys()) rosterIds.add(id);

  const timelines: PlayerPullTimeline[] = [];
  for (const actorId of rosterIds) {
    const actor = args.actors.get(actorId);
    if (actor && actor.type !== 'Player') continue; // skip pets/NPCs
    const deaths = deathsByActor.get(actorId);
    timelines.push({
      actorId,
      name: actor?.name ?? `#${actorId}`,
      class: actor?.subType,
      spec: actor?.spec,
      heroSpec: actor?.heroSpec,
      role: args.roleMap?.get(actorId),
      uses: usesByActor.get(actorId) ?? [],
      deaths: deaths ? deaths.sort((a, b) => a - b) : undefined,
    });
  }
  timelines.sort((a, b) => a.name.localeCompare(b.name));
  return timelines;
}

/**
 * Assemble the full v1 payload from per-pull cast events, plus optional roles, phases
 * (from `fight.phaseTransitions`), and deaths.
 */
export function buildEncounterCooldownTimeline(
  encounter: EncounterGroup,
  actors: Actor[],
  eventsByPull: Map<number, WclEvent[]>,
  resolve: AbilityResolver,
  opts: {
    roleMap?: Map<number, Role>;
    deathsByPull?: Map<number, DeathRecord[]>;
    /** Boss cast events per pull + the boss-ability resolver — populate the "Boss" row (#11). */
    bossEventsByPull?: Map<number, WclEvent[]>;
    bossResolve?: BossAbilityResolver;
  } = {},
): EncounterCooldownTimeline {
  const actorMap = new Map(actors.map((a) => [a.id, a]));
  const pulls = encounter.pulls.map((fight, i) => {
    const raw = eventsByPull.get(fight.id) ?? [];
    const uses = normalizeCasts(raw, { pullId: fight.id, pullStart: fight.startTime, resolve });
    const bossUses =
      opts.bossResolve != null
        ? normalizeBossCasts(opts.bossEventsByPull?.get(fight.id) ?? [], {
            pullId: fight.id,
            pullStart: fight.startTime,
            resolve: opts.bossResolve,
          })
        : [];
    const phases = (fight.phaseTransitions ?? [])
      .filter((pt) => pt.startTime > fight.startTime)
      .map((pt) => ({
        id: pt.id,
        name: phaseLabel(encounter.encounterID, pt.id),
        offsetMs: pt.startTime - fight.startTime,
      }));
    return {
      pullId: fight.id,
      pullNumber: i + 1,
      label: pullLabel(fight, i + 1),
      kill: fight.kill,
      fightPercentage: fight.fightPercentage,
      durationMs: fight.endTime - fight.startTime,
      phases,
      players: buildPlayerTimelines({
        friendlyPlayers: fight.friendlyPlayers ?? [],
        uses,
        deaths: opts.deathsByPull?.get(fight.id) ?? [],
        actors: actorMap,
        roleMap: opts.roleMap,
      }),
      bossUses,
    };
  });
  return {
    encounterID: encounter.encounterID,
    encounterName: encounter.name,
    pulls,
  };
}
