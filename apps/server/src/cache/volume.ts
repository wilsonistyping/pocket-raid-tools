import Database from 'better-sqlite3';
import { rmSync, statfsSync, statSync } from 'node:fs';
import { dirname } from 'node:path';

const MB = 1024 * 1024;
/** Largest single write kept. The biggest recorded one, a full WCL event page, is 8.5 MB. */
export const MAX_WRITE_BYTES = 16 * MB;
/** WAL space: one such write on top of the ~4 MB SQLite leaves there between checkpoints. */
const WAL_BYTES = MAX_WRITE_BYTES + 8 * MB;
/** The file can also pass the cap by one write before eviction catches up. */
const RESERVE_BYTES = WAL_BYTES + MAX_WRITE_BYTES + 8 * MB;

const files = (path: string) => [path, `${path}-wal`, `${path}-shm`];

function freeBytes(path: string): number {
  const { bavail, bsize } = statfsSync(dirname(path));
  return bavail * bsize;
}

function openWal(path: string): Database.Database {
  const db = new Database(path);
  db.pragma('journal_mode = WAL');
  return db;
}

/**
 * Open the cache, replacing it when it has filled its volume. SQLite can't get out of that state:
 * every write, DELETE and VACUUM included, needs WAL space that a full volume no longer has.
 */
export function openCacheFile(path: string): Database.Database {
  const db = openWal(path);
  try {
    if (freeBytes(path) >= WAL_BYTES) return db;
    try {
      db.pragma('wal_checkpoint(TRUNCATE)');
    } catch {
      // A full volume can't checkpoint either.
    }
    if (freeBytes(path) >= WAL_BYTES) return db;
  } catch {
    return db; // The filesystem doesn't report its space, so there is no proof it is full.
  }
  console.warn('[cache] volume full, starting an empty cache');
  db.close();
  try {
    // Database first: SQLite discards a WAL without its database, but a database that lost its WAL
    // halfway through a checkpoint is corrupt.
    for (const file of files(path)) rmSync(file, { force: true });
  } catch (err) {
    console.warn('[cache] could not replace the cache:', err);
  }
  return openWal(path);
}

/** What the cache may hold: the space it has now plus what is free, less room for the WAL. */
export function cacheCapBytes(path: string): number {
  try {
    const own = files(path).reduce((sum, f) => sum + (statSync(f, { throwIfNoEntry: false })?.size ?? 0), 0);
    const space = own + freeBytes(path);
    return Math.max(space - RESERVE_BYTES, space / 2);
  } catch {
    return 400 * MB; // Unknown space: what the 500 MB production volume allows.
  }
}
