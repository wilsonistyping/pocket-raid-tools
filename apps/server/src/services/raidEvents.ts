import { randomUUID } from 'node:crypto';
import type { EncounterGroup, Fight, ReportMeta, WclEvent } from '@raid/core';
import { markUpstream, reportRowsChanged } from '../builtResponses.js';
import { getCache, setCacheBatch, type CacheVersion } from '../cache/db.js';
import { cacheKey, wclRequest } from '../wcl/client.js';
import { RAID_EVENTS_QUERY } from '../wcl/queries.js';
import { currentRequestGate, RequestAbortedError, runInRequest } from '../wcl/requestContext.js';
import { upstreamSlots } from '../wcl/upstream.js';
import { readEventStream, type EventRange, type EventResponse, type ReadPage } from './eventPages.js';

export type RaidStreams = readonly [casts: WclEvent[], deaths: WclEvent[], boss: WclEvent[]];
interface Batch {
  range: EventRange;
  packed: boolean;
  version: string;
  /** Only fights WCL marked finished when we read the pages, including fights with zero events. */
  complete: Record<number, string>;
}
interface Upload {
  revision: number;
  segments: number;
  endTime: number;
}
interface RaidIndex extends Upload {
  batches: Batch[];
}

const duration = (f: Fight) => f.endTime - f.startTime;
const combatTime = (pulls: Fight[]) => pulls.reduce((ms, f) => ms + duration(f), 0);

/** A break costs no events. Leave at least one whole fight for each remaining group. */
function balanced(history: Fight[], count: number): Fight[][] {
  let remaining = combatTime(history);
  const ranges: Fight[][] = [];
  let start = 0;
  for (let n = Math.min(history.length, count); n > 1; n--) {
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

/** The longest range one slot reads in one go, about 2.2 s and 4 points. */
const MAX_RANGE_MS = 20 * 60_000;

/** A pull link prioritizes the requested fight and a neighbor. Never span that pair twice. */
function coldRanges(pulls: Fight[], priorityId: number, slots: number): Fight[][] {
  if (pulls.length < 4) return [pulls];
  const index = pulls.findIndex((f) => f.id === priorityId);
  const start = index < 0 || index >= pulls.length - 2 ? pulls.length - 2 : Math.max(0, index - 1);
  const before = pulls.slice(0, start);
  const after = pulls.slice(start + 2);
  if (combatTime(before) + combatTime(after) < 30 * 60_000) return [pulls];
  // WCL's time and points grow with the pulls and minutes asked for, plus about 0.1 s a request.
  // Give each slot an equal share of the night so they finish together, in as few ranges as we can.
  const share = combatTime(pulls) / slots;
  const target = share / Math.ceil(share / MAX_RANGE_MS);
  const split = (part: Fight[]) => part.length ? balanced(part, Math.round(combatTime(part) / target)) : [];
  return [pulls.slice(start, start + 2), ...split(before), ...split(after)];
}

/** A packed range gets the first page of all three streams in one request. */
async function readBatch(
  batch: Batch, read: ReadPage, castFilter: string | null, bossFilter: string | null,
): Promise<RaidStreams> {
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

/** An append advances both counters together and extends the report. A re-export can
 * correct earlier events even if fight ids, start and end times haven't moved. */
function compatibleUpload(current: Upload, prior: Upload): boolean {
  const revisions = current.revision - prior.revision;
  const segments = current.segments - prior.segments;
  return current.endTime >= prior.endTime && revisions >= 0 && segments >= 0 &&
    (revisions === 0 || (revisions === segments && current.endTime > prior.endTime));
}

/** Per-pull tables and victim windows stay reusable after an append. An unfinished pull
 * can change on every upload, even without a new fight or a longer event window. */
export function analysisVersion(
  meta: ReportMeta, encounter: EncounterGroup, fight?: Fight,
): CacheVersion | undefined {
  if (encounter.kind !== 'raid' || meta.snapshot == null) return undefined;
  const { revision, segments, endTime } = meta;
  const pulls = fight ? [fight] : encounter.pulls;
  if (revision == null || segments == null || pulls.some((p) => p.inProgress !== false)) return meta.snapshot;
  const upload = { revision, segments, endTime, scope: cacheKey('finished-pulls', pulls) };
  return {
    value: JSON.stringify(upload),
    accepts(previous) {
      try {
        const prior = JSON.parse(previous);
        return prior.scope === upload.scope && compatibleUpload(upload, prior);
      } catch {
        return false;
      }
    },
  };
}

function previousBatches(raw: string | undefined, meta: ReportMeta): Batch[] {
  if (!raw || meta.revision == null || meta.segments == null) return [];
  try {
    const prior: RaidIndex = JSON.parse(raw);
    const { revision, segments, endTime } = meta;
    if (!compatibleUpload({ revision, segments, endTime }, prior)) return [];
    return Array.isArray(prior.batches) ? prior.batches : [];
  } catch {
    return [];
  }
}

// Share one complete operation, including continuations. An older, slower read must never
// overwrite a newer snapshot or the result of a manual refresh.
interface Flight {
  tag: string;
  fresh: boolean;
  viewers: number;
  first?: { ids: number[]; events: Promise<RaidStreams> };
  result: Promise<RaidStreams>;
}
const flights = new Map<string, Flight>();

const indexKey = (code: string, { encounterID, difficulty }: EncounterGroup) =>
  cacheKey('raid-events-v1', { code, encounterID, difficulty });

/** A flight can be joined before its first index is published. During a refresh,
 * ordinary readers can still replay the previously verified pages. */
export function findRaidTimeline(code: string, encounter: EncounterGroup, fresh: boolean) {
  const key = indexKey(code, encounter);
  const active = flights.has(key);
  const raw = fresh && active ? undefined : getCache(key);
  return active || raw != null ? { key, raw } : undefined;
}

export async function getRaidEvents(
  meta: ReportMeta, encounter: EncounterGroup, castFilter: string | null, bossFilter: string | null, fresh: boolean,
  { timeline, priorityPullId, onPreview }: {
    timeline?: { key: string; raw: string | undefined };
    priorityPullId?: number;
    onPreview?: (ids: number[], events: RaidStreams) => Promise<void>;
  } = {},
): Promise<RaidStreams> {
  const { code } = meta;
  const { pulls } = encounter;
  const key = timeline?.key ?? indexKey(code, encounter);
  const tag = cacheKey(RAID_EVENTS_QUERY, [meta.snapshot, pulls, castFilter, bossFilter]);
  const completed = new Map<number, string>();
  for (const fight of pulls) {
    if (fight.inProgress === false) completed.set(fight.id, cacheKey('fight', fight));
  }

  const batches: Batch[] = [];
  const covered = new Set<number>();
  const result: RaidStreams = [[], [], []];
  const raw = fresh ? undefined : timeline ? timeline.raw : getCache(key);
  for (const prior of previousBatches(raw, meta)) {
    // Replay the exact original range with today's filters. Replaced, evicted, or differently
    // filtered pages invalidate their entire batch, never just one stream or continuation.
    if (!prior?.complete || !prior.version || prior.range?.code !== code) continue;
    const keep = Object.entries(prior.complete).filter(([id, signature]) =>
      !covered.has(Number(id)) && signature === completed.get(Number(id)),
    );
    if (!keep.length) continue;
    const ids = new Set(keep.map(([id]) => Number(id)));
    let streams: RaidStreams;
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
  markUpstream();
  const gate = currentRequestGate();
  gate?.throwIfStopped();
  const priority = priorityPullId ?? pulls.at(-1)!.id;
  // The first viewer picks the order. A follower on a different pull waits for the
  // complete result rather than paying for another read or showing the wrong preview.
  async function join(flight: Flight) {
    // Each viewer can stop waiting independently. Only the last one to leave can
    // stop the shared read from starting more ranges or continuation pages.
    flight.viewers++;
    try {
      const early = flight.first;
      const preview = early && onPreview && early.ids.includes(priority)
        ? early.events.then((events) => {
            gate?.throwIfStopped();
            return onPreview(early.ids, events);
          })
        : undefined;
      // An older range can fail while the first is still loading. Show the preview before the error.
      const pending = preview ? preview.then(() => flight.result) : flight.result;
      return await (gate ? gate.raceAwait(pending) : pending);
    } finally {
      flight.viewers--;
    }
  }
  const active = flights.get(key);
  if (active?.tag === tag && (!fresh || active.fresh)) return join(active);

  const version = randomUUID();
  const ranges = fresh || covered.size ? [missing] : coldRanges(missing, priority, upstreamSlots());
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
      // WCL charges on execution. Keep an issued page available for a reconnect, but
      // never schedule another page after the last viewer has stopped waiting.
      if (!flight.viewers) throw new RequestAbortedError();
      const data = await runInRequest(undefined, () =>
        wclRequest<EventResponse>(query, vars, { cache: false, minimumWeight }),
      );
      pending.set(cacheKey(query, vars), JSON.stringify(data));
      return data;
    };
    return readBatch(batch, fetchPage, castFilter, bossFilter);
  }
  const older: RaidStreams[] = [];
  let next = 0;
  /** One range at a time per slot. Another viewer's request never waits behind the whole history,
   * and ranges not yet sent are never paid for once the last viewer leaves or a range fails. */
  async function loadHistory() {
    while (next < history.length) {
      const i = next++;
      try {
        older[i] = await load(history[i]!);
      } catch (err) {
        next = history.length;
        throw err;
      }
    }
  }
  // Register the first viewer synchronously before the first page checks ownership. The first
  // range asks for its slot before the older ones do, then its slot helps with those.
  const firstEvents = Promise.resolve().then(() => load(first));
  const everything = Promise.all([
    firstEvents.then(loadHistory),
    ...Array.from({ length: upstreamSlots() - 1 }, () => Promise.resolve().then(loadHistory)),
  ]);
  const flight: Flight = {
    tag, fresh, viewers: 0,
    first: history.length ? { ids: first.range.fightIDs, events: firstEvents } : undefined,
    result: everything.then(async (): Promise<RaidStreams> => {
      const initial = await firstEvents;
      // Reassemble in chronological order even when the first read was a link into the middle.
      const ordered = [first, ...history].map((batch, i) => ({
        batch, events: i === 0 ? initial : older[i - 1]!,
      })).sort((a, b) => a.batch.range.start - b.batch.range.start);
      if (flights.get(key) === flight && meta.revision != null && meta.segments != null) {
        const index: RaidIndex = {
          revision: meta.revision, segments: meta.segments, endTime: meta.endTime,
          batches: [...batches, ...ordered.map((part) => part.batch)],
        };
        pending.set(key, JSON.stringify(index));
        setCacheBatch(pending, version);
        reportRowsChanged(code);
      }
      const parts = [result, ...ordered.map((part) => part.events)];
      return [parts.flatMap((s) => s[0]), parts.flatMap((s) => s[1]), parts.flatMap((s) => s[2])];
    }).finally(() => {
      if (flights.get(key) === flight) flights.delete(key);
    }),
  };
  // A viewer still waiting for the preview handles a failure after it.
  flight.result.catch(() => {});
  flights.set(key, flight);
  return join(flight);
}
