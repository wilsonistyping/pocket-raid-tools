import type { WclEvent } from '@raid/core';
import { ENEMY_CASTS_QUERY, EVENTS_BY_ACTOR_QUERY, EVENTS_QUERY } from '../wcl/queries.js';

/** The two fields shared by all event types, including the Deaths table's embedded hits. */
export function validEvent(event: WclEvent): boolean {
  return Number.isFinite(event?.timestamp) && typeof event.type === 'string';
}

const CAST_TYPES = new Set(['cast', 'begincast', 'empowerstart', 'empowerend']);

/** Both cast streams need a caster. Damage groups by victim and can lack a source. */
export function validSpellRow(fightIDs: number[], stream: 'Casts' | 'DamageTaken') {
  const fights = new Set(fightIDs);
  return (event: WclEvent) => {
    if (!validEvent(event) || event.fight == null || !fights.has(event.fight) ||
        !Number.isSafeInteger(event.abilityGameID)) return false;
    if (stream === 'Casts') {
      return CAST_TYPES.has(event.type) && Number.isSafeInteger(event.sourceID) &&
        (event.targetID == null || Number.isSafeInteger(event.targetID));
    }
    return event.type === 'damage' && Number.isSafeInteger(event.targetID) &&
      (event.sourceID == null || Number.isSafeInteger(event.sourceID)) &&
      Number.isFinite(event.amount) &&
      (event.absorbed == null || Number.isFinite(event.absorbed)) &&
      (event.overkill == null || Number.isFinite(event.overkill));
  };
}

/** A death marker the timeline can place: the pull it ended and who died. */
export function validDeath(event: WclEvent): boolean {
  return validEvent(event) && Number.isSafeInteger(event.fight) && Number.isSafeInteger(event.targetID);
}

export interface EventPage {
  data: WclEvent[];
  nextPageTimestamp: number | null;
}

export interface EventRange {
  code: string;
  start: number;
  end: number;
  fightIDs: number[];
}

export type EventType = 'Casts' | 'Deaths' | 'DamageTaken' | 'Interrupts' | 'CombatantInfo';
export interface EventResponse {
  reportData: { report: Record<string, EventPage> | null };
}
export type ReadPage = (query: string, variables: Record<string, unknown>) => Promise<EventResponse>;

/**
 * A nonterminal page may be empty. Only an explicit null completes a stream. An aliased
 * first page can continue as a normal query with its own cursor and identical filters.
 */
export async function readEventStream(
  read: ReadPage,
  range: EventRange,
  type: EventType | 'EnemyCasts',
  filter: string | null,
  sourceID?: number,
  firstPage?: EventPage,
): Promise<WclEvent[]> {
  const query = type === 'EnemyCasts' ? ENEMY_CASTS_QUERY : sourceID == null ? EVENTS_QUERY : EVENTS_BY_ACTOR_QUERY;
  const { code, end, fightIDs } = range;
  const valid = type === 'Casts' || type === 'EnemyCasts' ? validSpellRow(fightIDs, 'Casts')
    : type === 'DamageTaken' ? validSpellRow(fightIDs, type)
    : type === 'Deaths' ? validDeath : validEvent;
  const all: WclEvent[] = [];
  let start = range.start;
  for (let n = 0; n < 200; n++) {
    // Preserve the variable order used by the existing raw response cache.
    const page = n === 0 && firstPage ? firstPage : (await read(query, {
      code, start, end, fightIDs,
      ...(type === 'EnemyCasts' ? {} : { dataType: type }),
      filter,
      ...(sourceID == null ? {} : { sourceID }),
    })).reportData.report?.events;
    if (!page || !Array.isArray(page.data) || page.nextPageTimestamp === undefined) {
      throw new Error('Warcraft Logs returned an incomplete events page or cursor');
    }
    for (const event of page.data) {
      if (!valid(event)) throw new Error('Warcraft Logs returned an invalid event');
      all.push(event);
    }
    const next = page.nextPageTimestamp;
    if (next === null) return all;
    if (!Number.isFinite(next) || next <= start || next > end) {
      throw new Error('Warcraft Logs events paging stopped advancing or returned an invalid cursor');
    }
    start = next;
  }
  throw new Error('Incomplete ' + type + ' stream after 200 pages');
}
