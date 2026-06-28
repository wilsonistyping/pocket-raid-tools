import type {
  Actor,
  Fight,
  EncounterGroup,
  WclEvent,
  AbilityDef,
  CooldownUse,
  PlayerPullTimeline,
  EncounterCooldownTimeline,
} from './types.js';
import { CATEGORY_TO_LANE } from './types.js';

/** Resolve a spellID to its taxonomy entry (server backs this with SQLite + the seed). */
export type AbilityResolver = (abilityId: number) => AbilityDef | undefined;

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
    });
  }
  out.sort((a, b) => a.offsetMs - b.offsetMs);
  return out;
}

/** Group a pull's uses into per-player timelines, ordered by player name. */
export function buildPlayerTimelines(
  uses: CooldownUse[],
  actors: Map<number, Actor>,
): PlayerPullTimeline[] {
  const byActor = new Map<number, CooldownUse[]>();
  for (const u of uses) {
    const list = byActor.get(u.actorId);
    if (list) list.push(u);
    else byActor.set(u.actorId, [u]);
  }
  const timelines: PlayerPullTimeline[] = [];
  for (const [actorId, list] of byActor) {
    const actor = actors.get(actorId);
    timelines.push({
      actorId,
      name: actor?.name ?? `#${actorId}`,
      class: actor?.subType,
      uses: list,
    });
  }
  timelines.sort((a, b) => a.name.localeCompare(b.name));
  return timelines;
}

/**
 * Assemble the full v1 payload from per-pull cast events.
 * `eventsByPull` maps a pull's fight id to its raw cast events.
 */
export function buildEncounterCooldownTimeline(
  encounter: EncounterGroup,
  actors: Actor[],
  eventsByPull: Map<number, WclEvent[]>,
  resolve: AbilityResolver,
): EncounterCooldownTimeline {
  const actorMap = new Map(actors.map((a) => [a.id, a]));
  const pulls = encounter.pulls.map((fight, i) => {
    const raw = eventsByPull.get(fight.id) ?? [];
    const uses = normalizeCasts(raw, { pullId: fight.id, pullStart: fight.startTime, resolve });
    return {
      pullId: fight.id,
      pullNumber: i + 1,
      label: pullLabel(fight, i + 1),
      kill: fight.kill,
      fightPercentage: fight.fightPercentage,
      durationMs: fight.endTime - fight.startTime,
      phases: [], // populated from fight.phaseTransitions once we query them (live data)
      players: buildPlayerTimelines(uses, actorMap),
    };
  });
  return {
    encounterID: encounter.encounterID,
    encounterName: encounter.name,
    pulls,
  };
}
