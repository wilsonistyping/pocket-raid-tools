import { AsyncLocalStorage } from 'node:async_hooks';

/**
 * A per-board gate (docs/SPEC-MPLUS-COMPARE.md §5).
 *
 * Four SEPARATE contracts, deliberately not conflated (the step-6 rework conflated them):
 *
 *  A. AUTHORIZE a fetch  — reserve points before a real upstream request runs. Charged in the
 *     coalesce OWNER path (wcl/upstream.ts), so a follower joining a shared flight is free while a
 *     later retry of a settled flight is charged again. `charge()`.
 *  B. OWN a shared flight — coalescing; the gate does not do this (the upstream guard does).
 *  C. CANCEL a caller's AWAIT — a caller stops awaiting promptly on abort/deadline, WITHOUT
 *     cancelling the in-flight socket (WCL bills on execution; an orphaned flight completes and
 *     caches). `raceAwait()`.
 *  D. PREVENT later SCHEDULING — once anything hard-stops (abort, deadline OR cost cap), no new
 *     fetch starts. `throwIfStopped()` / `stopped()`.
 *
 * The gate runs via AsyncLocalStorage so it reaches deep call paths (event pagination, getReportMeta)
 * without threading a parameter. Outside a board `currentGate()` is undefined and all of this is a
 * no-op.
 */

export type BoardStop = 'aborted' | 'deadline' | 'cost_cap';

/** Thrown when the board must stop. Distinguishable from a normal fetch error. */
export class BoardStopError extends Error {
  constructor(public readonly stop: BoardStop) {
    super(`board stopped: ${stop}`);
    this.name = 'BoardStopError';
  }
}

export class BoardGate {
  spent = 0;
  /** First hard stop wins, so the reported cause is deterministic across concurrent workers. */
  hardStop: BoardStop | null = null;
  /** Fires on caller abort OR the board deadline; races a caller's await (contract C). */
  readonly stopSignal: AbortSignal;

  constructor(
    private readonly cap: number,
    private readonly deadlineAt: number,
    private readonly signal: AbortSignal | undefined,
    private readonly now: () => number,
    deadlineMs: number,
  ) {
    const timeout = AbortSignal.timeout(deadlineMs);
    this.stopSignal = signal ? AbortSignal.any([signal, timeout]) : timeout;
  }

  /** Latch and report the current hard stop, if any. Covers abort, deadline AND a prior cost cap. */
  private cause(): BoardStop | null {
    if (this.hardStop != null) return this.hardStop;
    if (this.signal?.aborted) return (this.hardStop = 'aborted');
    if (this.now() > this.deadlineAt) return (this.hardStop = 'deadline');
    return null;
  }

  /** Contract D: a hard stop of ANY cause halts new scheduling. */
  stopped(): boolean {
    return this.cause() != null;
  }

  /** Contract D, throwing form: refuse to start new work once stopped. */
  throwIfStopped(): void {
    const cause = this.cause();
    if (cause != null) throw new BoardStopError(cause);
  }

  /**
   * Contract A: authorise one real upstream execution. Called in the coalesce OWNER path, so it
   * runs once per genuine fetch — a follower never reaches it, a retry does. No permanent
   * per-identity memory (that undercharged retries); each execution pays.
   */
  charge(weight: number): void {
    this.throwIfStopped();
    if (this.spent + weight > this.cap) {
      this.hardStop ??= 'cost_cap';
      throw new BoardStopError('cost_cap');
    }
    this.spent += weight;
  }

  /**
   * Contract C: resolve/reject with `flight`, but stop AWAITING promptly if the board aborts or
   * hits its deadline. The flight itself is untouched and runs to completion (it is owned by nobody
   * once started), so it still populates the cache for a later caller.
   */
  async raceAwait<T>(flight: Promise<T>): Promise<T> {
    // Latch the cause so the board's finalize reports it (abort/deadline discovered while awaiting,
    // not via a scheduling check).
    const causeNow = (): BoardStop => {
      const c: BoardStop = this.signal?.aborted ? 'aborted' : 'deadline';
      this.hardStop ??= c;
      return c;
    };
    if (this.stopSignal.aborted) throw new BoardStopError(causeNow());
    return await new Promise<T>((resolve, reject) => {
      const onStop = () => reject(new BoardStopError(causeNow()));
      this.stopSignal.addEventListener('abort', onStop, { once: true });
      flight.then(
        (v) => {
          this.stopSignal.removeEventListener('abort', onStop);
          resolve(v);
        },
        (e) => {
          this.stopSignal.removeEventListener('abort', onStop);
          reject(e);
        },
      );
    });
  }
}

const store = new AsyncLocalStorage<BoardGate>();

export function runInBoard<T>(gate: BoardGate, fn: () => Promise<T>): Promise<T> {
  return store.run(gate, fn);
}

export function currentGate(): BoardGate | undefined {
  return store.getStore();
}

/**
 * A per-CANDIDATE abort scope, nested inside the board (contract: a candidate timeout must stop THAT
 * candidate scheduling new fetches). It is a separate ALS from the board gate because candidates run
 * concurrently under one board, so the signal cannot live on the shared gate.
 *
 * wclRequest reads it at the true fetch boundary, so nested fetches getReportMeta/buildCooldowns
 * schedule (the affix join, the next event page) are covered without threading a parameter through
 * them. A timed-out candidate is a plain error classified as a `timeout` SKIP, not a board stop:
 * one slow candidate is backfilled past, the board continues.
 */
const candidateStore = new AsyncLocalStorage<AbortSignal>();

export function runInCandidate<T>(signal: AbortSignal, fn: () => Promise<T>): Promise<T> {
  return candidateStore.run(signal, fn);
}

/** Throws (a plain `timeout` error) if the current candidate has been aborted. Call before a fetch. */
export function throwIfCandidateTimedOut(): void {
  const signal = candidateStore.getStore();
  if (signal?.aborted) throw new Error('candidate timed out before this fetch');
}
