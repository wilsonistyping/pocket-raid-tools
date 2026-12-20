import { describe, expect, it } from 'vitest';
import { buildDamageMechanics } from '@raid/core';

// Top-level rows from DamageTaken viewed by Ability on Midnight Falls. The per-player
// view does not expose Glaives in any of its five-entry breakdowns.
const entries = [
  { guid: 1, name: 'Melee', total: 0 },
  { guid: 1253873, name: 'Melee', total: 263756378 },
  { guid: 1254076, name: "Heaven's Glaives", total: 80946066, abilityIcon: 'inv_glaive_1h_darknaaru_d_01.jpg' },
  { guid: 1249797, name: 'Shattered Sky', total: 2959571211 },
  { guid: 1281473, name: 'Starsplinter', total: 111574559 },
  { guid: 1279581, name: 'Starsplinter', total: 9660544 },
  { guid: 1253879, name: 'Impaled', total: 345583729 },
  { guid: 1254398, name: 'Glimmering', total: 370836616 },
  { guid: 1251649, name: 'Disintegration', total: 390134652 },
];

describe('damage mechanic discovery', () => {
  it('keeps both Starsplinters distinct, ranks the full table and matches the cast’s name to the effect', () => {
    const result = buildDamageMechanics({ entries, marqueeNames: ['Heaven’s Glaives'] });
    expect(result.map((m) => m.abilityId)).toEqual([1249797, 1251649, 1254398, 1253879, 1253873, 1281473, 1254076, 1279581]);
    expect(result.filter((m) => m.marquee).map((m) => m.abilityId))
      .toEqual([1249797, 1251649, 1254398, 1253879, 1254076]);
    expect(result.find((m) => m.abilityId === 1254076)).toMatchObject({
      name: "Heaven's Glaives", icon: 'inv_glaive_1h_darknaaru_d_01', total: 80946066,
    });
    expect(result.every((m) => m.victimCount == null)).toBe(true);
  });

  it.each(['Melee Attack', 'Swing (Off Hand)'])('keeps %s out of both marquee selection paths', (name) => {
    // Without Shattered Sky the melee row ranks fourth, ahead of Starsplinter.
    const result = buildDamageMechanics({
      entries: entries.filter((row) => row.guid !== 1249797),
      resolve: (id) => id === 1253873 ? { name } : undefined,
      marqueeNames: [name],
    });
    expect(result[3]).toMatchObject({ abilityId: 1253873, name, marquee: false });
    expect(result.filter((m) => m.marquee).map((m) => m.abilityId))
      .toEqual([1251649, 1254398, 1253879, 1281473]);
  });

  it('prefers report names and icons and avoids matching unrelated non-Latin names', () => {
    const result = buildDamageMechanics({
      entries, marqueeNames: ['Другое'],
      resolve: (id) => id === 1254076 ? { name: 'Глефы', icon: 'report.jpg' } : undefined,
    });
    expect(result.find((m) => m.abilityId === 1254076)).toMatchObject({
      name: 'Глефы', icon: 'report', marquee: false,
    });
  });

  it('rejects misses and self damage tagged Environment, but keeps actual environmental hits', () => {
    const result = buildDamageMechanics({ entries: [
      { guid: 32409, name: 'Shadow Word: Death', total: 87493 },
      { guid: 1297338, name: 'Deadly Venom', total: 24749142 },
      { guid: 132466, name: 'Chi Wave', total: 0 },
      { guid: 1, name: 'Melee', total: 802715627 },
    ] });
    expect(result.map((m) => [m.abilityId, m.marquee])).toEqual([[1, false], [1297338, true]]);
  });
});
