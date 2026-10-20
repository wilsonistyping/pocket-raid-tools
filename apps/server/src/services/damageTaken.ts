import {
  buildDamageMechanics,
  normalizeDamageTaken,
  buildEncounterDamageTimeline,
  bossAbilitiesFor,
  findEncounterGroup,
} from '@raid/core';
import type {
  WclEvent,
  WclDamageTakenEntry,
  EncounterGroup,
  ReportMeta,
  DamageMechanic,
  DamageTakenMark,
  EncounterDamageTimeline,
} from '@raid/core';
import { wclRequest } from '../wcl/client.js';
import { DAMAGE_TAKEN_TABLE_QUERY } from '../wcl/queries.js';
import { getReportMeta } from './report.js';
import { fetchEvents, getRoleMap, getBossUsesByPull, getDeathsByPull } from './cooldowns.js';

interface DamageTableResult {
  reportData: {
    report: { table: { data?: { entries?: WclDamageTakenEntry[] } } | null } | null;
  };
}

/** Name/icon resolver from WCL masterData (current per patch), overriding the table's cosmetics. */
function makeDamageResolver(meta: ReportMeta): (id: number) => { name?: string; icon?: string } | undefined {
  const wclAbility = new Map(meta.abilities.map((a) => [a.gameID, a]));
  return (id) => {
    const live = wclAbility.get(id);
    return live ? { name: live.name, icon: live.icon } : undefined;
  };
}

/** Fetch + aggregate the encounter's DamageTaken table into the ranked, marquee-flagged mechanic list. */
async function loadMechanics(
  code: string,
  encounter: EncounterGroup,
  meta: ReportMeta,
  fresh: boolean,
): Promise<DamageMechanic[]> {
  const fightIDs = encounter.pulls.map((f) => f.id);
  const start = Math.min(...encounter.pulls.map((f) => f.startTime));
  const end = Math.max(...encounter.pulls.map((f) => f.endTime));
  const res = await wclRequest<DamageTableResult>(
    DAMAGE_TAKEN_TABLE_QUERY,
    { code, start, end, fightIDs },
    { refresh: fresh },
  );
  const entries = res.reportData.report?.table?.data?.entries ?? [];
  // Marquee defaults: name-match the boss-cast whitelist (#11) — the cast names, since cast ids
  // differ from damage ids (SPEC-M3 §5) — union top-N by total (handled in core).
  const marqueeNames = bossAbilitiesFor(encounter.encounterID).map((b) => b.name);
  return buildDamageMechanics({ entries, resolve: makeDamageResolver(meta), marqueeNames });
}

/** M3.1 Tier 1: the ranked damage-mechanic list for the picker. */
export async function getDamageMechanics(
  code: string,
  encounterID: number,
  opts: { fresh?: boolean; difficulty?: number } = {},
): Promise<{ encounterID: number; encounterName: string; mechanics: DamageMechanic[] }> {
  const fresh = opts.fresh ?? false;
  const meta = await getReportMeta(code, { fresh });
  const encounter = findEncounterGroup(meta.encounters, encounterID, opts.difficulty);
  if (!encounter) throw new Error(`Encounter ${encounterID} not found in report ${code}`);
  const mechanics = await loadMechanics(code, encounter, meta, fresh);
  return { encounterID, encounterName: encounter.name, mechanics };
}

/**
 * M3.1 Tier 2: the per-pull, per-player damage marks for the requested mechanic ids, plus the mechanic
 * list (so the client paints the picker from one call). With no ids, returns the structure + empty
 * marks. The DamageTaken events are filtered to the requested ids under the Friendlies perspective
 * (verified — the boss is an NPC, so `Enemies` returns nothing; SPEC-M3 §3); DoT ticks are coalesced
 * in core. The boss-cast reference row + deaths reuse the cooldown view's cached streams.
 */
export async function getDamageTimeline(
  code: string,
  encounterID: number,
  abilityIds: number[],
  opts: { fresh?: boolean; difficulty?: number } = {},
): Promise<EncounterDamageTimeline> {
  const fresh = opts.fresh ?? false;
  const meta = await getReportMeta(code, { fresh });
  const encounter = findEncounterGroup(meta.encounters, encounterID, opts.difficulty);
  if (!encounter) throw new Error(`Encounter ${encounterID} not found in report ${code}`);

  const fightIDs = encounter.pulls.map((f) => f.id);
  const start = Math.min(...encounter.pulls.map((f) => f.startTime));
  const end = Math.max(...encounter.pulls.map((f) => f.endTime));

  const playerIds = new Set(meta.actors.filter((a) => a.type === 'Player').map((a) => a.id));
  const isPlayer = (id: number) => playerIds.has(id);
  const nameById = new Map(meta.actors.map((a) => [a.id, a.name]));
  const actorName = (id: number) => nameById.get(id);
  const masterResolve = makeDamageResolver(meta);

  const ids = [...new Set(abilityIds.filter((n) => Number.isFinite(n)))];
  const filter = ids.length ? `ability.id in (${ids.join(', ')})` : null;

  const [mechanics, bossUsesByPull, deathsByPull, roleMap, damageEvents] = await Promise.all([
    loadMechanics(code, encounter, meta, fresh),
    getBossUsesByPull(code, encounter, meta, fresh),
    getDeathsByPull(code, encounter, fresh),
    getRoleMap(code, fightIDs, fresh),
    filter
      ? fetchEvents(code, fightIDs, start, end, 'DamageTaken', filter, fresh)
      : Promise.resolve([] as WclEvent[]),
  ]);

  // Marks resolve name/icon from masterData, falling back to the mechanic list (guaranteed to carry
  // them from the table) so a mark never renders nameless even if masterData lacks the id.
  const mechById = new Map(mechanics.map((m) => [m.abilityId, { name: m.name, icon: m.icon }]));
  const resolve = (id: number) => masterResolve(id) ?? mechById.get(id);

  const eventsByPull = new Map<number, WclEvent[]>();
  for (const e of damageEvents) {
    if (e.fight == null) continue;
    const list = eventsByPull.get(e.fight);
    if (list) list.push(e);
    else eventsByPull.set(e.fight, [e]);
  }
  const marksByPull = new Map<number, DamageTakenMark[]>();
  for (const fight of encounter.pulls) {
    marksByPull.set(
      fight.id,
      normalizeDamageTaken(eventsByPull.get(fight.id) ?? [], {
        pullId: fight.id,
        pullStart: fight.startTime,
        resolve,
        isPlayer,
        actorName,
      }),
    );
  }

  return buildEncounterDamageTimeline({
    encounter,
    actors: meta.actors,
    mechanics,
    marksByPull,
    bossUsesByPull,
    deathsByPull,
    roleMap,
  });
}
