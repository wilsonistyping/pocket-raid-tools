import { AsyncLocalStorage } from 'node:async_hooks';
import { buildingFromStoredRows } from '../builtResponses.js';

/**
 * A per-REQUEST lifecycle scope for the single-shot own-run / pinned-run endpoints (§9 rework).
 *
 * These are not boards (no fan-out, no cost cap, no deadline), but each makes a SEQUENCE of WCL
 * fetches (season, report metadata, player details, casts, deaths). A client that supersedes its
 * selection or walks away must not keep paying for the remaining stages. This gives the SAME two
 * ownership contracts the board gate does, and nothing more:
 *
 *   D. PREVENT scheduling — once the caller's signal aborts, no NEW fetch starts (`throwIfStopped`).
 *   C. CANCEL the await   — stop awaiting the in-flight fetch promptly on abort, WITHOUT aborting the
 *      shared WCL socket. WCL bills on execution, so the orphaned flight runs to completion and still
 *      caches for the next caller; only THIS caller stops waiting. `raceAwait`.
 *
 * It reaches nested fetches (getSeason, getReportMeta, buildCooldowns, playerDetails) via
 * AsyncLocalStorage, so the services need no signal parameter — the same way the board gate reaches
 * event pagination. Outside a request scope `currentRequestGate()` is undefined and this is a no-op.
 *
 * A request is never ALSO a board (they are separate ALS scopes and never nest), so wclRequest treats
 * the two gates as mutually exclusive.
 */

/** Thrown when the request's caller has gone away. Distinct from a genuine fetch error. */
export class RequestAbortedError extends Error {
  constructor() {
    super('request aborted by caller');
    this.name = 'RequestAbortedError';
  }
}

export class RequestGate {
  /** The report snapshot this answer is final for (`ReportView` in core). */
  finalFor?: string;

  constructor(private readonly signal: AbortSignal | undefined) {}

  /**
   * Contract D: refuse to START a new fetch once the caller has aborted. A build that has fetched
   * nothing may have other viewers waiting on it, so it keeps going.
   */
  throwIfStopped(): void {
    if (this.signal?.aborted && !buildingFromStoredRows()) throw new RequestAbortedError();
  }

  /**
   * Contract C: resolve/reject with `flight`, but stop AWAITING promptly on abort. The flight itself
   * is untouched and runs to completion (owned by nobody once started), so it still populates the
   * cache — only this caller stops waiting on it.
   */
  async raceAwait<T>(flight: Promise<T>): Promise<T> {
    const sig = this.signal;
    if (!sig) return await flight;
    if (sig.aborted) throw new RequestAbortedError();
    return await new Promise<T>((resolve, reject) => {
      const onAbort = () => reject(new RequestAbortedError());
      sig.addEventListener('abort', onAbort, { once: true });
      flight.then(
        (v) => {
          sig.removeEventListener('abort', onAbort);
          resolve(v);
        },
        (e) => {
          sig.removeEventListener('abort', onAbort);
          reject(e);
        },
      );
    });
  }
}

const store = new AsyncLocalStorage<RequestGate>();

/** Run `fn` under a request lifecycle gate bound to `signal` (the caller's `c.req.raw.signal`). */
export function runInRequest<T>(signal: AbortSignal | undefined, fn: () => Promise<T>): Promise<T> {
  return store.run(new RequestGate(signal), fn);
}

export function currentRequestGate(): RequestGate | undefined {
  return store.getStore();
}
