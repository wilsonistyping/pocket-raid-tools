import type { WclEvent } from '@raid/core';
import { ENEMY_CASTS_QUERY, EVENTS_BY_ACTOR_QUERY, EVENTS_QUERY } from '../wcl/queries.js';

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
    if (!page || !Array.isArray(page.data)) throw new Error('Missing ' + type + ' event page');
    for (const event of page.data) {
      if (!event || !Number.isFinite(event.timestamp)) throw new Error('Invalid ' + type + ' event');
      all.push(event);
    }
    const next = page.nextPageTimestamp;
    if (next === null) return all;
    if (!Number.isFinite(next) || next <= start || next > end) {
      throw new Error('Invalid ' + type + ' event cursor');
    }
    start = next;
  }
  throw new Error('Incomplete ' + type + ' stream after 200 pages');
}
