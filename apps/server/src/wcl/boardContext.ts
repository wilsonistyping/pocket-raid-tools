import { AsyncLocalStorage } from 'node:async_hooks';

/**
 * A per-board gate that every real WCL fetch passes through (docs/SPEC-MPLUS-COMPARE.md §5).
 *
 * The step-6 board enforced cost, cancellation and the deadline INSIDE candidate workers, which
 * missed everything the workers did not schedule directly: season/class discovery, ranking
 * pagination, event pagination, the ambiguity fallback, and shared reports reserved twice. This
 * gate sits at the true boundary instead — `wclRequest`, just before a cache MISS becomes a fetch —
 * so a single mechanism covers all of them.
 *
 * It runs via AsyncLocalStorage so it reaches deep call paths (buildCooldowns' event pagination,
 * getReportMeta) without threading a parameter through every function. Non-board callers see no
 * gate: `currentGate()` is undefined outside a board, and the fast paths cost nothing there.
 */

export type BoardStop = 'aborted' | 'deadline' | 'cost_cap';

/** Thrown from `wclRequest` when the board must stop. Distinguishable from a normal fetch error. */
export class BoardStopError extends Error {
  constructor(public readonly stop: BoardStop) {
    super(`board stopped: ${stop}`);
    this.name = 'BoardStopError';
  }
}

export class BoardGate {
  spent = 0;
  /** First hard stop wins; never overwritten, so the reported cause is deterministic. */
  hardStop: BoardStop | null = null;
  /** Identities already paid THIS board, so a shared report/affix/page charges exactly once. */
  private readonly reserved = new Set<string>();

  constructor(
    private readonly cap: number,
    private readonly deadlineAt: number,
    private readonly signal: AbortSignal | undefined,
    private readonly now: () => number,
  ) {}

  /**
   * Gate a real fetch. Order matters:
   *  1. abort / deadline short-circuit even an already-paid identity (the board must stop NOW);
   *  2. an already-reserved identity is free (a shared report fetched by a second candidate);
   *  3. otherwise the weight must fit, or the board stops at the cost cap.
   * Throws {@link BoardStopError} on any stop; the latched cause drives the board's final state.
   */
  charge(identity: string, weight: number): void {
    if (this.signal?.aborted) throw this.stop('aborted');
    if (this.now() > this.deadlineAt) throw this.stop('deadline');
    if (this.reserved.has(identity)) return;
    if (this.spent + weight > this.cap) throw this.stop('cost_cap');
    this.spent += weight;
    this.reserved.add(identity);
  }

  /** Non-throwing peek, for loop bounds that want to stop cleanly rather than unwind. */
  aborted(): boolean {
    if (this.signal?.aborted) {
      this.hardStop ??= 'aborted';
      return true;
    }
    if (this.now() > this.deadlineAt) {
      this.hardStop ??= 'deadline';
      return true;
    }
    return false;
  }

  private stop(cause: BoardStop): BoardStopError {
    this.hardStop ??= cause;
    return new BoardStopError(cause);
  }
}

const store = new AsyncLocalStorage<BoardGate>();

export function runInBoard<T>(gate: BoardGate, fn: () => Promise<T>): Promise<T> {
  return store.run(gate, fn);
}

export function currentGate(): BoardGate | undefined {
  return store.getStore();
}
