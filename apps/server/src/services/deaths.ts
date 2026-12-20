import {
  buildDeathList,
  buildDeathDetail,
  normalizeCasts,
  observedBuilds,
  PRE_DEATH_WINDOW_MS,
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
import { loadAbilityMap, type CacheVersion } from '../cache/db.js';
import { getEncounterMeta } from './report.js';
import { analysisVersion } from './raidEvents.js';
import {
  fetchEvents, followEventPages, getAnalysisStreams, getDeathsByPull, getRoleMap, groupByFight, makeAbilityResolver, trackedCastFilter, validEvent,
} from './cooldowns.js';

interface DeathsTableResult {
  reportData: {
    report: {
      table: { data?: { entries?: WclDeathEntry[] } } | null;
    } | null;
  };
}

const tableEntries = (res: DeathsTableResult | undefined) => res?.reportData?.report?.table?.data?.entries;

/** The list reads every icon as text: the spec from `Class-Spec`, the rest as icon slugs. */
const optionalText = (value: unknown) => value == null || typeof value === 'string';

function validDeath(row: WclDeathEntry): boolean {
  if (!Number.isSafeInteger(row?.id) || !Number.isSafeInteger(row.fight) || !Number.isFinite(row.timestamp)) return false;
  const { abilities, sources } = row.damage ?? {};
  return optionalText(row.icon) && optionalText(row.killingBlow?.abilityIcon) &&
    (row.events == null || (Array.isArray(row.events) && row.events.every((e) =>
      validEvent(e) && optionalText(e.ability?.abilityIcon)))) &&
    (abilities == null || (Array.isArray(abilities) && abilities.every((a) =>
      Number.isSafeInteger(a?.guid) && Number.isFinite(a.total) && optionalText(a.icon)))) &&
    (sources == null || (Array.isArray(sources) && sources.every((s) => s != null)));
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
function fetchTargetEvents(
  code: string,
  fightIDs: number[],
  start: number,
  end: number,
  dataType: 'DamageTaken' | 'Buffs',
  victimId: number,
  fresh: boolean,
  raid: boolean,
  version?: CacheVersion,
): Promise<WclEvent[]> {
  return followEventPages(
    TARGET_EVENTS_QUERY,
    (cursor) => ({ code, start: cursor, end, fightIDs, dataType, sourceID: victimId }),
    start,
    fresh,
    raid ? true : 'pageOnly', validEvent, version,
  );
}

type DeathOptions = { fresh?: boolean; difficulty?: number };

/** The key is not `pullId:actorId:offsetMs`. The route answers 400. */
export class DeathKeyError extends Error {}
/** A well-formed key names a death the log no longer holds. The route answers 404. */
export class DeathNotFoundError extends Error {}
class PullNotFoundError extends Error {}

/** Reuse the exact timeline and loadout cache keys. Detail needs only its own fight's table. */
async function loadDeaths(code: string, encounterID: number, opts: DeathOptions, onlyPullId?: number) {
  const fresh = opts.fresh ?? false;
  const { meta, encounter, roles } = await getEncounterMeta(code, encounterID, opts);
  const pulls = encounter.pulls.filter((f) => onlyPullId == null || f.id === onlyPullId);
  if (!pulls.length) throw new PullNotFoundError('Pull not found in this encounter');

  const fightIDs = encounter.pulls.map((f) => f.id);
  const start = encounter.pulls[0]!.startTime;
  const end = Math.max(...encounter.pulls.map((f) => f.endTime));
  const abilityMap = loadAbilityMap();
  const resolve = makeAbilityResolver(meta, abilityMap);
  const spells = new Map(meta.abilities.map((a) => [a.gameID, a]));
  const kit = [...abilityMap.keys()].map((id) => resolve(id)!);
  const strict = encounter.kind === 'raid';
  const entriesByFight = new Map<number, WclDeathEntry[]>();
  const streams = getAnalysisStreams(meta, encounter, fresh, abilityMap);
  const version = analysisVersion(meta, encounter);
  const [roleMap, castEvents, markersByFight, combatants] = await Promise.all([
    roles ?? getRoleMap(code, fightIDs, fresh, strict, meta.snapshot),
    streams ? streams.then(([casts]) => casts)
      : fetchEvents(code, fightIDs, start, end, 'Casts', trackedCastFilter(abilityMap), fresh, { strict, version }),
    getDeathsByPull(code, encounter, fresh, { streams, version }),
    // Missing build data only removes cross-pull evidence. Casts on this pull still stand.
    encounter.kind === 'raid'
      ? fetchEvents(code, fightIDs, start, end, 'CombatantInfo', null, fresh, { strict, version }).catch(() => [])
      : Promise.resolve([]),
    mapLimit(pulls, 6, async (fight) => {
      const res = await wclRequest<DeathsTableResult>(
        DEATHS_TABLE_QUERY,
        { code, start: fight.startTime, end: fight.endTime, fightIDs: [fight.id] },
        {
          refresh: fresh, version: analysisVersion(meta, encounter, fight),
          validate: (r) => {
            const entries = tableEntries(r);
            if (!Array.isArray(entries)) return `Missing death table for fight ${fight.id}`;
            if (strict && !entries.every(validDeath)) return `Invalid death table for fight ${fight.id}`;
          },
        },
      );
      entriesByFight.set(fight.id, tableEntries(res)!);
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
  return { list, encounter, meta, actors: meta.actors, resolveAbility, castsByFight, combatants, kit };
}

export async function getEncounterDeaths(
  code: string, encounterID: number, opts: DeathOptions = {},
): Promise<EncounterDeaths> {
  return (await loadDeaths(code, encounterID, opts)).list;
}

export async function getDeathDetail(
  code: string, encounterID: number, key: string, opts: DeathOptions = {},
): Promise<DeathReport> {
  if (!/^\d+:\d+:\d+$/.test(key)) throw new DeathKeyError('Invalid death key');
  const fresh = opts.fresh ?? false;
  const notFound = () => new DeathNotFoundError(`Death ${key} not found in encounter ${encounterID}`);
  const { list, encounter, meta, actors, resolveAbility, castsByFight, combatants, kit } =
    await loadDeaths(code, encounterID, opts, Number(key.split(':')[0])).catch((err) => {
      throw err instanceof PullNotFoundError ? notFound() : err;
    });
  const death = list.deaths.find((d) => d.key === key);
  if (!death) throw notFound();
  const fight = encounter.pulls.find((f) => f.id === death.pullId)!;
  const deathTs = fight.startTime + death.offsetMs;
  const windowStart = Math.max(fight.startTime, deathTs - PRE_DEATH_WINDOW_MS);
  const raid = encounter.kind === 'raid';
  const version = analysisVersion(meta, encounter, fight);
  const [damageEvents, buffEvents] = await Promise.all([
    fetchTargetEvents(code, [fight.id], windowStart, deathTs, 'DamageTaken', death.actorId, fresh, raid, version),
    fetchTargetEvents(code, [fight.id], fight.startTime, deathTs, 'Buffs', death.actorId, fresh, raid, version),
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
    observedOn: observedBuilds(combatants, castsByFight, new Map(encounter.pulls.map((f, i) => [f.id, i + 1]))),
  });
}
