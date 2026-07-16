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

  async acquire(): Promise<void> {
    if (this.active < this.max) {
      this.active++;
      return;
    }
    await new Promise<void>((resolve) => this.waiters.push(resolve));
    this.active++;
  }

  release(): void {
    this.active--;
    const next = this.waiters.shift();
    if (next) next();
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
  maxConcurrent: 6,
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
  onOwnerResult?: (value: T) => void,
): Promise<T> {
  // 1. Existing flight? Follow it. Followers take NO permit and NO semaphore slot: the work is
  //    already paid for and already counted against concurrency by the owner.
  if (key != null) {
    const existing = flights.get(key) as Promise<T> | undefined;
    if (existing) return await existing;
  }

  // 2. No coalescing requested: run guarded, standalone.
  if (key == null) return await runGuarded(weight, exec);

  // 3. Own the flight.
  const flight = (async () => {
    const value = await runGuarded(weight, exec);
    onOwnerResult?.(value);
    return value;
  })();
  flights.set(key, flight);

  // Delete on SETTLE, not when the owner's await returns: the owner may walk away (its caller
  // raced the wait), and the flight must still clean up after itself. Attaching handlers here also
  // means an orphaned rejection is never unhandled.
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
export function weightOf(query: string): number {
  if (/query Report\b/.test(query)) return 2; // measured 1.01
  if (/query PlayerDetails\b/.test(query)) return 3; // measured 2.01
  if (/query Affixes\b/.test(query)) return 2; // patch-static, one global key
  if (/characterRankings/.test(query)) return 1; // measured 1 per 100-row page
  if (/query Events\b|query EventsByActor\b|query EnemyCasts\b/.test(query)) return 1; // measured 1/page
  return 2; // unknown family: assume the more expensive side
}
