import {
  buildDeathList,
  buildDeathDetail,
  normalizeCasts,
  isDefenseCategory,
  PRE_DEATH_WINDOW_MS,
} from '@raid/core';
import type { WclEvent, WclDeathEntry, EncounterDeaths, DeathReport, AbilityDef } from '@raid/core';
import { wclRequest } from '../wcl/client.js';
import { DEATHS_TABLE_QUERY, TARGET_EVENTS_QUERY } from '../wcl/queries.js';
import { loadAbilityMap } from '../cache/db.js';
import { getReportMeta } from './report.js';
import { fetchEvents, getRoleMap, makeAbilityResolver } from './cooldowns.js';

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

/** Pull a target-scoped event stream (DamageTaken/Buffs), following pagination. */
async function fetchTargetEvents(
  code: string,
  fightIDs: number[],
  start: number,
  end: number,
  dataType: 'DamageTaken' | 'Buffs',
  hostility: 'Enemies' | 'Friendlies',
  targetID: number,
  cache: boolean,
): Promise<WclEvent[]> {
  const all: WclEvent[] = [];
  let cursor = start;
  for (let page = 0; page < 50; page++) {
    const res = await wclRequest<TargetEventsResult>(
      TARGET_EVENTS_QUERY,
      { code, start: cursor, end, fightIDs, dataType, hostility, targetID },
      { cache },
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
 * M2 list tier: every death of an encounter with killing blow, overkill, phase, damage
 * breakdown, and the cheap (table-only) preventability signals. The Deaths table is queried
 * per-fight (the all-fights table caps its entry count) and each fight's table is cached, so
 * the detail tier reuses it for free.
 */
export async function getEncounterDeaths(
  code: string,
  encounterID: number,
  opts: { fresh?: boolean } = {},
): Promise<EncounterDeaths> {
  const cache = !opts.fresh;
  const meta = await getReportMeta(code, { cache });
  const encounter = meta.encounters.find((e) => e.encounterID === encounterID);
  if (!encounter) throw new Error(`Encounter ${encounterID} not found in report ${code}`);

  const fightIDs = encounter.pulls.map((f) => f.id);
  const roleMap = await getRoleMap(code, fightIDs, cache);

  const entriesByFight = new Map<number, WclDeathEntry[]>();
  await mapLimit(encounter.pulls, 6, async (fight) => {
    const res = await wclRequest<DeathsTableResult>(
      DEATHS_TABLE_QUERY,
      { code, start: fight.startTime, end: fight.endTime, fightIDs: [fight.id] },
      { cache },
    );
    entriesByFight.set(fight.id, res.reportData.report?.table?.data?.entries ?? []);
  });

  return buildDeathList({ encounter, actors: meta.actors, entriesByFight, roleMap });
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
  opts: { fresh?: boolean } = {},
): Promise<DeathReport> {
  const cache = !opts.fresh;
  const list = await getEncounterDeaths(code, encounterID, opts);
  const death = list.deaths.find((d) => d.key === key);
  if (!death) throw new Error(`Death ${key} not found in encounter ${encounterID}`);

  const meta = await getReportMeta(code, { cache });
  const encounter = meta.encounters.find((e) => e.encounterID === encounterID)!;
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

  // Per-death windows (new queries, cached).
  const [damageEvents, buffEvents] = await Promise.all([
    fetchTargetEvents(code, [fight.id], windowStart, deathTs, 'DamageTaken', 'Enemies', death.actorId, cache),
    fetchTargetEvents(code, [fight.id], fight.startTime, deathTs, 'Buffs', 'Friendlies', death.actorId, cache),
  ]);

  // Reuse the all-fights tracked-cast stream (identical query to the cooldown view → cache hit).
  const ids = [...abilityMap.keys()];
  const filter = ids.length ? `ability.id in (${ids.join(', ')})` : null;
  const start = Math.min(...encounter.pulls.map((f) => f.startTime));
  const end = Math.max(...encounter.pulls.map((f) => f.endTime));
  const castEvents = await fetchEvents(code, encounter.pulls.map((f) => f.id), start, end, 'Casts', filter, cache);
  const uses = normalizeCasts(
    castEvents.filter((e) => e.fight === fight.id),
    { pullId: fight.id, pullStart: fight.startTime, resolve },
  );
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
  });
}
