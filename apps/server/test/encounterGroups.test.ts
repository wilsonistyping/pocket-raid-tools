import { describe, it, expect } from 'vitest';
import { groupFightsByEncounter, findEncounterGroup } from '@raid/core';
import type { Fight } from '@raid/core';

/**
 * Report hM1HVF4qdAZcjaBk (live, 2026-10): a Heroic kill of The Coiled Altar (fight 3), an
 * Ula'tek Heroic kill (fight 4), then Mythic prog on The Coiled Altar (fights 7-19, no 17).
 * WCL reports encounterID 3429 for both Coiled Altar difficulties.
 */
const fight = (id: number, encounterID: number, difficulty: number, kill = false): Fight =>
  ({
    id,
    encounterID,
    name: encounterID === 3429 ? 'The Coiled Altar' : "Ula'tek",
    kill,
    startTime: id * 600_000,
    endTime: id * 600_000 + 300_000,
    difficulty,
    friendlyPlayers: [],
  }) as Fight;

const fights: Fight[] = [
  fight(1, 0, 4),
  fight(3, 3429, 4, true),
  fight(4, 3492, 4, true),
  ...[7, 8, 9, 10, 11, 12, 13, 14, 15, 16, 18, 19].map((id) => fight(id, 3429, 5)),
];

describe('groupFightsByEncounter', () => {
  it('keeps each difficulty of one boss in its own group', () => {
    const groups = groupFightsByEncounter(fights);
    expect(groups.map((g) => [g.encounterID, g.difficulty, g.pulls.map((p) => p.id)])).toEqual([
      [3429, 4, [3]],
      [3492, 4, [4]],
      [3429, 5, [7, 8, 9, 10, 11, 12, 13, 14, 15, 16, 18, 19]],
    ]);
  });
});

describe('findEncounterGroup', () => {
  const groups = groupFightsByEncounter(fights);

  it('returns the exact difficulty asked for', () => {
    expect(findEncounterGroup(groups, 3429, 4)?.pulls.map((p) => p.id)).toEqual([3]);
    expect(findEncounterGroup(groups, 3429, 5)?.pulls).toHaveLength(12);
    expect(findEncounterGroup(groups, 3429, 3)).toBeUndefined();
  });

  it('falls back to the highest difficulty when none is given', () => {
    expect(findEncounterGroup(groups, 3429)?.difficulty).toBe(5);
    expect(findEncounterGroup(groups, 3492)?.difficulty).toBe(4);
  });
});
