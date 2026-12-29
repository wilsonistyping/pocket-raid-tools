import { expect, it } from 'vitest';
import { buildPlayerTalents, type RaidbotsSpec } from '@raid/core';

// Small test tree in game order, including an invisible node and two hero subtrees.
const spec: RaidbotsSpec = {
  specId: 261,
  fullNodeOrder: [2, 1, 3, 99, 7, 4, 5, 6],
  classNodes: [
    { id: 1, posX: 0, posY: 0, type: 'choice', entries: [{ id: 11, spellId: 101 }, { id: 12, spellId: 102 }] },
    { id: 3, posX: 0, posY: 600, type: 'single', entries: [{ id: 31, spellId: 301, maxRanks: 3 }] },
  ],
  specNodes: [{
    id: 2, posX: 0, posY: 0, type: 'tiered', maxRanks: 4,
    entries: [{ id: 21, spellId: 201 }, { id: 22, spellId: 202 }, { id: 23, spellId: 203 }],
  }],
  subTreeNodes: [{
    id: 7, posX: 0, posY: 0, type: 'subtree',
    entries: [{ id: 71, traitSubTreeId: 40 }, { id: 72, traitSubTreeId: 50, name: 'Tree 50' }],
  }],
  heroNodes: [
    { id: 4, posX: 0, posY: 0, subTreeId: 40, freeNode: true, entries: [{ id: 41, spellId: 401 }] },
    { id: 5, posX: 0, posY: 0, subTreeId: 50, freeNode: true, entries: [{ id: 51, spellId: 501 }] },
    { id: 6, posX: 0, posY: 600, subTreeId: 50, entries: [{ id: 61, spellId: 601 }] },
  ],
};

// Read the v2 fields independently of the writer. Full purchases omit the six rank bits.
function decode(code: string) {
  const alphabet = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/';
  const bits = [...code].flatMap((char) =>
    Array.from({ length: 6 }, (_, bit) => (alphabet.indexOf(char) >> bit) & 1));
  function read(width = 1) {
    const field = bits.splice(0, width);
    expect(field).toHaveLength(width);
    return field.reduce((value, bit, i) => value + (bit << i), 0);
  }
  expect([read(8), read(16)]).toEqual([2, spec.specId]);
  expect(bits.splice(0, 128)).toEqual(Array(128).fill(0));
  const nodes = [4, 1, 3, 1, 1, 1, 1, 1].map((maxRanks) => {
    if (!read()) return null;
    if (!read()) return 'granted';
    const partial = read();
    const rank = partial ? read(6) : maxRanks;
    if (partial) expect(rank).toBeLessThan(maxRanks);
    return read() ? { rank, choice: read(2) } : { rank };
  });
  expect(bits.length).toBeLessThan(6);
  expect(bits).not.toContain(1);
  return nodes;
}

const first = { nodeID: 2, id: 21, rank: 1 };
const middle = { nodeID: 2, id: 22, rank: 2 };
const last = { nodeID: 2, id: 23, rank: 1 };
const single = { nodeID: 3, id: 31, rank: 2 };

it.each([
  { order: '1+2+1', tiers: [first, middle, last], rank: 4 },
  { order: '1+1+2', tiers: [first, last, middle], rank: 4 },
  { order: '2+1', tiers: [middle, first], rank: 3 },
])('exports the displayed apex rank for $order', ({ tiers, rank }) => {
  const talents = buildPlayerTalents(spec, [...tiers, single])!;
  expect(talents.specTree.nodes[0]).toMatchObject({ rank, spellId: 201 });
  expect(decode(talents.exportCode!)).toEqual([{ rank }, null, { rank: 2 }, null, null, null, null, null]);
});

it.each([
  { id: 11, spellId: 101, choice: 0 },
  { id: 12, spellId: 102, choice: 1 },
])('keeps choice $choice, the hero selector and granted nodes aligned', ({ id, spellId, choice }) => {
  const talents = buildPlayerTalents(spec, [
    { nodeID: 1, id, rank: 1 }, single, { nodeID: 6, id: 61, rank: 1 }, { nodeID: 5, id: 51, rank: 1 },
  ])!;
  expect(talents.classTree.nodes[0]).toMatchObject({ rank: 1, spellId });
  expect(talents.heroTreeName).toBe('Tree 50');
  expect(talents.heroTree?.nodes.map((n) => n.nodeId)).toEqual([5, 6]);
  expect(decode(talents.exportCode!)).toEqual([
    null, { rank: 1, choice }, { rank: 2 }, null, { rank: 1, choice: 1 }, null, 'granted', { rank: 1 },
  ]);
});

it.each([
  { reason: 'unknown entry', ids: [13] },
  { reason: 'conflicting entries', ids: [12, 11] },
])('keeps other talents but offers no export or picked side for $reason', ({ ids }) => {
  const choices = ids.map((id) => ({ nodeID: 1, id, rank: 1 }));
  const talents = buildPlayerTalents(spec, [single, first, ...choices])!;
  expect(talents.classTree.nodes[1]).toMatchObject({ rank: 2, spellId: 301 });
  expect(talents.classTree.nodes[0]?.rank).toBe(0);
  expect(talents.exportCode).toBeUndefined();
  expect(buildPlayerTalents(spec, choices)).toBeUndefined();
});

it('does not pick a hero entry just because both subtree IDs are missing', () => {
  const selector = { ...spec.subTreeNodes![0]!, entries: [{ id: 71, name: 'Tree 40' }] };
  const talents = buildPlayerTalents({ ...spec, subTreeNodes: [selector] }, [single])!;
  expect(talents.heroTreeName).toBeUndefined();
  expect(decode(talents.exportCode!)[4]).toBeNull();
});

it('still renders without a node order and omits a tree with too few matching selections', () => {
  const talents = buildPlayerTalents({ ...spec, fullNodeOrder: undefined }, [single])!;
  expect(talents.classTree.nodes[1]?.rank).toBe(2);
  expect(talents.exportCode).toBeUndefined();
  expect(buildPlayerTalents(spec, [single, { nodeID: 98, id: 1, rank: 1 }, { nodeID: 99, id: 2, rank: 1 }]))
    .toBeUndefined();
});
