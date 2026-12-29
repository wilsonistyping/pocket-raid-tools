/**
 * Process-global guard for outbound WCL requests (docs/SPEC-MPLUS-COMPARE.md §5).
 *
 * Three separate concerns, deliberately not one:
 *
 *  1. **Single-flight coalescing.** Concurrent identical requests share one upstream fetch. Without
 *     it, N cold Compare boards on the same popular report each fetch it.
 *  2. **A global concurrency semaphore.** Global, not per-request: a per-request cap multiplies
 *     under concurrent callers (ten boards at "4 each" is 40 in flight, while each believes it
 *     obeys the cap).
 *  3. **A global weighted permit.** WCL bills points per query, so a token bucket mirroring that
 *     hourly budget throttles us before WCL starts rejecting us. Weight is per query family.
 *
 * Ownership rule, which the whole design hangs on:
 *
 *   > Only the flight OWNER acquires a permit and a semaphore slot. Followers consume neither.
 *   > A caller's cancellation may only race that caller's own wait against the shared promise; no
 *   > caller signal ever enters the flight, the permit queue, the semaphore, the token fetch or the
 *   > socket.
 *
 * Why the flight is owned by nobody once started: WCL charges when the query executes upstream, so
 * aborting the socket refunds nothing and merely discards a result already paid for. Letting an
 * orphaned flight finish and populate the cache is strictly cheaper than cancelling it. Real
 * cancellation therefore lives in *scheduling*, upstream of this module.
 */

/** A counting semaphore with FIFO waiters. */
class Semaphore {
  private active = 0;
  private readonly waiters: Array<() => void> = [];
  constructor(private max: number) {}

  acquire(): Promise<void> {
    return new Promise<void>((resolve) => {
      // Reserve the slot before waking the waiter so a new arrival can't take it first.
      const grant = () => {
        this.active++;
        resolve();
      };
      if (this.active < this.max) grant();
      else this.waiters.push(grant);
    });
  }

  release(): void {
    this.active--;
    if (this.active < this.max) this.waiters.shift()?.();
  }

  setMax(max: number): void {
    this.max = max;
    // Wake anyone who now fits.
    while (this.active < this.max && this.waiters.length) {
      const next = this.waiters.shift();
      if (next) next();
      else break;
    }
  }

  get inFlight(): number {
    return this.active;
  }
}

/**
 * Token bucket mirroring WCL's points budget. Continuous refill rather than a fixed window, so a
 * burst cannot spend a whole window's budget the instant it rolls over.
 */
class TokenBucket {
  private tokens: number;
  private last: number;
  constructor(
    private capacity: number,
    private refillPerMs: number,
    private now: () => number,
  ) {
    this.tokens = capacity;
    this.last = now();
  }

  private refill(): void {
    const t = this.now();
    this.tokens = Math.min(this.capacity, this.tokens + (t - this.last) * this.refillPerMs);
    this.last = t;
  }

  /** Take `weight` tokens, waiting if the bucket is short. Rejects if it cannot within timeoutMs. */
  async take(weight: number, timeoutMs: number): Promise<void> {
    const deadline = this.now() + timeoutMs;
    for (;;) {
      this.refill();
      if (this.tokens >= weight) {
        this.tokens -= weight;
        return;
      }
      const shortfall = weight - this.tokens;
      const waitMs = Math.ceil(shortfall / this.refillPerMs);
      if (this.now() + waitMs > deadline) {
        throw new Error(
          `WCL points budget exhausted: needed ${weight}, ~${Math.ceil(waitMs / 1000)}s to refill`,
        );
      }
      await new Promise((r) => setTimeout(r, Math.min(waitMs, 250)));
    }
  }

  get available(): number {
    this.refill();
    return this.tokens;
  }
}

export interface UpstreamConfig {
  /** Concurrent upstream requests across the whole process. */
  maxConcurrent: number;
  /** Points budget mirroring WCL's hourly allowance. */
  capacity: number;
  /** Tokens restored per ms. Default refills `capacity` over an hour. */
  refillPerMs: number;
  /** How long a request may wait for budget before failing. */
  permitTimeoutMs: number;
  now: () => number;
}

const DEFAULTS: UpstreamConfig = {
  // 8, on the live test recorded in docs/SPEC-MPLUS-COMPARE.md §5. A protective bound must not drift
  // upward without evidence; raising it is a decision to record there first, not a default to nudge.
  maxConcurrent: 8,
  capacity: 3600,
  refillPerMs: 3600 / (60 * 60 * 1000),
  permitTimeoutMs: 30_000,
  now: () => Date.now(),
};

let config: UpstreamConfig = { ...DEFAULTS };
let semaphore = new Semaphore(config.maxConcurrent);
let bucket = new TokenBucket(config.capacity, config.refillPerMs, config.now);
const flights = new Map<string, Promise<unknown>>();

/** Test seam. Resets the semaphore, bucket and flight table. */
export function configureUpstream(overrides: Partial<UpstreamConfig> = {}): void {
  config = { ...DEFAULTS, ...overrides };
  semaphore = new Semaphore(config.maxConcurrent);
  bucket = new TokenBucket(config.capacity, config.refillPerMs, config.now);
  flights.clear();
}

export function upstreamStats(): { inFlight: number; flights: number; points: number } {
  return { inFlight: semaphore.inFlight, flights: flights.size, points: bucket.available };
}

/** The most requests one read should have in flight. Any more would only queue ahead of others. */
export const upstreamSlots = (): number => config.maxConcurrent;

/** Acquire budget + a slot, run, then always release both. */
async function runGuarded<T>(weight: number, exec: () => Promise<T>): Promise<T> {
  await bucket.take(weight, config.permitTimeoutMs);
  await semaphore.acquire();
  try {
    return await exec();
  } finally {
    semaphore.release();
  }
}

/**
 * Run `exec` under the guard, coalescing concurrent callers that share `key`.
 *
 * `key` null disables coalescing for this call (it still takes a permit and a slot). Used for
 * `cache: false` requests: such an owner never writes the cache, so a cache-enabled follower would
 * get the value while its own cache stayed empty. Keeping them out of the flight table entirely
 * avoids that whole class of bug, and matches what those callers asked for: an isolated, uncached
 * read.
 *
 * `onOwnerResult` runs only for the owner, only on success, before the promise resolves, so the
 * cache write happens exactly once and every follower sees a populated cache.
 */
export async function coalesce<T>(
  key: string | null,
  weight: number,
  exec: () => Promise<T>,
  opts: {
    onOwnerResult?: (value: T) => void;
    /**
     * Runs in the OWNER path only, before the real execution, and may throw to abort ownership.
     * This is where the board gate charges points: a follower never reaches it, a retry of a
     * settled flight does, so each genuine upstream execution pays exactly once (spec §5, contract
     * A). Followers join an already-authorised flight for free.
     */
    beforeOwnerExec?: () => void;
  } = {},
): Promise<T> {
  // 1. Existing flight? Follow it. Followers take NO permit and NO semaphore slot: the work is
  //    already paid for and already counted against concurrency by the owner.
  if (key != null) {
    const existing = flights.get(key) as Promise<T> | undefined;
    if (existing) return await existing;
  }

  // 2. No coalescing requested: run guarded, standalone. Still authorises (a cache:false board read
  //    is a real execution).
  if (key == null) {
    opts.beforeOwnerExec?.();
    return await runGuarded(weight, exec);
  }

  // 3. Own the flight. Authorise SYNCHRONOUSLY, BEFORE publishing: a denied authorization must not
  //    become a joinable flight. Otherwise a concurrent, ELIGIBLE caller for the same key would join
  //    this rejected promise and inherit the first board's cost/abort denial — board-local state
  //    leaking through the process-global flight table. If it throws, nothing is published; the next
  //    caller checks an empty table and authorises on its own terms.
  opts.beforeOwnerExec?.();
  const flight = (async () => {
    const value = await runGuarded(weight, exec);
    opts.onOwnerResult?.(value);
    return value;
  })();
  flights.set(key, flight);

  // Delete on SETTLE, not in a `finally` on the owner's await: if the owner's caller races its own
  // wait and walks away, that `finally` never runs and the flight would be stranded in the table
  // forever, with every later request joining a dead promise.
  //
  // These handlers keep the INTERNAL `flight` promise from rejecting unhandled. They do not cover
  // the promise `coalesce` itself returns: that is a separate promise per caller, so a caller that
  // abandons it outright still owes it a handler. The supported cancellation path
  // (`Promise.race([call, ...])`) is safe because the race keeps a handler attached.
  void flight.then(
    () => {
      if (flights.get(key) === flight) flights.delete(key);
    },
    () => {
      if (flights.get(key) === flight) flights.delete(key);
    },
  );

  return await flight;
}

/**
 * Predicted point weight per query family, from the Phase 0 measurements
 * (`scripts/phase0-mplus-compare.ts`). Rounded UP so we never undercharge a measured cost: the
 * failure mode must be throttling ourselves early, never overspending the shared quota silently.
 */
const FAMILY_WEIGHTS: ReadonlyArray<readonly [RegExp, number]> = [
  [/query Report\b/, 2], // measured 1.01
  [/query PlayerDetails\b/, 3], // measured 2.01
  [/query Affixes\b/, 2], // patch-static; variables {} = one global cache key
  [/characterRankings/, 1], // measured 1 per 100-row page
  [/query Events\b|query EventsByActor\b|query EnemyCasts\b/, 1], // measured 1 per page
  // Review events carry resources (position + HP). Measured 2026-11-23 (data/probe-ulatek, ignored):
  // a filtered pull 1.0 without resources and 1.8 with them; an unfiltered page about 1.0 per
  // 10,000 rows, 1.0 to 1.8 for a short single page. Rounded up.
  [/query ReviewEvents\b/, 2],
];

/**
 * An unknown family must cost AT LEAST as much as the priciest known one, so a query added without
 * a measurement can never be cheaper than something we have actually measured. Derived, not a
 * literal: hard-coding it silently became wrong the moment a known family exceeded it.
 */
export const UNKNOWN_FAMILY_WEIGHT = Math.max(...FAMILY_WEIGHTS.map(([, w]) => w));

export function weightOf(query: string): number {
  for (const [pattern, weight] of FAMILY_WEIGHTS) if (pattern.test(query)) return weight;
  return UNKNOWN_FAMILY_WEIGHT;
}

/** Exposed so tests can assert the fallback invariant against the real table. */
export const knownFamilyWeights = (): number[] => FAMILY_WEIGHTS.map(([, w]) => w);
