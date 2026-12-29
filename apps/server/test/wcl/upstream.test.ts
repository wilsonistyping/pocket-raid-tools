import { describe, it, expect, beforeEach } from 'vitest';
import {
  coalesce,
  configureUpstream,
  upstreamStats,
  weightOf,
  knownFamilyWeights,
  UNKNOWN_FAMILY_WEIGHT,
} from '../../src/wcl/upstream.js';

/**
 * The process-global upstream guard (docs/SPEC-MPLUS-COMPARE.md §5).
 *
 * The ownership rule under test:
 *   Only the flight OWNER takes a permit and a semaphore slot; followers take neither. A caller
 *   walking away never cancels a flight others are awaiting, because no caller signal reaches it.
 */

/** A promise you resolve by hand, so concurrency is deterministic instead of timing-dependent. */
function deferred<T>() {
  let resolve!: (v: T) => void;
  let reject!: (e: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}
const tick = () => new Promise((r) => setTimeout(r, 0));

/**
 * Freeze the clock. The bucket refills continuously, so with a real clock "budget spent" drifts by
 * whatever the test took (10 tokens reads back as 9.986). Freezing makes permit accounting exact
 * rather than approximate.
 */
const FROZEN = () => 1_000_000;
const setup = (o: Parameters<typeof configureUpstream>[0] = {}) =>
  configureUpstream({ maxConcurrent: 2, capacity: 100, now: FROZEN, ...o });

beforeEach(() => setup());

describe('single-flight coalescing', () => {
  it('runs one upstream fetch for concurrent identical requests', async () => {
    const d = deferred<string>();
    let calls = 0;
    const exec = () => {
      calls++;
      return d.promise;
    };

    const a = coalesce('k', 1, exec);
    const b = coalesce('k', 1, exec);
    const c = coalesce('k', 1, exec);
    await tick();

    expect(calls).toBe(1);
    d.resolve('value');
    expect(await Promise.all([a, b, c])).toEqual(['value', 'value', 'value']);
  });

  it('followers consume NO permit and NO semaphore slot', async () => {
    // The whole point of the ownership rule: 5 followers of one flight must not occupy 5 of the 2
    // available slots, nor spend 5 permits for work that happens once.
    const d = deferred<string>();
    const before = upstreamStats().points;

    const all = Array.from({ length: 5 }, () => coalesce('k', 10, () => d.promise));
    await tick();

    expect(upstreamStats().inFlight).toBe(1); // one slot, not five
    expect(before - upstreamStats().points).toBe(10); // one permit, not fifty

    d.resolve('v');
    await Promise.all(all);
  });

  it('does not coalesce different keys', async () => {
    let calls = 0;
    const exec = async () => {
      calls++;
      return 'v';
    };
    await Promise.all([coalesce('a', 1, exec), coalesce('b', 1, exec)]);
    expect(calls).toBe(2);
  });

  it('drops the flight once it settles, so a later request starts a fresh one', async () => {
    let calls = 0;
    const exec = async () => {
      calls++;
      return 'v';
    };
    await coalesce('k', 1, exec);
    expect(upstreamStats().flights).toBe(0);
    await coalesce('k', 1, exec);
    expect(calls).toBe(2);
  });

  it('propagates a failure to every follower and still drops the flight', async () => {
    const d = deferred<string>();
    const a = coalesce('k', 1, () => d.promise);
    const b = coalesce('k', 1, () => d.promise);
    await tick();
    d.reject(new Error('upstream exploded'));

    await expect(a).rejects.toThrow('upstream exploded');
    await expect(b).rejects.toThrow('upstream exploded');
    expect(upstreamStats().flights).toBe(0);
    expect(upstreamStats().inFlight).toBe(0); // the slot was released
  });
});

describe('cancellation does not break coalescing (the critical case)', () => {
  it('one caller walking away still leaves the other succeeding, and the flight completes', async () => {
    // Two boards coalesce onto one fetch; the first disconnects. The fetch must finish and the
    // survivor must get its value. WCL bills when the query executes, so cancelling the socket
    // would refund nothing and merely discard a result already paid for.
    const d = deferred<string>();
    let cached: string | undefined;

    const shared = coalesce('k', 1, () => d.promise, {
      onOwnerResult: (v) => {
        cached = v; // the owner's cache write
      },
    });
    const follower = coalesce('k', 1, () => d.promise);
    await tick();

    // The first caller gives up waiting. It races its OWN wait; it does not touch the flight.
    const abandoned = Promise.race([shared, Promise.resolve('caller-gave-up')]);
    expect(await abandoned).toBe('caller-gave-up');

    // The flight is untouched: it completes, populates the cache, and the survivor resolves.
    d.resolve('value');
    expect(await follower).toBe('value');
    expect(cached).toBe('value'); // an orphaned flight still populates the cache
  });

  it('an owner whose caller left still resolves for a later follower', async () => {
    const d = deferred<string>();
    const owner = coalesce('k', 1, () => d.promise);
    await tick();
    void owner.catch(() => {}); // nobody is awaiting it any more

    const late = coalesce('k', 1, () => d.promise); // joins the SAME in-flight fetch
    d.resolve('v');
    expect(await late).toBe('v');
  });
});

describe('a denied authorization is never published as a joinable flight', () => {
  it('an eligible caller for the same key does NOT inherit a denied owner and still runs once', async () => {
    // beforeOwnerExec (where the board gate charges) must run SYNCHRONOUSLY before the flight is
    // published. Otherwise a rejected authorization promise lands in the flight table and a
    // concurrent, ELIGIBLE caller for the same key joins it — board-local cost/abort state leaking
    // through the process-global flight map.
    let execs = 0;
    const exec = async () => {
      execs++;
      return 'ok';
    };
    const denied = coalesce('shared', 1, exec, {
      beforeOwnerExec: () => {
        throw new Error('owner denied');
      },
    });
    const eligible = coalesce('shared', 1, exec, { beforeOwnerExec: () => {} });

    await expect(denied).rejects.toThrow('owner denied');
    await expect(eligible).resolves.toBe('ok'); // authorised on its OWN terms, not the denial
    expect(execs).toBe(1); // the eligible caller owned and executed exactly once
    expect(upstreamStats().flights).toBe(0);
  });

  it('does not leave a denied flight stranded in the table', async () => {
    await expect(
      coalesce('k', 1, async () => 'x', {
        beforeOwnerExec: () => {
          throw new Error('nope');
        },
      }),
    ).rejects.toThrow('nope');
    // A later caller starts fresh rather than joining a dead rejected promise.
    await expect(coalesce('k', 1, async () => 'y')).resolves.toBe('y');
  });
});

describe('cache:false opts out of coalescing', () => {
  it('never joins or owns a flight, so it cannot deny a follower its cache write', async () => {
    // A cache-disabled owner never writes the cache. If a cache-enabled follower joined it, the
    // follower would get the value while its own cache stayed empty.
    let calls = 0;
    const d = deferred<string>();
    const exec = () => {
      calls++;
      return d.promise;
    };

    const uncached1 = coalesce(null, 1, exec);
    const uncached2 = coalesce(null, 1, exec);
    await tick();

    expect(calls).toBe(2); // two independent fetches, no coalescing
    expect(upstreamStats().flights).toBe(0); // nothing entered the flight table

    d.resolve('v');
    await Promise.all([uncached1, uncached2]);
  });

  it('still takes a permit and a slot, because it still spends WCL points', async () => {
    const d = deferred<string>();
    const before = upstreamStats().points;
    const p = coalesce(null, 7, () => d.promise);
    await tick();

    expect(upstreamStats().inFlight).toBe(1);
    expect(before - upstreamStats().points).toBe(7);
    d.resolve('v');
    await p;
  });
});

describe('global concurrency semaphore', () => {
  it.each([4, 1])('keeps the next slot for the oldest waiter at a cap of %i', async (maxConcurrent) => {
    setup({ maxConcurrent });
    const full = deferred<void>();
    const first = deferred<void>();
    const rest = deferred<void>();
    const starts: number[] = [];
    let active = 0;
    let peak = 0;
    const run = (id: number) =>
      coalesce(String(id), 1, () => {
        starts.push(id);
        peak = Math.max(peak, ++active);
        if (starts.length === maxConcurrent) full.resolve();
        const done = id === 1 ? first.promise : rest.promise;
        void done.then(() => { active--; });
        return done;
      });

    const runs = Array.from({ length: maxConcurrent + 1 }, (_, i) => run(i + 1));
    await full.promise;
    // Queue the new arrival behind the release, before the waiting caller can resume.
    first.resolve();
    runs.push(run(maxConcurrent + 2));
    await runs[0];
    rest.resolve();
    await Promise.all(runs);

    expect({ peak, starts }).toEqual({ peak: maxConcurrent, starts: runs.map((_, i) => i + 1) });
    expect(upstreamStats()).toEqual({ inFlight: 0, flights: 0, points: 100 - runs.length });
  });

  it('caps concurrent upstream work across ALL callers, not per caller', async () => {
    // A per-request cap multiplies under concurrent callers; a global one does not.
    setup({ maxConcurrent: 2 });
    const gates = Array.from({ length: 5 }, () => deferred<string>());
    let started = 0;

    const runs = gates.map((g, i) =>
      coalesce(`k${i}`, 1, () => {
        started++;
        return g.promise;
      }),
    );
    await tick();

    expect(started).toBe(2); // 5 requested, 2 running
    expect(upstreamStats().inFlight).toBe(2);

    gates[0].resolve('v');
    await tick();
    expect(started).toBe(3); // a slot freed, exactly one more admitted

    gates.forEach((g) => g.resolve('v'));
    await Promise.all(runs);
    expect(upstreamStats().inFlight).toBe(0);
  });

  it('sends 8 requests at a time by default, and a failed one frees its slot', async () => {
    configureUpstream();
    const gates = Array.from({ length: 10 }, () => deferred<string>());
    let started = 0;
    const runs = gates.map((g, i) =>
      coalesce(`k${i}`, 1, () => {
        started++;
        return g.promise;
      }),
    );
    const settled = Promise.allSettled(runs);
    await tick();
    expect(started).toBe(8);

    gates[0].reject(new Error('429'));
    await tick();
    expect(started).toBe(9);
    expect(upstreamStats().inFlight).toBe(8);

    gates.forEach((g) => g.resolve('v'));
    expect((await settled).map((r) => r.status)).toEqual(['rejected', ...Array(9).fill('fulfilled')]);
    expect(upstreamStats().inFlight).toBe(0);
  });

  it('releases the slot even when the work throws', async () => {
    setup({ maxConcurrent: 1 });
    await expect(coalesce('k', 1, async () => Promise.reject(new Error('boom')))).rejects.toThrow('boom');
    expect(upstreamStats().inFlight).toBe(0);
    await expect(coalesce('k2', 1, async () => 'ok')).resolves.toBe('ok'); // not deadlocked
  });
});

describe('weighted permit', () => {
  it('spends the request weight from the shared budget', async () => {
    setup({ capacity: 10, maxConcurrent: 5 });
    await coalesce('a', 3, async () => 'v');
    expect(upstreamStats().points).toBeCloseTo(7, 0);
  });

  it('fails rather than hanging when the budget cannot refill in time', async () => {
    setup({ capacity: 2, refillPerMs: 0.000001, permitTimeoutMs: 5, maxConcurrent: 5 });
    await coalesce('a', 2, async () => 'v'); // drains it
    await expect(coalesce('b', 2, async () => 'v')).rejects.toThrow(/points budget/i);
  });
});

describe('weightOf', () => {
  it('rounds measured costs UP, never down', async () => {
    const { REPORT_QUERY, PLAYER_DETAILS_QUERY, AFFIXES_QUERY, EVENTS_QUERY, EVENTS_BY_ACTOR_QUERY } =
      await import('../../src/wcl/queries.js');
    expect(weightOf(REPORT_QUERY)).toBe(2); // measured 1.01
    expect(weightOf(PLAYER_DETAILS_QUERY)).toBe(3); // measured 2.01
    expect(weightOf(AFFIXES_QUERY)).toBe(2);
    expect(weightOf(EVENTS_QUERY)).toBe(1); // measured 1 per page
    expect(weightOf(EVENTS_BY_ACTOR_QUERY)).toBe(1);
  });

  it('charges an unknown family at least as much as the priciest KNOWN family', () => {
    // Derived from the real table, not asserted against a literal: a hard-coded expectation would
    // have kept passing while the claim went false, which is exactly how the fallback ended up at 2
    // while a measured family already cost 3.
    const unknown = weightOf('query SomethingBrandNew { worldData { zones { id } } }');
    expect(unknown).toBe(UNKNOWN_FAMILY_WEIGHT);
    expect(unknown).toBe(Math.max(...knownFamilyWeights()));
    for (const known of knownFamilyWeights()) expect(unknown).toBeGreaterThanOrEqual(known);
  });
});
