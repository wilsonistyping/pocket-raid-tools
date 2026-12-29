import { afterEach, beforeEach, expect, it, vi } from 'vitest';

const cache = vi.hoisted(() => ({ getCache: vi.fn(), setCache: vi.fn() }));
vi.mock('../src/cache/db.js', () => cache);

const day = 24 * 60 * 60 * 1000;
const picks = [{ id: 112572, nodeID: 90684, rank: 1 }];
const specs = [{
  specId: 261,
  classNodes: [{ id: 90684, posX: 3900, posY: 1500, entries: [{ id: 112572, spellId: 2094 }] }],
  specNodes: [{ id: 90690, posX: 12300, posY: 1500, entries: [{ id: 112578, spellId: 91023 }] }],
}];
const enchants = [
  { id: 7961, displayName: 'Enchant Helm - Empowered Hex of Leeching 2' },
  { id: 8031, displayName: "Enchant Shoulders - Silvermoon's Mending 2" },
];
const fetch = vi.fn(async (url: string) => Response.json(url.endsWith('/talents.json') ? specs : enchants));

beforeEach(() => {
  vi.resetModules();
  vi.stubGlobal('fetch', fetch);
});

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  vi.resetAllMocks();
});

async function services() {
  const { getPlayerTalents } = await import('../src/services/talents.js');
  const { getEnchantNames } = await import('../src/services/enchants.js');
  const talents = (icon: string) => getPlayerTalents(261, picks, [{ gameID: 2094, icon }]);
  const batch = () => Promise.all([
    talents('first'), talents('second'), getEnchantNames([7961]), getEnchantNames([8031]),
  ]);
  return { getPlayerTalents, getEnchantNames, batch };
}

function expectWork(reads: number, requests: number, writes: number) {
  expect(cache.getCache).toHaveBeenCalledTimes(reads);
  expect(fetch).toHaveBeenCalledTimes(requests);
  expect(cache.setCache).toHaveBeenCalledTimes(writes);
}

it('shares cold and expired loads while resolving icons and gear per player', async () => {
  const { batch } = await services();
  const now = vi.spyOn(Date, 'now').mockReturnValue(0);
  const [first, second, helm, shoulders] = await batch();
  expect(first?.classTree.nodes[0]?.icon).toBe('first');
  expect(second?.classTree.nodes[0]?.icon).toBe('second');
  expect([...helm]).toEqual([[7961, enchants[0]!.displayName]]);
  expect([...shoulders]).toEqual([[8031, enchants[1]!.displayName]]);
  expectWork(2, 2, 2);

  vi.clearAllMocks();
  now.mockReturnValue(day - 1);
  await batch();
  expectWork(0, 0, 0);
  now.mockReturnValue(day);
  await batch();
  expectWork(2, 2, 2);
});

it('retries a failed talent fetch without reloading enchants', async () => {
  const { batch } = await services();
  fetch.mockRejectedValueOnce(new Error('offline'));
  const [first, second, helm] = await batch();
  expect([first, second]).toEqual([undefined, undefined]);
  expect(helm.get(7961)).toBe(enchants[0]!.displayName);
  expectWork(2, 2, 1);
  vi.clearAllMocks();
  expect((await batch())[0]).toBeDefined();
  expectWork(1, 1, 1);
});

it('clears rejected loads for both datasets', async () => {
  const { batch } = await services();
  cache.getCache.mockImplementation(() => { throw new Error('read failed'); });
  await expect(batch()).rejects.toThrow('read failed');
  expectWork(2, 0, 0);
  cache.getCache.mockReset();
  await batch();
  expectWork(2, 2, 2);
});

it('keeps stale data in memory after a failed refresh without overwriting SQLite', async () => {
  const { batch } = await services();
  const now = vi.spyOn(Date, 'now').mockReturnValue(day - 1);
  cache.getCache.mockImplementation((key: string) =>
    JSON.stringify(key === 'raidbots:talents:live' ? { fetchedAt: 0, specs } : { fetchedAt: 0, enchants }));
  await batch();
  expectWork(2, 0, 0);

  vi.clearAllMocks();
  now.mockReturnValue(day);
  fetch.mockRejectedValue(new Error('offline'));
  const [first, , helm] = await batch();
  expect(first?.classTree.nodes[0]?.icon).toBe('first');
  expect(helm.get(7961)).toBe(enchants[0]!.displayName);
  now.mockReturnValue(2 * day - 1);
  await batch();
  expectWork(2, 2, 0);
});

it('skips both datasets without talent selections, a spec or enchanted gear', async () => {
  const { getPlayerTalents, getEnchantNames } = await services();
  expect(await getPlayerTalents(261, [], [])).toBeUndefined();
  expect(await getPlayerTalents(undefined, picks, [])).toBeUndefined();
  expect(await getEnchantNames([])).toEqual(new Map());
  expectWork(0, 0, 0);
});
