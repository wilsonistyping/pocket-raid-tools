import type { AbilityDef } from '@raid/core';
import Database from 'better-sqlite3';
import { afterAll, beforeEach, expect, it, vi } from 'vitest';

// Trace executed statements on a real, private SQLite connection, including reused statements.
let scans = 0;
const db = new Database(':memory:', {
  verbose(sql) {
    if (sql === 'SELECT * FROM abilities') scans++;
  },
});
vi.doMock('better-sqlite3', () => ({ default: function () { return db; } }));
vi.doMock('../../src/env.js', () => ({ env: { CACHE_DB_PATH: ':memory:' } }));
const { allAbilities, loadAbilityMap, upsertAbility } = await import('../../src/cache/db.js');
afterAll(() => db.close());

const custom: AbilityDef = {
  id: -1, name: 'Custom ability', category: 'custom', aliases: [-2],
  excludeSpecs: ['Holy'], specCategory: { Feral: 'major_dps' }, classCategory: { Druid: 'utility' },
};
beforeEach(() => {
  upsertAbility(custom);
  scans = 0;
});

it('includes custom rows saved before startup without reading the map during seeding', async () => {
  vi.resetModules();
  const restarted = await import('../../src/cache/db.js');
  expect(scans).toBe(0);
  expect(restarted.loadAbilityMap().get(custom.id)).toEqual(custom);
  expect(scans).toBe(1);
});

it('loads the map once, then refreshes it on the next read after a successful write', () => {
  const original = loadAbilityMap();
  expect(() => upsertAbility({ ...custom, id: 1.5 })).toThrow(/datatype mismatch/);
  expect(loadAbilityMap().get(custom.id)).toEqual(custom);
  expect(scans).toBe(1);

  const updated = { ...custom, name: 'Updated ability', aliases: [-3] };
  upsertAbility(updated);
  expect(scans).toBe(1);
  const refreshed = loadAbilityMap();
  expect(refreshed.get(custom.id)).toEqual(updated);
  expect(loadAbilityMap()).toEqual(refreshed);
  expect(scans).toBe(2);
  expect(original.get(custom.id)).toEqual(custom);
});

it('keeps map entries, nested values and the sorted list independent for each caller', () => {
  const map = loadAbilityMap();
  const def = map.get(custom.id)!;
  def.name = 'Edited locally';
  def.aliases!.push(-4);
  def.excludeSpecs!.pop();
  def.specCategory!.Feral = 'utility';
  def.classCategory!.Druid = 'major_dps';
  map.clear();

  const next = loadAbilityMap();
  const list = allAbilities();
  const listed = list.find((d) => d.id === custom.id)!;
  expect(listed).toEqual(custom);
  listed.aliases!.pop();
  expect(next.get(custom.id)).toEqual(custom);
  expect(allAbilities().find((d) => d.id === custom.id)).toEqual(custom);
  expect([...next.keys()]).toEqual(db.prepare('SELECT id FROM abilities').pluck().all());
  expect(list.map((d) => d.id)).toEqual(db.prepare('SELECT id FROM abilities ORDER BY category, name').pluck().all());
});
