import { describe, expect, it } from 'vitest';
import { buildDeathDetail, buildDeathList, normalizeCasts, SEED_ABILITIES } from '@raid/core';
import { survivalAudit } from '../../../packages/core/src/survival.js';

const resolve = (id: number) => SEED_ABILITIES.find((d) => d.id === id);
const paladin = { id: 3, name: 'Player3', type: 'Player' as const, subType: 'Paladin', spec: 'Protection' };

// Mythic Ula'tek. Same build on all four pulls, trimmed to one matching talent entry.
// Fight 9 establishes ownership. On 24/25 the Debuffs stream clears 25771 one millisecond
// before lethal damage. On 14 it clears at 44,206 ms, well before the hit at 56,738 ms.
const history = [
  { id: 9, startTime: 2946142, endTime: 3080673, cast: 3043715 },
  { id: 14, startTime: 3769494, endTime: 3835519, cast: 3783677 },
  { id: 24, startTime: 6271519, endTime: 6326551, cast: 6286775 },
  { id: 25, startTime: 6395450, endTime: 6442486, cast: 6410740 },
];
const pulls = history.map(({ id, startTime, endTime }) => ({
  id, startTime, endTime, encounterID: 3492, name: "Ula'tek", difficulty: 5,
  friendlyPlayers: [3], kill: false, fightPercentage: null,
}));
const castsByFight = new Map(history.map(({ id, startTime, cast }) => [id, normalizeCasts([{
  type: 'cast', timestamp: cast, sourceID: 3, targetID: id === 9 ? -1 : 3,
  abilityGameID: id === 9 ? 642 : 204018, fight: id,
}], { pullId: id, pullStart: startTime, resolve })]));

function replay(fight: number, timestamp: number, impact: number, guid: number, amount: number, overkill: number) {
  const pull = pulls.find((p) => p.id === fight)!;
  const hit = { type: 'damage', timestamp: impact, fight, targetID: 3, abilityGameID: guid, amount, overkill };
  const entry = { id: 3, name: paladin.name, timestamp, fight, killingBlow: { guid }, events: [hit] };
  const [death] = buildDeathList({
    encounter: { encounterID: 3492, name: pull.name, difficulty: 5, kind: 'raid', pulls },
    actors: [paladin], kit: SEED_ABILITIES, castsByFight, entriesByFight: new Map([[fight, [entry]]]),
    combatants: pulls.map((p) => ({
      type: 'combatantinfo', fight: p.id, sourceID: 3, timestamp: p.startTime, specID: 66,
      talentTree: [{ id: 102430, rank: 1, nodeID: 81469 }],
    })),
  }).deaths;
  const casts = castsByFight.get(fight)!;
  const detail = buildDeathDetail({
    death: death!, fightStart: pull.startTime, deathTs: timestamp, damageEvents: [hit], buffEvents: [],
    victimCasts: casts, externalsOnVictim: casts, kit: SEED_ABILITIES,
    resolveAbility: resolve, actorName: () => paladin.name, encounterName: pull.name,
  });
  return [death!, detail] as const;
}

describe('Forbearance on a Divine Shield candidate', () => {
  it.each([
    [24, 6315581, 6315580, 1, 132032, 161133],
    [25, 6439484, 6439467, 1286835, 5015, 4751],
  ] as const)('withholds the suggestion on fight %i', (fight, death, impact, spell, amount, overkill) => {
    for (const result of replay(fight, death, impact, spell, amount, overkill)) {
      expect(result.defenses).toEqual([]);
      expect(result.signals.map((s) => s.code)).toEqual(['readiness_unknown']);
    }
  });

  it('keeps the suggestion after Forbearance expired on fight 14', () => {
    for (const result of replay(14, 3826254, 3826232, 1292403, 119906, 122777)) {
      expect(result.defenses).toMatchObject([{ abilityId: 642, state: 'possible', observedPull: 1 }]);
    }
  });

  it('checks the recipient and current life at impact and respects a confirmed aura', () => {
    const [death] = replay(14, 3826254, 3826232, 1292403, 119906, 122777);
    const impact = death.killingBlow!.offsetMs!;
    const incoming = { ...castsByFight.get(14)![0]!, actorId: 129, offsetMs: impact - 29_999 };
    const audit = (cast = incoming, previousDeathMs?: number, snapshot?: string) => survivalAudit({
      death: { ...death, previousDeathMs }, kit: SEED_ABILITIES, victimCasts: [],
      externalsOnVictim: [cast], actorName: () => undefined, observedOn: (_, id) => id === 642 ? 1 : undefined,
      auras: { fightStart: 0, events: [], snapshot },
    }).defenses.find((d) => d.abilityId === 642)?.state;
    for (const abilityId of [1022, 633, 204018]) expect(audit({ ...incoming, abilityId })).toBeUndefined();
    expect(audit({ ...incoming, actorId: 3, targetId: 129 })).toBe('possible');
    expect(audit({ ...incoming, pullId: 24 })).toBe('possible');
    expect(audit({ ...incoming, offsetMs: impact - 30_000 })).toBe('possible');
    expect(audit({ ...incoming, offsetMs: impact + 1 })).toBe('possible');
    expect(audit(incoming, incoming.offsetMs)).toBe('possible');
    expect(audit(incoming, undefined, '642.')).toBe('active');
  });

  it('retains a prior Divine Shield cast past its base cooldown and still considers Divine Protection', () => {
    const [base] = replay(14, 3826254, 3826232, 1292403, 119906, 122777);
    const impact = 340_000;
    const { defenses } = survivalAudit({
      death: { ...base, offsetMs: impact + 1, killingBlow: { ...base.killingBlow!, offsetMs: impact } },
      kit: SEED_ABILITIES, actorName: () => undefined, observedOn: (_, id) => id === 498 ? 1 : undefined,
      victimCasts: [{ ...castsByFight.get(9)![0]!, pullId: 14, offsetMs: 20_000 }],
      externalsOnVictim: [{ ...castsByFight.get(14)![0]!, offsetMs: impact - 25_000 }],
    });
    expect(defenses.find((d) => d.abilityId === 642)?.state).toBe('cast');
    expect(defenses.find((d) => d.abilityId === 498)?.state).toBe('possible');
  });
});
