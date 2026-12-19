import {
  buildDeathList,
  buildDeathDetail,
  normalizeCasts,
  isDefenseCategory,
  PRE_DEATH_WINDOW_MS,
  findEncounterGroup,
} from '@raid/core';
import type {
  WclEvent,
  WclDeathEntry,
  EncounterGroup,
  CooldownUse,
  AbilityResolver,
  EncounterDeaths,
  DeathReport,
  AbilityDef,
} from '@raid/core';
import { wclRequest } from '../wcl/client.js';
import { DEATHS_TABLE_QUERY, TARGET_EVENTS_QUERY } from '../wcl/queries.js';
import { loadAbilityMap } from '../cache/db.js';
import { getReportMeta } from './report.js';
import { fetchEvents, getDeathsByPull, getRoleMap, makeAbilityResolver } from './cooldowns.js';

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
    if (!events) break;
    all.push(...events.data);
    if (events.nextPageTimestamp == null) break;
    cursor = events.nextPageTimestamp;
  }
  return all;
}

/**
 * The encounter's tracked casts, normalized per pull. Reuses the *exact* all-fights Casts query
 * the cooldown view issues, so it's a cache hit whenever cooldowns were loaded — and cached for
 * the deaths view otherwise. Used for available-but-unused + external reasoning.
 */
async function loadCastsByFight(
  code: string,
  encounter: EncounterGroup,
  resolve: AbilityResolver,
  abilityIds: number[],
  fresh: boolean,
): Promise<Map<number, CooldownUse[]>> {
  const filter = abilityIds.length ? `ability.id in (${abilityIds.join(', ')})` : null;
  const start = Math.min(...encounter.pulls.map((f) => f.startTime));
  const end = Math.max(...encounter.pulls.map((f) => f.endTime));
  const castEvents = await fetchEvents(
    code,
    encounter.pulls.map((f) => f.id),
    start,
    end,
    'Casts',
    filter,
    fresh,
  );
  const byFight = new Map<number, CooldownUse[]>();
  for (const fight of encounter.pulls) {
    byFight.set(
      fight.id,
      normalizeCasts(
        castEvents.filter((e) => e.fight === fight.id),
        { pullId: fight.id, pullStart: fight.startTime, resolve },
      ),
    );
  }
  return byFight;
}

/**
 * M2 list tier: every death of an encounter with killing blow, overkill, phase, damage breakdown,
 * and a real (filterable) preventability — computed from the Deaths table + the cached cast stream
 * + taxonomy. The Deaths table is queried per-fight (the all-fights table caps its entry count) and
 * each fight's table is cached, so the detail tier reuses it for free.
 */
export async function getEncounterDeaths(
  code: string,
  encounterID: number,
  opts: { fresh?: boolean; difficulty?: number } = {},
): Promise<EncounterDeaths> {
  const fresh = opts.fresh ?? false;
  const meta = await getReportMeta(code, { fresh });
  const encounter = findEncounterGroup(meta.encounters, encounterID, opts.difficulty);
  if (!encounter) throw new Error(`Encounter ${encounterID} not found in report ${code}`);

  const fightIDs = encounter.pulls.map((f) => f.id);
  const abilityMap = loadAbilityMap();
  const resolve = makeAbilityResolver(meta, abilityMap);
  const kit = [...abilityMap.values()].filter((d) => isDefenseCategory(d.category));

  const [roleMap, castsByFight, markersByFight] = await Promise.all([
    getRoleMap(code, fightIDs, fresh),
    loadCastsByFight(code, encounter, resolve, [...abilityMap.keys()], fresh),
    getDeathsByPull(code, encounter, fresh),
  ]);

  const entriesByFight = new Map<number, WclDeathEntry[]>();
  await mapLimit(encounter.pulls, 6, async (fight) => {
    const res = await wclRequest<DeathsTableResult>(
      DEATHS_TABLE_QUERY,
      { code, start: fight.startTime, end: fight.endTime, fightIDs: [fight.id] },
      { refresh: fresh },
    );
    entriesByFight.set(fight.id, res.reportData.report?.table?.data?.entries ?? []);
  });

  const spells = new Map(meta.abilities.map((a) => [a.gameID, a]));
  return buildDeathList({
    encounter, actors: meta.actors, entriesByFight, castsByFight, kit, roleMap, markersByFight,
    resolveAbility: (id) => spells.get(id),
  });
}

/**
 * M2 detail tier: enrich one death (the pre-death damage sequence, active/available survival
 * tools, full preventability rollup). The Deaths-table + cast streams are reused from the list
 * tier's cache; only the per-death DamageTaken + Buffs windows are new (and themselves cached).
 */
export async function getDeathDetail(
  code: string,
  encounterID: number,
  key: string,
  opts: { fresh?: boolean; difficulty?: number } = {},
): Promise<DeathReport> {
  const fresh = opts.fresh ?? false;
  const list = await getEncounterDeaths(code, encounterID, opts);
  const death = list.deaths.find((d) => d.key === key);
  if (!death) throw new Error(`Death ${key} not found in encounter ${encounterID}`);

  const meta = await getReportMeta(code, { fresh });
  const encounter = findEncounterGroup(meta.encounters, encounterID, opts.difficulty)!;
  const fight = encounter.pulls.find((f) => f.id === death.pullId);
  if (!fight) throw new Error(`Pull ${death.pullId} not found`);

  const deathTs = fight.startTime + death.offsetMs;
  const windowStart = Math.max(fight.startTime, deathTs - PRE_DEATH_WINDOW_MS);

  const abilityMap = loadAbilityMap();
  const resolve = makeAbilityResolver(meta, abilityMap);
  // Boss/raid abilities aren't in the taxonomy — resolve their names/icons from masterData
  // (current per-patch, never from memory).
  const wclAbility = new Map(meta.abilities.map((a) => [a.gameID, a]));
  const resolveAbility = (id: number): AbilityDef | { name?: string; icon?: string } | undefined => {
    const live = wclAbility.get(id);
    return live ? { name: live.name, icon: live.icon } : abilityMap.get(id);
  };
  const actorNameMap = new Map(meta.actors.map((a) => [a.id, a.name]));
  const actorName = (id: number) => actorNameMap.get(id);

  // Per-death windows (new queries, cached) + the reused all-fights cast stream (cache hit).
  const [damageEvents, buffEvents, castsByFight] = await Promise.all([
    fetchTargetEvents(code, [fight.id], windowStart, deathTs, 'DamageTaken', death.actorId, fresh),
    fetchTargetEvents(code, [fight.id], fight.startTime, deathTs, 'Buffs', death.actorId, fresh),
    loadCastsByFight(code, encounter, resolve, [...abilityMap.keys()], fresh),
  ]);

  const uses = castsByFight.get(fight.id) ?? [];
  const victimCasts = uses.filter((u) => u.actorId === death.actorId);
  const externalsOnVictim = uses.filter(
    (u) => u.category === 'defensive_external' && u.targetId === death.actorId && u.actorId !== death.actorId,
  );

  // Full defense kit (class-agnostic so other classes' externals resolve; core filters personal
  // tools to the victim's own class).
  const kit = [...abilityMap.values()].filter((d) => isDefenseCategory(d.category));

  return buildDeathDetail({
    death,
    fightStart: fight.startTime,
    deathTs,
    damageEvents,
    buffEvents,
    victimCasts,
    externalsOnVictim,
    kit,
    resolveAbility,
    actorName,
    encounterName: encounter.name,
  });
}
