import { buildEncounterCooldownTimeline } from '@raid/core';
import type { Fight, WclEvent, EncounterCooldownTimeline } from '@raid/core';
import { wclRequest } from '../wcl/client.js';
import { EVENTS_QUERY } from '../wcl/queries.js';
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

/** Pull all cast events for one fight, following pagination, filtered to `filterExpression`. */
async function fetchCastEvents(code: string, fight: Fight, filter: string): Promise<WclEvent[]> {
  const all: WclEvent[] = [];
  let start = fight.startTime;

  // Bound the loop defensively; a single fight should never need many pages here.
  for (let page = 0; page < 50; page++) {
    const data = await wclRequest<EventsQueryResult>(EVENTS_QUERY, {
      code,
      start,
      end: fight.endTime,
      fightID: fight.id,
      filter,
    });
    const events = data.reportData.report?.events;
    if (!events) break;
    all.push(...events.data);
    if (events.nextPageTimestamp == null) break;
    start = events.nextPageTimestamp;
  }
  return all;
}

/**
 * Build the v1 payload: every tracked cooldown use, per player, across every pull of an
 * encounter. We filter server-side to the taxonomy's ability IDs so each query is cheap.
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
  const filter = ids.length ? `ability.id in (${ids.join(', ')})` : undefined;

  const eventsByPull = new Map<number, WclEvent[]>();
  for (const fight of encounter.pulls) {
    eventsByPull.set(fight.id, await fetchCastEvents(code, fight, filter ?? ''));
  }

  return buildEncounterCooldownTimeline(
    encounter,
    meta.actors,
    eventsByPull,
    (id) => abilityMap.get(id),
  );
}
