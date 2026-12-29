import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import Database from 'better-sqlite3';
import { expect, it, vi } from 'vitest';

// The migration must reopen the database prepared on disk below.
vi.unmock('../../src/env.js');

it('drops stored Wowhead tooltips from an existing cache and keeps everything else', async () => {
  const path = join(mkdtempSync(join(tmpdir(), 'prt-cache-')), 'old.sqlite');
  const old = new Database(path);
  old.exec('CREATE TABLE cache (key TEXT PRIMARY KEY, value TEXT NOT NULL, created_at INTEGER NOT NULL)');
  const add = old.prepare('INSERT INTO cache VALUES (?, ?, ?)');
  for (const key of ['wh:spell:871', 'wh:tooltip:871', 'wh:item:19019:', 'raidbots:talents:live', 'report']) {
    add.run(key, 'v', Date.now());
  }
  old.close();

  process.env.CACHE_DB_PATH = path;
  await import('../../src/cache/db.js');

  const keys = new Database(path, { readonly: true }).prepare('SELECT key FROM cache ORDER BY key').pluck().all();
  expect(keys).toEqual(['raidbots:talents:live', 'report']);
});
