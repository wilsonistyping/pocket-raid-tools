import { randomUUID } from 'node:crypto';
import type { EncounterGroup, ReportMeta, WclEvent } from '@raid/core';
import { getCache, setCacheBatch } from '../cache/db.js';
import { cacheKey, wclRequest } from '../wcl/client.js';
import { RAID_EVENTS_QUERY } from '../wcl/queries.js';
import { readEventStream, type EventRange, type EventResponse, type ReadPage } from './eventPages.js';

type Streams = [casts: WclEvent[], deaths: WclEvent[], boss: WclEvent[]];
interface Batch {
  range: EventRange;
  packed: boolean;
  version: string;
  /** Only fights WCL marked finished when we read the pages, including fights with zero events. */
  complete: Record<number, string>;
}
interface RaidIndex {
  revision: number;
  segments: number;
  endTime: number;
  batches: Batch[];
}

/** Cold loads run the three streams in parallel. A partial update normally fits in one request. */
async function readBatch(
  batch: Batch, read: ReadPage, castFilter: string | null, bossFilter: string | null,
): Promise<Streams> {
  const { range } = batch;
  const first = batch.packed
    ? (await read(RAID_EVENTS_QUERY, { ...range, castFilter, bossFilter })).reportData.report
    : null;
  if (batch.packed && (!first?.casts || !first.deaths || !first.boss)) {
    throw new Error('Incomplete raid events response');
  }
  return Promise.all([
    readEventStream(read, range, 'Casts', castFilter, undefined, first?.casts),
    readEventStream(read, range, 'Deaths', null, undefined, first?.deaths),
    readEventStream(read, range, 'EnemyCasts', bossFilter, undefined, first?.boss),
  ]);
}

function previousBatches(key: string, meta: ReportMeta): Batch[] {
  const raw = getCache(key);
  if (!raw || meta.revision == null || meta.segments == null) return [];
  try {
    const prior: RaidIndex = JSON.parse(raw);
    // During append-only uploads the counters can advance together. A revision change
    // without matching new segments can mean a re-export of earlier events.
    const revisions = meta.revision - prior.revision;
    const segments = meta.segments - prior.segments;
    if (meta.endTime < prior.endTime || segments < 0 || revisions < 0) return [];
    if (revisions !== 0 && (revisions !== segments || meta.endTime === prior.endTime)) return [];
    return Array.isArray(prior.batches) ? prior.batches : [];
  } catch {
    return [];
  }
}

// Share one complete operation, including continuations. An older, slower read must never
// overwrite a newer snapshot or the result of a manual refresh.
interface Flight { tag: string; fresh: boolean; result: Promise<Streams> }
const flights = new Map<string, Flight>();

export async function getRaidEvents(
  meta: ReportMeta, encounter: EncounterGroup, castFilter: string | null, bossFilter: string | null, fresh: boolean,
): Promise<Streams> {
  const { code } = meta;
  const { pulls, encounterID, difficulty } = encounter;
  const key = cacheKey('raid-events-v1', { code, encounterID, difficulty });
  const tag = cacheKey(RAID_EVENTS_QUERY, [meta.snapshot, pulls, castFilter, bossFilter]);
  const completed = new Map<number, string>();
  for (const fight of pulls) {
    if (fight.inProgress === false) completed.set(fight.id, cacheKey('fight', fight));
  }

  const batches: Batch[] = [];
  const covered = new Set<number>();
  const result: Streams = [[], [], []];
  for (const prior of fresh ? [] : previousBatches(key, meta)) {
    // Replay the exact original range with today's filters. Replaced, evicted, or differently
    // filtered pages invalidate their entire batch, never just one stream or continuation.
    if (!prior?.complete || !prior.version || prior.range?.code !== code) continue;
    const keep = Object.entries(prior.complete).filter(([id, signature]) =>
      !covered.has(Number(id)) && signature === completed.get(Number(id)),
    );
    if (!keep.length) continue;
    const ids = new Set(keep.map(([id]) => Number(id)));
    let streams: Streams;
    try {
      streams = await readBatch(prior, async (query, vars) => {
        const value = getCache(cacheKey(query, vars), undefined, prior.version);
        if (!value) throw new Error('Raid page no longer cached');
        return JSON.parse(value);
      }, castFilter, bossFilter);
    } catch {
      // Missing or corrupt cached coverage is repaired in the same read as any new pulls.
      continue;
    }
    for (const [i, events] of streams.entries()) {
      for (const e of events) if (e.fight != null && ids.has(e.fight)) result[i]!.push(e);
    }
    for (const id of ids) covered.add(id);
    batches.push({ ...prior, complete: Object.fromEntries(keep) });
  }

  const missing = pulls.filter((f) => !covered.has(f.id));
  if (!missing.length) return result;
  const active = flights.get(key);
  if (active?.tag === tag && (!fresh || active.fresh)) return active.result;

  const version = randomUUID();
  const batch: Batch = {
    range: {
      code, start: Math.min(...missing.map((f) => f.startTime)), end: Math.max(...missing.map((f) => f.endTime)),
      fightIDs: missing.map((f) => f.id),
    },
    packed: covered.size > 0,
    version,
    complete: Object.fromEntries(missing.filter((f) => completed.has(f.id)).map((f) => [f.id, completed.get(f.id)!])),
  };
  const pending = new Map<string, string>();
  const fetchPage: ReadPage = async (query, vars) => {
    // These are the ordinary raw query keys. Stage each result locally until all streams end.
    const data = await wclRequest<EventResponse>(query, vars, { cache: false });
    pending.set(cacheKey(query, vars), JSON.stringify(data));
    return data;
  };
  const flight: Flight = {
    tag, fresh,
    result: readBatch(batch, fetchPage, castFilter, bossFilter).then((streams) => {
      if (flights.get(key) === flight && meta.revision != null && meta.segments != null) {
        const index: RaidIndex = {
          revision: meta.revision, segments: meta.segments, endTime: meta.endTime, batches: [...batches, batch],
        };
        pending.set(key, JSON.stringify(index));
        setCacheBatch(pending, version);
      }
      return [result[0].concat(streams[0]), result[1].concat(streams[1]), result[2].concat(streams[2])];
    }),
  };
  flights.set(key, flight);
  try {
    return await flight.result;
  } finally {
    if (flights.get(key) === flight) flights.delete(key);
  }
}
