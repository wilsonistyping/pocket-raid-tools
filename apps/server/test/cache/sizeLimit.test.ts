import { createHash, randomBytes } from 'node:crypto';
import { existsSync, mkdtempSync, rmSync, statSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import Database from 'better-sqlite3';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';

const MB = 1024 * 1024;
const DAY = 24 * 60 * 60 * 1000;

// A volume of `disk.size` bytes that holds only the cache.
const disk = vi.hoisted(() => ({ path: '', size: 0, unreadable: false }));
const onDisk = () =>
  ['', '-wal', '-shm'].reduce((n, s) => n + (existsSync(disk.path + s) ? statSync(disk.path + s).size : 0), 0);
vi.unmock('../../src/env.js');
vi.mock('node:fs', async (importOriginal) => ({
  ...(await importOriginal<typeof import('node:fs')>()),
  statfsSync: () => {
    if (disk.unreadable) throw new Error('ENOSYS');
    return { bsize: 4096, bavail: Math.max(0, Math.floor((disk.size - onDisk()) / 4096)) };
  },
}));

// Every connection, so each test can close its files and delete them.
const opened = vi.hoisted((): Array<{ close(): unknown }> => []);
vi.mock('better-sqlite3', async (importOriginal) => {
  const { default: Real } = await importOriginal<typeof import('better-sqlite3')>();
  return { default: class extends Real { constructor(path: string, options?: object) { super(path, options); opened.push(this); } } };
});

type Cache = typeof import('../../src/cache/db.js');
// Random, so its stored size stays close to its length whatever encoding the cache uses.
const megabyte = randomBytes(MB * 0.75).toString('base64');
const value = (mb: number) => megabyte.repeat(mb);
let dir: string;

/** Seed a database as the previous release left it: no index, `mb` one-megabyte rows. */
function seed(mb: number, usedAt = Date.now()): void {
  const db = new Database(disk.path);
  db.exec(`CREATE TABLE cache (key TEXT PRIMARY KEY, value TEXT NOT NULL, created_at INTEGER NOT NULL,
    last_used_at INTEGER, version TEXT)`);
  const add = db.prepare('INSERT INTO cache VALUES (?, ?, ?, ?, NULL)');
  for (let i = 0; i < mb; i++) add.run(`old${i}`, value(1), usedAt, i % 2 ? usedAt : null);
  db.close();
}
function boot(): Promise<Cache> {
  vi.resetModules();
  process.env.CACHE_DB_PATH = disk.path;
  return import('../../src/cache/db.js');
}
function keys(): string[] {
  const db = new Database(disk.path, { readonly: true });
  return db.prepare('SELECT key FROM cache ORDER BY key').pluck().all() as string[];
}

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'prt-size-'));
  Object.assign(disk, { path: join(dir, 'cache.sqlite'), size: 100 * MB, unreadable: false });
  vi.spyOn(console, 'warn').mockImplementation(() => {});
});
afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
  for (const db of opened.splice(0)) db.close();
  rmSync(dir, { recursive: true, force: true });
});

it('keeps accepting writes at the limit by dropping the least recently used entries', async () => {
  vi.useFakeTimers({ toFake: ['Date'] });
  const cache = await boot();
  for (let i = 0; i < 40; i++) cache.setCache(`k${i}`, value(1));
  vi.setSystemTime(Date.now() + 2 * DAY);
  expect(cache.getCache('k0')).toBeDefined(); // the oldest write, used again
  for (let i = 40; i < 150; i++) {
    cache.setCache(`k${i}`, value(1));
    if (i === 60) expect(cache.getCache('k0')).toBeDefined();
    expect(cache.getCache(`k${i}`)).toHaveLength(MB);
    expect(onDisk()).toBeLessThan(disk.size);
  }
  const left = keys();
  expect(left).not.toContain('k1');
  expect(left.length).toBeGreaterThan(40);
});

it('still serves part of a working set that is larger than the limit', async () => {
  const cache = await boot();
  const set = Array.from({ length: 64 }, (_, i) => createHash('sha256').update(String(i)).digest('hex'));
  let hits = 0;
  for (let pass = 0; pass < 5; pass++) {
    for (const key of set) {
      if (cache.getCache(key) != null) hits++;
      else cache.setCache(key, value(1));
    }
  }
  expect(hits).toBeGreaterThan(20); // of 256 reads after the first pass; strict oldest-first gets 0
});

it('skips one oversized write and keeps everything else', async () => {
  const cache = await boot();
  for (let i = 0; i < 45; i++) cache.setCache(`k${i}`, value(1));
  const before = keys();

  cache.setCacheBatch(new Map(Array.from({ length: 30 }, (_, i) => [`big${i}`, value(1)])), 'v1');
  cache.setCache('huge', value(30));
  expect(keys()).toEqual(before);

  cache.setCache('next', 'v');
  expect(cache.getCache('next')).toBe('v');
});

it('replaces a cache that has already filled its volume', async () => {
  seed(20);
  disk.size = onDisk();
  const cache = await boot();
  expect(keys()).toEqual([]);

  disk.size = 100 * MB;
  cache.setCache('k', 'v');
  expect(cache.getCache('k')).toBe('v');
});

it.each([['the volume has room', false], ['free space is unknown', true]])(
  'keeps an existing cache when %s', async (_, unreadable) => {
    seed(20);
    disk.unreadable = unreadable;
    const cache = await boot();
    expect(cache.getCache('old0')).toHaveLength(MB);
    expect(keys()).toHaveLength(20);
  },
);

it('drops entries unused for 45 days and lets other work run in between', async () => {
  seed(12, Date.now() - 46 * DAY);
  const cache = await boot();
  cache.setCache('recent', 'v');

  let turns = 0;
  let done = false;
  const other = (async () => {
    while (!done) await new Promise((r) => setImmediate(r)).then(() => turns++);
  })();
  expect(await cache.pruneCache()).toBe(12);
  done = true;
  await other;
  expect(turns).toBeGreaterThanOrEqual(12);
  expect(keys()).toEqual(['recent']);
});
