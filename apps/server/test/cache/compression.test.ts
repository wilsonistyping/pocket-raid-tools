import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import Database from 'better-sqlite3';
import { afterEach, beforeAll, beforeEach, expect, it, vi } from 'vitest';

// The real cache on a real file, with a second connection to see and damage what is on disk.
vi.unmock('../../src/env.js');
const request = vi.hoisted(() => vi.fn());
vi.mock('graphql-request', async (importOriginal) => ({
  ...await importOriginal<typeof import('graphql-request')>(),
  GraphQLClient: class { request = request; },
}));
vi.mock('../../src/wcl/auth.js', () => ({ getAccessToken: async () => 'token' }));

const body = (label: string) => JSON.stringify({
  label, name: 'Ula’tek 毒 🐍', events: Array.from({ length: 2000 }, (_, i) => ({ timestamp: i, type: 'damage' })),
});

let cache: typeof import('../../src/cache/db.js');
let client: typeof import('../../src/wcl/client.js');
let disk: Database.Database;

beforeAll(async () => {
  process.env.CACHE_DB_PATH = join(mkdtempSync(join(tmpdir(), 'prt-cache-')), 'cache.sqlite');
  cache = await import('../../src/cache/db.js');
  client = await import('../../src/wcl/client.js');
  disk = new Database(process.env.CACHE_DB_PATH);
});
beforeEach(() => {
  cache.clearCache();
  request.mockReset();
});
afterEach(() => vi.useRealTimers());

const stored = (key: string) =>
  disk.prepare('SELECT value FROM cache WHERE key = ?').pluck().get(key) as string | Buffer | undefined;
const plant = (key: string, value: string | Buffer, version: string | null = null) =>
  disk.prepare('INSERT OR REPLACE INTO cache VALUES (?, ?, ?, ?, ?)').run(key, value, Date.now(), Date.now(), version);
/** Change one byte inside the frame, as a bad sector would. */
function damage(key: string) {
  const bytes = Buffer.from(stored(key) as Buffer);
  bytes[bytes.length >> 1]! ^= 0xff;
  disk.prepare('UPDATE cache SET value = ? WHERE key = ?').run(bytes, key);
}

it('stores a large response in a fraction of its size and returns it unchanged', () => {
  cache.setCache('big', body('one'));
  expect(stored('big')!.length).toBeLessThan(body('one').length / 5);
  expect(cache.getCache('big')).toBe(body('one'));
});

it('keeps short and empty values intact', () => {
  cache.setCache('short', '{"a":1}');
  cache.setCache('empty', '');
  expect(cache.getCache('short')).toBe('{"a":1}');
  expect(cache.getCache('empty')).toBe('');
});

it('reads plain-text rows from before compression without rewriting them', () => {
  plant('old', body('old'), 'v1');
  expect(cache.getCache('old', undefined, 'v1')).toBe(body('old'));
  expect(cache.getCache('old', undefined, 'v2')).toBeUndefined();
  expect(stored('old')).toBe(body('old'));
});

it('applies versions and age to compressed rows', () => {
  vi.useFakeTimers({ toFake: ['Date'], now: new Date('2026-01-01T00:00:00Z') });
  cache.setCacheBatch(new Map([['a', body('a')], ['b', body('b')]]), 'v1');
  expect(stored('a')).not.toBeTypeOf('string');
  expect(cache.getCache('a', undefined, 'v1')).toBe(body('a'));
  expect(cache.getCache('b', undefined, 'v2')).toBeUndefined();
  expect(cache.getCache('b', undefined, { value: 'v2', accepts: (v) => v === 'v1' })).toBe(body('b'));
  vi.setSystemTime(new Date('2026-01-01T00:11:00Z'));
  expect(cache.getCache('a', 10 * 60_000)).toBeUndefined();
  expect(cache.getCacheAgeMs('a')).toBe(11 * 60_000);
});

it('still records at most one use a day', () => {
  const lastUsed = () => disk.prepare("SELECT last_used_at FROM cache WHERE key = 'k'").pluck().get();
  vi.useFakeTimers({ toFake: ['Date'], now: new Date('2026-01-01T00:00:00Z') });
  const written = Date.now();
  cache.setCache('k', body('k'));
  vi.setSystemTime(written + 23 * 3_600_000);
  cache.getCache('k');
  expect(lastUsed()).toBe(written);
  vi.setSystemTime(written + 25 * 3_600_000);
  cache.getCache('k');
  expect(lastUsed()).toBe(Date.now());
});

it.each([
  ['damaged', () => damage('k')],
  ['cut short', () => plant('k', (stored('k') as Buffer).subarray(0, -40))],
  ['nearly empty', () => plant('k', (stored('k') as Buffer).subarray(0, 2))],
  ['not zstd', () => plant('k', Buffer.from(body('k')))],
])('reads a %s row as a miss and drops it', (_, spoil) => {
  cache.setCache('k', body('k'));
  spoil();
  expect(cache.getCache('k')).toBeUndefined();
  expect(stored('k')).toBeUndefined();
});

it('refetches a damaged response once, then serves the repaired row', async () => {
  const query = 'query Damaged { a }';
  request.mockResolvedValue(JSON.parse(body('wcl')));
  await client.wclRequest(query);
  await client.wclRequest(query);
  expect(request).toHaveBeenCalledTimes(1);

  damage(client.cacheKey(query, {}));
  expect(await client.wclRequest(query)).toEqual(JSON.parse(body('wcl')));
  expect(await client.wclRequest(query)).toEqual(JSON.parse(body('wcl')));
  expect(request).toHaveBeenCalledTimes(2);
});

it('gives a build without compression a row it must refetch', () => {
  // That build passes the stored value straight to JSON.parse and drops the row when it throws.
  cache.setCache('k', body('k'));
  expect(() => JSON.parse(stored('k') as string)).toThrow(SyntaxError);
});
