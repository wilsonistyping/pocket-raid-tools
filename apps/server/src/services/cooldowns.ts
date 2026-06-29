import { buildEncounterCooldownTimeline, bossAbilitiesFor } from '@raid/core';
import type {
  WclEvent,
  Role,
  AbilityDef,
  BossAbilityDef,
  ReportMeta,
  EncounterCooldownTimeline,
  DeathRecord,
} from '@raid/core';
import { wclRequest } from '../wcl/client.js';
import { EVENTS_QUERY, ENEMY_CASTS_QUERY, PLAYER_DETAILS_QUERY } from '../wcl/queries.js';
import { loadAbilityMap } from '../cache/db.js';
import { getReportMeta } from './report.js';

interface EventsQueryResult {
  reportData: {
    report: {
      events: {
        data: WclEvent[];
        nextPageTimestamp: number | null;
      };
    } | null;
  };
}

/** Pull all events of one dataType across a set of fights, following pagination. */
export async function fetchEvents(
  code: string,
  fightIDs: number[],
  start: number,
  end: number,
  dataType: 'Casts' | 'Deaths',
  filter: string | null,
  cache: boolean,
): Promise<WclEvent[]> {
  const all: WclEvent[] = [];
  let cursor = start;
  for (let page = 0; page < 200; page++) {
    const data = await wclRequest<EventsQueryResult>(
      EVENTS_QUERY,
      {
        code,
        start: cursor,
        end,
        fightIDs,
        dataType,
        filter,
      },
      { cache },
    );
    const events = data.reportData.report?.events;
    if (!events) break;
    all.push(...events.data);
    if (events.nextPageTimestamp == null) break;
    cursor = events.nextPageTimestamp;
  }
  return all;
}

/** Pull enemy (boss/add) cast events across a set of fights, following pagination. */
async function fetchEnemyCasts(
  code: string,
  fightIDs: number[],
  start: number,
  end: number,
  filter: string | null,
  cache: boolean,
): Promise<WclEvent[]> {
  const all: WclEvent[] = [];
  let cursor = start;
  for (let page = 0; page < 200; page++) {
    const data = await wclRequest<EventsQueryResult>(
      ENEMY_CASTS_QUERY,
      { code, start: cursor, end, fightIDs, filter },
      { cache },
    );
    const events = data.reportData.report?.events;
    if (!events) break;
    all.push(...events.data);
    if (events.nextPageTimestamp == null) break;
    cursor = events.nextPageTimestamp;
  }
  return all;
}

/**
 * Resolve a boss spellID to its tracked-mechanic def, preferring WCL `masterData` name/icon
 * (current per-patch) over the lorrgs-sourced seed cosmetics — the same currency rule as player
 * abilities (spec §7). Returns undefined for enemy casts that aren't on the encounter's whitelist.
 */
function makeBossAbilityResolver(
  meta: ReportMeta,
  bossAbilities: BossAbilityDef[],
): (id: number) => BossAbilityDef | undefined {
  const seed = new Map(bossAbilities.map((b) => [b.spellId, b]));
  const wclAbility = new Map(meta.abilities.map((a) => [a.gameID, a]));
  return (id: number) => {
    const def = seed.get(id);
    if (!def) return undefined;
    const live = wclAbility.get(id);
    if (!live) return def;
    return { ...def, name: live.name ?? def.name, icon: live.icon ?? def.icon };
  };
}

interface PlayerDetailsResult {
  reportData: {
    report: {
      playerDetails: {
        data?: { playerDetails?: { tanks?: RawPlayer[]; healers?: RawPlayer[]; dps?: RawPlayer[] } };
      } | null;
    } | null;
  };
}
interface RawPlayer {
  id: number;
  name: string;
}

/** Map actorId -> role from WCL playerDetails for a set of fights. */
export async function getRoleMap(
  code: string,
  fightIDs: number[],
  cache: boolean,
): Promise<Map<number, Role>> {
  const map = new Map<number, Role>();
  try {
    const res = await wclRequest<PlayerDetailsResult>(
      PLAYER_DETAILS_QUERY,
      { code, fightIDs },
      { cache },
    );
    const pd = res.reportData.report?.playerDetails?.data?.playerDetails;
    for (const p of pd?.tanks ?? []) map.set(p.id, 'tank');
    for (const p of pd?.healers ?? []) map.set(p.id, 'healer');
    for (const p of pd?.dps ?? []) map.set(p.id, 'dps');
  } catch {
    // roles are best-effort; timeline still renders without them
  }
  return map;
}

/**
 * Build an ability resolver that prefers WCL `masterData` names/icons (current per-patch) over
 * the seed cosmetics, falling back to the taxonomy entry. Shared by the cooldown and death
 * services so both render current icons without per-slug guesswork (spec §7).
 */
export function makeAbilityResolver(
  meta: ReportMeta,
  abilityMap: Map<number, AbilityDef>,
): (id: number) => AbilityDef | undefined {
  const wclAbility = new Map(meta.abilities.map((a) => [a.gameID, a]));
  // Alias id -> the canonical def it folds into (e.g. every health-potion variant -> one "Health
  // Potion"), built once so a cast of any variant resolves to the single shared marker/icon.
  const aliasIndex = new Map<number, AbilityDef>();
  for (const def of abilityMap.values()) {
    for (const alias of def.aliases ?? []) aliasIndex.set(alias, def);
  }
  return (id: number) => {
    const def = abilityMap.get(id) ?? aliasIndex.get(id);
    if (!def) return undefined;
    // Folded entries and consumables keep their canonical id + generic NAME (one stable identity for
    // grouping/filtering), but each cast carries the ACTUAL variant's icon so the timeline shows what
    // was really used (Light's Potential vs Potion of Recklessness). The curated seed icon is only the
    // filter's representative; markers prefer the live per-variant icon.
    if (def.aliases?.length || def.category === 'consumable') {
      const live = wclAbility.get(id);
      return live?.icon ? { ...def, icon: live.icon } : def;
    }
    const live = wclAbility.get(id);
    if (!live) return def;
    return { ...def, name: live.name ?? def.name, icon: live.icon ?? def.icon };
  };
}

function groupByFight(events: WclEvent[]): Map<number, WclEvent[]> {
  const byFight = new Map<number, WclEvent[]>();
  for (const e of events) {
    if (e.fight == null) continue;
    const list = byFight.get(e.fight);
    if (list) list.push(e);
    else byFight.set(e.fight, [e]);
  }
  return byFight;
}

/**
 * Build the M1 payload: every tracked cooldown use, per player, across every pull of an
 * encounter, plus roles, phases, and deaths. Casts and deaths are each fetched in a single
 * batched query across all fights (cheap on rate-limit points; cached thereafter).
 */
export async function getEncounterCooldowns(
  code: string,
  encounterID: number,
  opts: { fresh?: boolean } = {},
): Promise<EncounterCooldownTimeline> {
  // For an in-progress (live) report, `fresh` bypasses the cache so newly-uploaded pulls show.
  const cache = !opts.fresh;
  const meta = await getReportMeta(code, { cache });
  const encounter = meta.encounters.find((e) => e.encounterID === encounterID);
  if (!encounter) {
    throw new Error(`Encounter ${encounterID} not found in report ${code}`);
  }

  const abilityMap = loadAbilityMap();
  // Include alias ids (folded consumable variants) so WCL returns their casts; the resolver maps each
  // back to its canonical def.
  const aliasIds = [...abilityMap.values()].flatMap((d) => d.aliases ?? []);
  const ids = [...abilityMap.keys(), ...aliasIds];
  const filter = ids.length ? `ability.id in (${ids.join(', ')})` : null;

  const resolve = makeAbilityResolver(meta, abilityMap);

  // Boss major-ability whitelist for this encounter (comments.md #11). When present, fetch the
  // boss's casts (filtered to those ids) so the timeline can show a "Boss" mechanics row; skip
  // the extra query entirely for encounters with no tracked boss abilities.
  const bossAbilities = bossAbilitiesFor(encounterID);
  const bossResolve = bossAbilities.length ? makeBossAbilityResolver(meta, bossAbilities) : undefined;
  const bossFilter = bossAbilities.length
    ? `ability.id in (${bossAbilities.map((b) => b.spellId).join(', ')})`
    : null;

  const fightIDs = encounter.pulls.map((f) => f.id);
  const start = Math.min(...encounter.pulls.map((f) => f.startTime));
  const end = Math.max(...encounter.pulls.map((f) => f.endTime));

  const [castEvents, deathEvents, roleMap, bossCastEvents] = await Promise.all([
    fetchEvents(code, fightIDs, start, end, 'Casts', filter, cache),
    fetchEvents(code, fightIDs, start, end, 'Deaths', null, cache),
    getRoleMap(code, fightIDs, cache),
    bossFilter ? fetchEnemyCasts(code, fightIDs, start, end, bossFilter, cache) : Promise.resolve([]),
  ]);

  const eventsByPull = groupByFight(castEvents);
  const bossEventsByPull = groupByFight(bossCastEvents);

  // Deaths -> per-fight DeathRecord (offset relative to that fight's start).
  const fightStart = new Map(encounter.pulls.map((f) => [f.id, f.startTime]));
  const deathsByPull = new Map<number, DeathRecord[]>();
  for (const e of deathEvents) {
    if (e.fight == null || e.targetID == null) continue;
    const st = fightStart.get(e.fight);
    if (st == null) continue;
    const rec: DeathRecord = { actorId: e.targetID, offsetMs: Math.max(0, e.timestamp - st) };
    const list = deathsByPull.get(e.fight);
    if (list) list.push(rec);
    else deathsByPull.set(e.fight, [rec]);
  }

  return buildEncounterCooldownTimeline(
    encounter,
    meta.actors,
    eventsByPull,
    resolve,
    { roleMap, deathsByPull, bossEventsByPull, bossResolve },
  );
}
