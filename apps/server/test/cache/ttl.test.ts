import { describe, it, expect, afterEach, vi } from 'vitest';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

/**
 * Cache TTL (docs/SPEC-MPLUS-COMPARE.md §5).
 *
 * The cache was built for immutable finished-report data and had no expiry at all. Compare needs
 * expiry for genuinely mutable responses (M+ rankings change as runs are uploaded; the season rolls
 * over), while every existing caller must keep behaving exactly as before.
 *
 * No migration was needed: `cache.created_at` already existed and getCache simply ignored it.
 */

// db.ts opens env.CACHE_DB_PATH at module load, so point it at a throwaway file BEFORE importing it.
// env.ts loads the repo .env through dotenv, which does not override already-set process.env vars.
process.env.CACHE_DB_PATH = join(mkdtempSync(join(tmpdir(), 'prt-cache-')), 'test.sqlite');
const { getCache, setCache } = await import('../../src/cache/db.js');

const MINUTE = 60_000;
const TEN_MINUTES = 10 * MINUTE;
const at = (iso: string) => vi.setSystemTime(new Date(iso));

afterEach(() => vi.useRealTimers());

describe('getCache TTL', () => {
  it('defaults to immutable: with no maxAgeMs a value never expires', () => {
    // This is the contract every existing call site depends on; a finished log never changes.
    vi.useFakeTimers();
    at('2026-01-01T00:00:00Z');
    setCache('immutable', 'v');

    at('2027-06-01T00:00:00Z'); // ~17 months later
    expect(getCache('immutable')).toBe('v');
  });

  it('serves a value inside maxAgeMs and reports a miss past it', () => {
    vi.useFakeTimers();
    at('2026-01-01T00:00:00Z');
    setCache('ranked', 'page1');

    at('2026-01-01T00:09:00Z');
    expect(getCache('ranked', TEN_MINUTES)).toBe('page1');

    at('2026-01-01T00:11:00Z');
    expect(getCache('ranked', TEN_MINUTES)).toBeUndefined();
  });

  it('treats exactly maxAgeMs as still fresh (expiry is strictly older-than)', () => {
    vi.useFakeTimers();
    at('2026-01-01T00:00:00Z');
    setCache('edge', 'v');

    at('2026-01-01T00:10:00Z'); // age === maxAgeMs
    expect(getCache('edge', TEN_MINUTES)).toBe('v');
  });

  it('measures age from the WRITE, not the last read', () => {
    // The load-bearing one. `last_used_at` is recency-of-use for eviction; measuring TTL from it
    // would let a frequently-read value stay "fresh" forever and never refetch.
    vi.useFakeTimers();
    at('2026-01-01T00:00:00Z');
    setCache('hot', 'v');

    // A read 25h later crosses TOUCH_INTERVAL_MS (24h) and so touches last_used_at...
    at('2026-01-02T01:00:00Z');
    expect(getCache('hot')).toBe('v');

    // ...which must NOT make it fresh again.
    expect(getCache('hot', TEN_MINUTES)).toBeUndefined();
  });

  it('a rewrite resets the age', () => {
    // setCache is INSERT OR REPLACE, which resets created_at: an expired entry refetched upstream
    // becomes fresh again rather than expiring instantly forever.
    vi.useFakeTimers();
    at('2026-01-01T00:00:00Z');
    setCache('season', 'old');

    at('2026-01-01T01:00:00Z');
    expect(getCache('season', TEN_MINUTES)).toBeUndefined();

    setCache('season', 'new');
    expect(getCache('season', TEN_MINUTES)).toBe('new');
  });

  it('an expired read does not destroy the row, so a failed refetch has not lost data', () => {
    // getCache reports a miss but leaves the value; only a successful refetch overwrites it.
    vi.useFakeTimers();
    at('2026-01-01T00:00:00Z');
    setCache('keep', 'v');

    at('2026-01-01T01:00:00Z');
    expect(getCache('keep', TEN_MINUTES)).toBeUndefined(); // expired
    expect(getCache('keep')).toBe('v'); // still there, immutable read
  });

  it('a missing key is a miss regardless of maxAgeMs', () => {
    expect(getCache('nope')).toBeUndefined();
    expect(getCache('nope', TEN_MINUTES)).toBeUndefined();
  });
});
