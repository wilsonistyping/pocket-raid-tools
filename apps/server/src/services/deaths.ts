import {
  buildDeathList,
  buildDeathDetail,
  normalizeCasts,
  PRE_DEATH_WINDOW_MS,
  findEncounterGroup,
} from '@raid/core';
import type {
  WclEvent,
  WclDeathEntry,
  CooldownUse,
  EncounterDeaths,
  DeathReport,
} from '@raid/core';
import { wclRequest } from '../wcl/client.js';
import { DEATHS_TABLE_QUERY, TARGET_EVENTS_QUERY } from '../wcl/queries.js';
import { loadAbilityMap } from '../cache/db.js';
import { getReportMeta } from './report.js';
import { fetchEvents, getDeathsByPull, getRoleMap, groupByFight, makeAbilityResolver, trackedCastFilter } from './cooldowns.js';

interface DeathsTableResult {
  reportData: {
    report: {
      table: { data?: { entries?: WclDeathEntry[] } } | null;
    } | null;
  };
}

interface TargetEventsResult {
  reportData: {
    report: { events: { data: WclEvent[]; nextPageTimestamp: number | null } } | null;
  };
}

/** Run an async mapper over `items` with a bounded concurrency. */
async function mapLimit<T, R>(items: T[], limit: number, fn: (item: T) => Promise<R>): Promise<R[]> {
  const out: R[] = new Array(items.length);
  let next = 0;
  async function worker() {
    while (next < items.length) {
      const i = next++;
      out[i] = await fn(items[i]!);
    }
  }
  await Promise.all(Array.from({ length: Math.min(limit, items.length) }, worker));
  return out;
}

/**
 * Pull a victim-scoped event stream (DamageTaken/Buffs), following pagination. `victimId` is the
 * report actor id of the player the events happen *to* — see TARGET_EVENTS_QUERY for why this is
 * passed as the query's `sourceID` under the Friendlies perspective.
 */
async function fetchTargetEvents(
  code: string,
  fightIDs: number[],
  start: number,
  end: number,
  dataType: 'DamageTaken' | 'Buffs',
  victimId: number,
  fresh: boolean,
): Promise<WclEvent[]> {
  const all: WclEvent[] = [];
  let cursor = start;
  for (let page = 0; page < 50; page++) {
    const res = await wclRequest<TargetEventsResult>(
      TARGET_EVENTS_QUERY,
      { code, start: cursor, end, fightIDs, dataType, sourceID: victimId },
      { refresh: fresh },
    );
    const events = res.reportData.report?.events;
    if (!events) throw new Error(`Missing ${dataType} events for this death`);
    all.push(...events.data);
    if (events.nextPageTimestamp == null) return all;
    if (events.nextPageTimestamp <= cursor) break;
    cursor = events.nextPageTimestamp;
  }
  throw new Error(`Incomplete ${dataType} history for this death`);
}

type DeathOptions = { fresh?: boolean; difficulty?: number };

/** Reuse the exact timeline and loadout cache keys. Detail needs only its own fight's table. */
async function loadDeaths(code: string, encounterID: number, opts: DeathOptions, onlyPullId?: number) {
  const fresh = opts.fresh ?? false;
  const meta = await getReportMeta(code, { fresh });
  const encounter = findEncounterGroup(meta.encounters, encounterID, opts.difficulty);
  if (!encounter) throw new Error(`Encounter ${encounterID} not found in report ${code}`);
  const pulls = encounter.pulls.filter((f) => onlyPullId == null || f.id === onlyPullId);
  if (!pulls.length) throw new Error('Pull not found in this encounter');

  const fightIDs = encounter.pulls.map((f) => f.id);
  const start = encounter.pulls[0]!.startTime;
  const end = Math.max(...encounter.pulls.map((f) => f.endTime));
  const abilityMap = loadAbilityMap();
  const resolve = makeAbilityResolver(meta, abilityMap);
  const spells = new Map(meta.abilities.map((a) => [a.gameID, a]));
  const kit = [...abilityMap.keys()].map((id) => resolve(id)!);
  const entriesByFight = new Map<number, WclDeathEntry[]>();
  const [roleMap, castEvents, markersByFight, combatants] = await Promise.all([
    getRoleMap(code, fightIDs, fresh),
    fetchEvents(code, fightIDs, start, end, 'Casts', trackedCastFilter(abilityMap), fresh),
    getDeathsByPull(code, encounter, fresh),
    // Missing build data only removes cross-pull evidence. Casts on this pull still stand.
    encounter.kind === 'raid'
      ? fetchEvents(code, fightIDs, start, end, 'CombatantInfo', null, fresh).catch(() => [])
      : Promise.resolve([]),
    mapLimit(pulls, 6, async (fight) => {
      const res = await wclRequest<DeathsTableResult>(
        DEATHS_TABLE_QUERY,
        { code, start: fight.startTime, end: fight.endTime, fightIDs: [fight.id] },
        { refresh: fresh },
      );
      const entries = res.reportData.report?.table?.data?.entries;
      if (!Array.isArray(entries)) throw new Error(`Missing death table for fight ${fight.id}`);
      entriesByFight.set(fight.id, entries);
    }),
  ]);
  const byFight = groupByFight(castEvents);
  const castsByFight = new Map<number, CooldownUse[]>();
  for (const f of encounter.pulls) {
    castsByFight.set(f.id, normalizeCasts(byFight.get(f.id) ?? [], {
      pullId: f.id, pullStart: f.startTime, resolve,
    }));
  }
  const resolveAbility = (id: number) => spells.get(id) ?? abilityMap.get(id);
  const list = buildDeathList({
    encounter, actors: meta.actors, entriesByFight, castsByFight, kit, roleMap, markersByFight,
    combatants, resolveAbility, onlyPullId,
  });
  return { list, encounter, actors: meta.actors, resolveAbility, castsByFight, kit };
}

export async function getEncounterDeaths(
  code: string, encounterID: number, opts: DeathOptions = {},
): Promise<EncounterDeaths> {
  return (await loadDeaths(code, encounterID, opts)).list;
}

export async function getDeathDetail(
  code: string, encounterID: number, key: string, opts: DeathOptions = {},
): Promise<DeathReport> {
  if (!/^\d+:\d+:\d+$/.test(key)) throw new Error('Invalid death key');
  const fresh = opts.fresh ?? false;
  const { list, encounter, actors, resolveAbility, castsByFight, kit } =
    await loadDeaths(code, encounterID, opts, Number(key.split(':')[0]));
  const death = list.deaths.find((d) => d.key === key);
  if (!death) throw new Error(`Death ${key} not found in encounter ${encounterID}`);
  const fight = encounter.pulls.find((f) => f.id === death.pullId)!;
  const deathTs = fight.startTime + death.offsetMs;
  const windowStart = Math.max(fight.startTime, deathTs - PRE_DEATH_WINDOW_MS);
  const [damageEvents, buffEvents] = await Promise.all([
    fetchTargetEvents(code, [fight.id], windowStart, deathTs, 'DamageTaken', death.actorId, fresh),
    fetchTargetEvents(code, [fight.id], fight.startTime, deathTs, 'Buffs', death.actorId, fresh),
  ]);

  const uses = castsByFight.get(fight.id) ?? [];
  const actorById = new Map(actors.map((a) => [a.id, a]));
  return buildDeathDetail({
    death, fightStart: fight.startTime, deathTs, damageEvents, buffEvents, kit, resolveAbility,
    victimCasts: uses.filter((u) => u.actorId === death.actorId),
    externalsOnVictim: uses.filter((u) => u.category === 'defensive_external' && u.targetId === death.actorId),
    actorName: (id) => actorById.get(id)?.name,
    heroSpec: actorById.get(death.actorId)?.heroSpec,
    encounterName: encounter.name,
  });
}
