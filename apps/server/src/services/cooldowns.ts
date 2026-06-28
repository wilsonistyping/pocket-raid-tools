import { buildEncounterCooldownTimeline } from '@raid/core';
import type { WclEvent, Role, EncounterCooldownTimeline, DeathRecord } from '@raid/core';
import { wclRequest } from '../wcl/client.js';
import { EVENTS_QUERY, PLAYER_DETAILS_QUERY } from '../wcl/queries.js';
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
async function fetchEvents(
  code: string,
  fightIDs: number[],
  start: number,
  end: number,
  dataType: 'Casts' | 'Deaths',
  filter: string | null,
): Promise<WclEvent[]> {
  const all: WclEvent[] = [];
  let cursor = start;
  for (let page = 0; page < 200; page++) {
    const data = await wclRequest<EventsQueryResult>(EVENTS_QUERY, {
      code,
      start: cursor,
      end,
      fightIDs,
      dataType,
      filter,
    });
    const events = data.reportData.report?.events;
    if (!events) break;
    all.push(...events.data);
    if (events.nextPageTimestamp == null) break;
    cursor = events.nextPageTimestamp;
  }
  return all;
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
async function getRoleMap(code: string, fightIDs: number[]): Promise<Map<number, Role>> {
  const map = new Map<number, Role>();
  try {
    const res = await wclRequest<PlayerDetailsResult>(PLAYER_DETAILS_QUERY, { code, fightIDs });
    const pd = res.reportData.report?.playerDetails?.data?.playerDetails;
    for (const p of pd?.tanks ?? []) map.set(p.id, 'tank');
    for (const p of pd?.healers ?? []) map.set(p.id, 'healer');
    for (const p of pd?.dps ?? []) map.set(p.id, 'dps');
  } catch {
    // roles are best-effort; timeline still renders without them
  }
  return map;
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
): Promise<EncounterCooldownTimeline> {
  const meta = await getReportMeta(code);
  const encounter = meta.encounters.find((e) => e.encounterID === encounterID);
  if (!encounter) {
    throw new Error(`Encounter ${encounterID} not found in report ${code}`);
  }

  const abilityMap = loadAbilityMap();
  const ids = [...abilityMap.keys()];
  const filter = ids.length ? `ability.id in (${ids.join(', ')})` : null;

  const fightIDs = encounter.pulls.map((f) => f.id);
  const start = Math.min(...encounter.pulls.map((f) => f.startTime));
  const end = Math.max(...encounter.pulls.map((f) => f.endTime));

  const [castEvents, deathEvents, roleMap] = await Promise.all([
    fetchEvents(code, fightIDs, start, end, 'Casts', filter),
    fetchEvents(code, fightIDs, start, end, 'Deaths', null),
    getRoleMap(code, fightIDs),
  ]);

  const eventsByPull = groupByFight(castEvents);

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
    (id) => abilityMap.get(id),
    { roleMap, deathsByPull },
  );
}
