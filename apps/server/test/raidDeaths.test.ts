import { describe, expect, it } from 'vitest';
import { buildDeathDetail, buildDeathList, SEED_ABILITIES } from '@raid/core';
import type { CooldownUse, WclEvent } from '@raid/core';
import captures from './fixtures/raid/fatal-hits.json';

// WCL Deaths table + corresponding death event, with player names replaced and gear omitted.
// Coiled Altar 37/39, Midnight Falls 5, Ula'tek 8. Keep simultaneous swings and multiple
// overkills intact. The first damage source in the table is deliberately not always the killer.
function replay(index: number, casts: CooldownUse[] = [], omitTable = false) {
  const { fight, entry, actors, marker } = captures[index]!;
  const result = buildDeathList({
    encounter: { encounterID: fight.encounterID, name: fight.name, pulls: [fight] },
    actors, entriesByFight: new Map([[fight.id, omitTable ? [] : [entry]]]),
    castsByFight: new Map([[fight.id, casts]]), kit: SEED_ABILITIES,
    markersByFight: new Map([[fight.id, [{
      actorId: marker.targetID, offsetMs: marker.timestamp - fight.startTime,
      killerId: marker.killerID, abilityId: marker.killingAbilityGameID,
    }]]]),
  });
  const death = result.deaths[0]!;
  function detail(damageEvents: WclEvent[] = [], buffEvents: WclEvent[] = []) {
    return buildDeathDetail({
      death, fightStart: fight.startTime, deathTs: marker.timestamp,
      damageEvents, buffEvents,
      victimCasts: casts.filter((c) => c.actorId === entry.id),
      externalsOnVictim: casts.filter((c) => c.targetId === entry.id && c.category === 'defensive_external'),
      kit: SEED_ABILITIES, actorName: (id) => actors.find((a) => a.id === id)?.name,
      resolveAbility: (id) => id === entry.killingBlow.guid ? { name: entry.killingBlow.name } : undefined,
      encounterName: fight.name,
    });
  }
  return { death, detail };
}

describe('WCL death attribution', () => {
  it('uses the lethal source instead of the top contributor and keeps the time of impact', () => {
    const { death, detail } = replay(0);
    expect(death).toMatchObject({
      key: '37:138:168260', phase: 'P2',
      killingBlow: {
        abilityName: 'Dreadful Presence', sourceName: 'Hex Lord Malacrass', sourceId: 320,
        amount: 37387, overkill: 34849, offsetMs: 168250,
      },
    });
    expect(detail().recentDamage.map((h) => h.abilityName)).toEqual(['Despair', 'Despair', 'Dreadful Presence']);
  });

  it('separates simultaneous swings and uses only the fatal hit’s own absorb and overkill', () => {
    expect(replay(1).death.killingBlow).toMatchObject({ amount: 197764, absorbed: 27949, overkill: 2924079 });
    expect(replay(3).death.killingBlow).toMatchObject({ amount: 108013, absorbed: 15521, overkill: 31679 });
    expect(replay(4).death.killingBlow).toMatchObject({ amount: 33287, absorbed: 44000, overkill: 326390 });
  });

  it('never borrows damage from another spell for a delayed instakill', () => {
    const kb = replay(2).death.killingBlow!;
    expect(kb).toMatchObject({ sourceName: 'Hex Lord Malacrass', abilityName: 'Gravebound' });
    expect(kb.amount).toBeUndefined();
    expect(kb.overkill).toBeUndefined();
  });

  it('keeps an omitted marker navigable and recovers its hit from scoped events', () => {
    const { death, detail } = replay(0, [], true);
    expect(death.key).toBe('37:138:168260');
    expect(death.killingBlow?.amount).toBeUndefined();
    const hits = captures[0]!.entry.events.map(({ ability, ...e }) => ({ ...e, abilityGameID: ability.guid }));
    const full = detail(hits);
    expect(full.killingBlow).toMatchObject({ amount: 37387, overkill: 34849 });
    expect(full.recentDamage.map((e) => e.msBeforeDeath)).toEqual([799, 523, 10]);
  });

  it('rejects other victims, other fights and events outside the window, preserving the lethal fallback', () => {
    const { detail } = replay(0);
    const [last, previous] = captures[0]!.entry.events.map(({ ability, ...e }) => ({ ...e, abilityGameID: ability.guid }));
    expect(detail([previous!, { ...last!, targetID: 135 }, { ...last!, fight: 38 },
      { ...last!, timestamp: 6359346 }, { ...last!, timestamp: 6349344 }])
      .recentDamage.map((h) => h.amount)).toEqual([149829, 37387]);
  });
});
