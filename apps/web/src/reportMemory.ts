import type { ReportMeta } from '@raid/core';
import { getAccessKey } from './accessKey.js';

/**
 * What this tab already downloaded for the open report, so going back to a boss draws at once.
 *
 * Only the newest known snapshot of one report is kept, and never on disk. An answer is kept when the
 * server says it is final for that snapshot. Using it sends an ordinary report check unless one was sent
 * in the last minute, the page's own poll of a live report included. That is how a report that was made
 * private, or uploaded again, is noticed.
 */

/** JSON characters. The parsed answers take about as many bytes of memory. */
export const MEMORY_LIMIT = 16 * 1024 * 1024;
/**
 * A report made private must stop showing within 10 minutes. The server may answer a check from a copy
 * one minute old, so an answer last confirmed longer ago than this waits for its check.
 */
const CONFIRMED_MS = 8 * 60_000;
/** The server's REPORT_REVALIDATE_MS: asking again sooner mostly returns the same copy. */
const CHECK_GAP_MS = 60_000;
/** As on the server: past this the check counts as unanswered, and what is held shows until it answers. */
const CHECK_WAIT_MS = 5_000;

/** Fired after a check that refused the report or found a newer one; App updates the page. */
export const REPORT_CHECK_EVENT = 'prt:report-check';
export type ReportCheck = { code: string } & ({ refused: string } | { report: ReportMeta });

/** Thrown when the server says the report is private, gone, or needs an access key. */
export class ReportRefusedError extends Error {}

export interface Sized<T> {
  value: T;
  size: number;
  /** The snapshot this is final for. */
  snapshot?: string;
}
type Poll = (code: string, snapshot: string, deferred: boolean) => Promise<ReportMeta | null>;

interface Held {
  code: string;
  snapshot: string;
  /** The report was read without its players, so a poll should be too. */
  deferred: boolean;
  accessKey: string;
  /** When the last check was sent, and when the last one that found the report still public was. */
  askedAt: number;
  confirmedAt: number;
  /** Least recently used first. */
  answers: Map<string, Sized<unknown>>;
  size: number;
  /** A report read still out, whoever sent it. */
  sent?: Promise<ReportMeta | null>;
  check?: Promise<ReportRefusedError | undefined>;
}

let held: Held | undefined;

/** The report, or a check of it, was refused: nothing already downloaded may be shown again. */
export function forgetReport(code: string): void {
  if (held?.code === code) held = undefined;
}

/** Note every copy of a report that arrives. A new snapshot drops every answer from the old one. */
export function seeReport({ code, snapshot, playersDeferred }: ReportMeta): void {
  const deferred = !!playersDeferred;
  const known = current()?.code === code ? held : undefined;
  if (!snapshot) held = undefined;
  else if (known?.snapshot === snapshot) known.deferred = deferred;
  else {
    held = {
      code, snapshot, deferred, accessKey: getAccessKey(),
      askedAt: known?.askedAt ?? 0, confirmedAt: known?.confirmedAt ?? 0, answers: new Map(), size: 0,
    };
  }
}

/** The server asks Warcraft Logs about these, so the answer also says whether the report is still public. */
export function readReport<T extends ReportMeta | null>(code: string, read: () => Promise<T>): Promise<T> {
  const askedAt = Date.now();
  const from = current()?.code === code ? held : undefined;
  const sent = read().then((report) => {
    if (report) seeReport(report);
    if (held?.code === code) held.askedAt = held.confirmedAt = askedAt;
    return report;
  }, (err: unknown) => {
    if (err instanceof ReportRefusedError) forgetReport(code);
    throw err;
  });
  if (from) {
    from.askedAt = askedAt;
    from.sent = sent;
    const done = () => { if (from.sent === sent) from.sent = undefined; };
    sent.then(done, done);
  }
  return sent;
}

let tapped = { code: '', at: 0 };
/** When using a held answer last sent a check, so the page's own poll can wait its minute too. */
export const lastTapCheck = (code: string) => (tapped.code === code && tapped.at <= Date.now() ? tapped.at : 0);

function current(): Held | undefined {
  if (held && held.accessKey !== getAccessKey()) held = undefined;
  return held;
}

function store(into: Held, key: string, answer: Sized<unknown>): void {
  into.size += answer.size - (into.answers.get(key)?.size ?? 0);
  into.answers.delete(key);
  into.answers.set(key, answer);
  for (const [oldest, { size }] of into.answers) {
    if (into.size <= MEMORY_LIMIT) break;
    into.answers.delete(oldest);
    into.size -= size;
  }
}

const within = (at: number, ms: number) => Math.abs(Date.now() - at) < ms;

/** Answers used by one tap share a check. Resolves to the refusal, if that is what came back. */
async function check(from: Held, poll: Poll): Promise<ReportRefusedError | undefined> {
  if (within(from.askedAt, CHECK_GAP_MS) && within(from.confirmedAt, CONFIRMED_MS)) return undefined;
  if (!from.sent) tapped = { code: from.code, at: Date.now() };
  return from.check ??= (from.sent ?? poll(from.code, from.snapshot, from.deferred)).then((report) => {
    if (report && report.snapshot !== from.snapshot) announce({ code: from.code, report });
    return undefined;
  }, (err: unknown) => {
    // Offline, or Warcraft Logs is down: the server keeps serving its copy then, and so does this tab.
    if (!(err instanceof ReportRefusedError)) return undefined;
    announce({ code: from.code, refused: err.message });
    return err;
  }).finally(() => { from.check = undefined; });
}

function announce(detail: ReportCheck): void {
  window.dispatchEvent(new CustomEvent(REPORT_CHECK_EVENT, { detail }));
}

interface Read<T> {
  /** The report the answer belongs to; none for the ability list, which every report shares. */
  code?: string;
  fresh?: boolean;
  /** The caller needs more than what is held, but its answer is still worth holding. */
  skip?: boolean;
  load: () => Promise<Sized<T>>;
  poll: Poll;
}

/** Answer from memory, or load and hold the result. */
export async function remember<T>(key: string, { code, fresh, skip, load, poll }: Read<T>): Promise<T> {
  let from = current();
  if (from && code && from.code !== code) from = undefined;
  // A Refresh replaces everything. Reads already in flight belong to the old copy and are not held.
  if (from && fresh) from = held = { ...from, answers: new Map(), size: 0, check: undefined };
  const answer = fresh || skip ? undefined : from?.answers.get(key);
  if (from && answer) {
    store(from, key, answer);
    if (!code) return answer.value as T;
    const checked = check(from, poll);
    if (!within(from.confirmedAt, CONFIRMED_MS)) {
      const refusal = await Promise.race([
        checked, new Promise<undefined>((resolve) => { setTimeout(resolve, CHECK_WAIT_MS); }),
      ]);
      if (refusal) throw refusal;
    }
    if (current() === from) return answer.value as T;
  }
  const loaded = await load();
  // Overtaken by a newer copy, a Refresh or another report, `from` is no longer what anyone reads. The
  // server can also be ahead of this tab, or answer about a pull that is still being uploaded.
  if (from && (!code || loaded.snapshot === from.snapshot)) store(from, key, loaded);
  return loaded.value;
}

/** Split damage ids into the sets already held, plus one set for the rest. */
export function heldDamageSets(code: string, encounterID: number, difficulty: number | null, ids: number[]): number[][] {
  const wanted = new Set(ids);
  const sets: number[][] = [];
  const path = `/api/reports/${encodeURIComponent(code)}/encounters/${encounterID}/damage-taken?`;
  for (const key of [...current()?.answers.keys() ?? []].reverse()) {
    if (!key.startsWith(path)) continue;
    const params = new URLSearchParams(key.slice(path.length));
    if (params.get('difficulty') !== (difficulty == null ? null : String(difficulty))) continue;
    const set = params.get('abilities')?.split(',').map(Number) ?? [];
    if (!set.some((id) => wanted.has(id))) continue;
    sets.push(set);
    for (const id of set) wanted.delete(id);
  }
  return wanted.size ? [...sets, [...wanted]] : sets;
}
