import { randomUUID } from 'node:crypto';
import type { EncounterGroup, Fight, ReportMeta, WclEvent } from '@raid/core';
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

/**
 * Load two pulls first, then at most three groups of roughly equal combat time. A long break
 * costs no events. Leave at least one whole fight for each remaining group. Below 30 minutes
 * of history the extra round trip is unlikely to pay off, so keep the single range.
 */
function coldRanges(pulls: Fight[]): Fight[][] {
  const history = pulls.slice(0, -2);
  const duration = (f: Fight) => f.endTime - f.startTime;
  let remaining = history.reduce((ms, f) => ms + duration(f), 0);
  if (history.length < 2 || remaining < 30 * 60_000) return [pulls];

  const ranges = [pulls.slice(-2)];
  let start = 0;
  for (let n = Math.min(history.length, remaining > 50 * 60_000 ? 3 : 2); n > 1; n--) {
    const target = remaining / n;
    let end = start + 1;
    let elapsed = duration(history[start]!);
    while (end <= history.length - n) {
      const next = elapsed + duration(history[end]!);
      if (Math.abs(next - target) >= Math.abs(elapsed - target)) break;
      elapsed = next;
      end++;
    }
    ranges.push(history.slice(start, end));
    remaining -= elapsed;
    start = end;
  }
  ranges.push(history.slice(start));
  return ranges;
}

/** A packed range gets the first page of all three streams in one request. */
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
  const ranges = fresh || covered.size ? [missing] : coldRanges(missing);
  const requested = ranges.map((fights): Batch => ({
    range: {
      code, start: Math.min(...fights.map((f) => f.startTime)), end: Math.max(...fights.map((f) => f.endTime)),
      fightIDs: fights.map((f) => f.id),
    },
    packed: covered.size > 0 || ranges.length > 1,
    version,
    complete: Object.fromEntries(fights.filter((f) => completed.has(f.id)).map((f) => [f.id, completed.get(f.id)!])),
  }));
  const pending = new Map<string, string>();
  const first = requested[0]!;
  const history = requested.slice(1);
  function load(batch: Batch) {
    const fetchPage: ReadPage = async (query, vars) => {
      // Older ranges of ~24 min cost up to 5.91 points in the Ula'tek sample. Don't
      // apply that reservation to a new live pull or to a single-stream continuation.
      const minimumWeight = batch !== first && query === RAID_EVENTS_QUERY ? 6 : undefined;
      const data = await wclRequest<EventResponse>(query, vars, { cache: false, minimumWeight });
      pending.set(cacheKey(query, vars), JSON.stringify(data));
      return data;
    };
    return readBatch(batch, fetchPage, castFilter, bossFilter);
  }
  const flight: Flight = {
    tag, fresh,
    result: load(first).then(async (recent): Promise<Streams> => {
      const older = await Promise.all(history.map(load));
      if (flights.get(key) === flight && meta.revision != null && meta.segments != null) {
        const index: RaidIndex = {
          revision: meta.revision, segments: meta.segments, endTime: meta.endTime,
          batches: [...batches, ...history, first],
        };
        pending.set(key, JSON.stringify(index));
        setCacheBatch(pending, version);
      }
      const parts = [result, ...older, recent];
      return [parts.flatMap((s) => s[0]), parts.flatMap((s) => s[1]), parts.flatMap((s) => s[2])];
    }),
  };
  flights.set(key, flight);
  try {
    return await flight.result;
  } finally {
    if (flights.get(key) === flight) flights.delete(key);
  }
}
