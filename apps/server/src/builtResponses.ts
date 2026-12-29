import { AsyncLocalStorage } from 'node:async_hooks';
import type { Context, MiddlewareHandler } from 'hono';
import { negotiate } from './timelineCompression.js';

/**
 * Finished answers to report views, kept in memory exactly as sent, plus one shared build for
 * identical requests that arrive together.
 *
 * An answer is kept only when it was built entirely from stored rows. A build that waited on
 * Warcraft Logs may have swallowed a failure (missing roles, talents), so it goes to its own viewer
 * and nobody else. Mount after the privacy check, which must run for every viewer.
 */
interface Built {
  code: string;
  body: Uint8Array<ArrayBuffer>;
  headers: Record<string, string>;
  builtAt: number;
}
interface Build {
  upstream: boolean;
  release(): void;
}

// The four recorded bosses take 0.15 to 0.5 MB each with every view opened, so this holds about 40.
const MAX_BYTES = 16 * 1024 * 1024;
/** Talent and enchant names come from daily datasets that no report write announces. */
const MAX_AGE_MS = 60 * 60 * 1000;
/** Map entry, headers and typed array around each body, so many tiny answers still count. */
const ENTRY_OVERHEAD = 1024;

const entries = new Map<string, Built>(); // oldest use first
let bytes = 0;
const flights = new Map<string, Promise<Built | undefined>>();
const versions = new Map<string, number>();
const builds = new AsyncLocalStorage<Build>();

const sizeOf = (key: string, { body }: Built) => body.byteLength + key.length + ENTRY_OVERHEAD;

function drop(key: string): void {
  const entry = entries.get(key);
  if (!entry) return;
  entries.delete(key);
  bytes -= sizeOf(key, entry);
}

function keep(key: string, built: Built): void {
  drop(key);
  entries.set(key, built);
  bytes += sizeOf(key, built);
  for (const oldest of entries.keys()) {
    if (bytes <= MAX_BYTES) break;
    drop(oldest);
  }
}

/** Call in the same turn as any write that changes a stored row of this report. */
export function reportRowsChanged(code: string): void {
  versions.set(code, (versions.get(code) ?? 0) + 1);
  for (const [key, entry] of entries) if (entry.code === code) drop(key);
}

/** Call before waiting on any outside service, including a wait someone else started. */
export function markUpstream(): void {
  const build = builds.getStore();
  if (!build || build.upstream) return;
  build.upstream = true;
  build.release();
}

/** A build that needs only stored rows finishes even if its first viewer leaves. */
export function buildingFromStoredRows(): boolean {
  return builds.getStore()?.upstream === false;
}

export function builtResponseStats() {
  return { entries: entries.size, bytes };
}

/** Test-only, through clearCache(). */
export function clearBuiltResponses(): void {
  entries.clear();
  bytes = 0;
}

function send(c: Context, { body, headers }: Built) {
  return c.body(body, 200, headers);
}

export const shareBuilt: MiddlewareHandler = async (c, next) => {
  if (c.req.method !== 'GET' || c.req.query('fresh') != null) return next();
  const code = c.req.param('code')!;
  const version = versions.get(code) ?? 0;
  const url = new URL(c.req.url);
  // These only shape the preview of a build that waits on Warcraft Logs. Every other parameter
  // stays in the key, so one added later can cost a hit but never return the wrong answer.
  url.searchParams.delete('stream');
  url.searchParams.delete('pullId');
  const encoding = negotiate(c.req.header('Accept-Encoding') ?? '');
  const key = [encoding, version, url.pathname + url.search].join(' ');

  const kept = entries.get(key);
  if (kept && Date.now() - kept.builtAt < MAX_AGE_MS) {
    entries.delete(key);
    entries.set(key, kept);
    return send(c, kept);
  }

  const running = flights.get(key);
  if (running) {
    const built = await running;
    return built ? send(c, built) : next();
  }

  let settle!: (built?: Built) => void;
  const flight = new Promise<Built | undefined>((resolve) => { settle = resolve; });
  flights.set(key, flight);
  // Everyone waiting builds their own answer unless a kept one settles the flight first.
  const release = () => {
    if (flights.get(key) === flight) flights.delete(key);
    settle();
  };
  const build: Build = { upstream: false, release };
  try {
    await builds.run(build, next);
    const { status, headers } = c.res;
    const type = headers.get('Content-Type');
    if (build.upstream || status !== 200 || !type?.startsWith('application/json')) return;
    const body = new Uint8Array(await c.res.arrayBuffer());
    c.res = new Response(body, c.res);
    // A row changed while this was being built, so it may mix old and new.
    if ((versions.get(code) ?? 0) !== version) return;
    const sent: Record<string, string> = { 'Content-Type': type };
    for (const name of ['Content-Encoding', 'Vary']) {
      const value = headers.get(name);
      if (value) sent[name] = value;
    }
    const built = { code, body, headers: sent, builtAt: Date.now() };
    keep(key, built);
    settle(built);
  } finally {
    release();
  }
};
