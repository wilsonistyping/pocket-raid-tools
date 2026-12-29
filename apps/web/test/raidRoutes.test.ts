// @vitest-environment node

import { describe, expect, it } from 'vitest';
import { parseAppPath, routePath, type AppRoute } from '../src/format.js';

const base = { code: 'hM1HVF4qdAZcjaBk', view: 'encounter', encounterID: 3429, difficulty: 5 } as const;
const path = '/hM1HVF4qdAZcjaBk/encounter/3429/mythic';

describe('raid analysis links', () => {
  it.each<[string, Partial<AppRoute>]>([
    ['deaths', { section: 'deaths' }],
    ['deaths/player/12', { section: 'deaths', actorId: 12 }],
    ['deaths/death/7:12:0', { section: 'deaths', deathKey: '7:12:0' }],
    ['deaths/player/12/death/7:12:154', { section: 'deaths', actorId: 12, deathKey: '7:12:154' }],
    ['damage', { section: 'damage' }],
    ['damage/pull/7', { section: 'damage', pullId: 7 }],
    ['damage/abilities/none', { section: 'damage', abilityIds: [] }],
    ['damage/player/12/abilities/2,10', { section: 'damage', actorId: 12, abilityIds: [2, 10] }],
  ])('round trips %s', (tail, sub) => {
    const route = { ...base, ...sub };
    expect(routePath(route)).toBe(path + '/' + tail);
    expect(parseAppPath(path + '/' + tail + '/')).toEqual(route);
  });

  it('sorts and deduplicates mechanic IDs in both directions without changing the selection', () => {
    const abilityIds = [10, 2, 10];
    expect(routePath({ ...base, section: 'damage', abilityIds })).toBe(path + '/damage/abilities/2,10');
    expect(abilityIds).toEqual([10, 2, 10]);
    expect(parseAppPath(path + '/damage/abilities/10,2,10')?.abilityIds).toEqual([2, 10]);
  });

  it.each([
    'deaths/player/0', 'deaths/death/7:12', 'deaths/death/0:12:30', 'deaths/death/7:12:-1',
    'deaths/player/4/death/7:12:30', 'deaths/death/7:12:9007199254740992', 'deaths/pull/7',
    'damage/player/4/pull/7', 'damage/abilities/', 'damage/abilities/0', 'damage/abilities/3,,4',
    'damage/abilities/2e3', 'damage/abilities/9007199254740992', 'damage/pull/9007199254740992',
    'damage/abilities/none/extra', 'damage/player/-2', 'damage/death/7:12:30',
  ])('rejects %s', (tail) => {
    expect(parseAppPath(path + '/' + tail)).toBeNull();
  });
});
