import { AsyncLocalStorage } from 'node:async_hooks';
import type { MiddlewareHandler } from 'hono';
import type { StatusCode } from 'hono/utils/http-status';
import { RequestAbortedError } from './wcl/requestContext.js';

/**
 * One analysis is built from stored responses at a time.
 *
 * A build holds its parsed Warcraft Logs pages until it finishes. Requests that start together
 * interleave at every await, so without turns they all hold their pages at once and the heap runs
 * out. Building is CPU work on one thread, so taking turns costs no throughput.
 *
 * Two rules rule out a deadlock. The slot is never held across a network wait, and a build never
 * queues while it owns work that another build could be waiting for.
 */
interface Build {
  signal: AbortSignal;
  held: boolean;
  startedAt: number;
}
const builds = new AsyncLocalStorage<Build>();
const queue: Array<{ signal: AbortSignal; start: (granted: boolean) => void }> = [];
let busy = false;

/** A build longer than this is followed by a pause this long, so that /health, small requests and
 * finished responses get through. */
const PAUSE_MS = 20;

async function enter(build: Build): Promise<void> {
  if (build.held) return;
  if (busy) {
    const granted = await new Promise<boolean>((start) => queue.push({ signal: build.signal, start }));
    if (!granted) throw new RequestAbortedError();
  }
  busy = true;
  build.held = true;
  build.startedAt = performance.now();
}

function startNext(): void {
  let next = queue.shift();
  // A caller that left while queued gives up its turn.
  while (next?.signal.aborted) {
    next.start(false);
    next = queue.shift();
  }
  if (next) next.start(true);
  else busy = false;
}

/** Call before waiting on anything that is not stored yet. */
export function leaveBuildSlot(): void {
  const build = builds.getStore();
  if (!build?.held) return;
  build.held = false;
  startNext();
}

/** Queue again after leaving. Only for a build with nothing of its own still in flight. */
export async function reenterBuildSlot(): Promise<void> {
  const build = builds.getStore();
  if (build) await enter(build);
}

/** True once this build has waited on the network. Always false outside a build. */
export function leftBuildSlot(): boolean {
  return builds.getStore()?.held === false;
}

/** Mount directly around a handler that parses event pages, inside any response cache. */
export const buildSlot: MiddlewareHandler = async (c, next) => {
  const build: Build = { signal: c.req.raw.signal, held: false, startedAt: 0 };
  try {
    await enter(build);
  } catch {
    return c.body(null, 499 as StatusCode);
  }
  try {
    await builds.run(build, next);
  } finally {
    if (build.held) {
      build.held = false;
      // Pause even if nobody is queued. Requests that arrived during this build are still unread,
      // and would otherwise run back to back.
      if (performance.now() - build.startedAt > PAUSE_MS) setTimeout(startNext, PAUSE_MS);
      else startNext();
    }
  }
};
