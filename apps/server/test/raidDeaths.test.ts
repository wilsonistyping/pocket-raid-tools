import { describe, expect, it } from 'vitest';
import { buildDeathDetail, buildDeathList, normalizeCasts, SEED_ABILITIES } from '@raid/core';
import type { CooldownUse, WclEvent } from '@raid/core';
import fatalHits from './fixtures/raid/fatal-hits.json';
import defenseWindows from './fixtures/raid/defense-windows.json';
import defenseAuras from './fixtures/raid/defense-auras.json';
import priestCasts from './fixtures/raid/priest-casts.json';
import { observedBuilds, survivalAudit } from '../../../packages/core/src/survival.js';

const captures = [...fatalHits, ...defenseWindows];
const resolve = (id: number) => SEED_ABILITIES.find((d) => d.id === id || d.aliases?.includes(id));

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

describe('Survival evidence', () => {
  // Real aura applications, cleanup, fatal damage snapshots and nearest matching casts. The
  // Obsidian Scales cast nearest in time is from player 7, but the aura came from player 10.
  it.each([
    [0, 97462, 'raid_cd', 2],
    [1, 115203, 'personal', 21],
    [2, 198589, 'personal', 18],
    [3, 51052, 'raid_cd', undefined],
    [4, 363916, 'external', 10],
    [5, 357170, 'personal', 10], // Time Dilation on its own caster
  ] as const)('matches a distinct aura or caster at impact (capture %i)', (i, id, kind, fromActorId) => {
    const a = defenseAuras[i]!;
    const pullId = a.events[0]!.fight;
    const death = {
      ...replay(0).death, pullId, actorId: a.actorId, class: a.class, spec: a.spec,
      offsetMs: a.impact - a.fightStart, killingBlow: undefined,
    };
    const { defenses } = survivalAudit({
      death, kit: SEED_ABILITIES, actorName: (id) => `Player${id}`,
      victimCasts: normalizeCasts(a.casts, { pullId, pullStart: a.fightStart, resolve }),
      externalsOnVictim: [], auras: { fightStart: a.fightStart, events: a.events, snapshot: a.snapshot },
    });
    const matching = defenses.filter((d) => d.abilityId === id);
    expect(matching).toMatchObject([{ kind, state: 'active', fromActorId }]);
    expect(matching[0]?.fromActorName).toBe(fromActorId && fromActorId !== a.actorId ? `Player${fromActorId}` : undefined);
  });

  it('keeps a depleted self-cast Life Cocoon as a personal cast only', () => {
    const a = defenseAuras[6]!;
    const pullId = a.events[0]!.fight;
    const casts = normalizeCasts(a.casts, { pullId, pullStart: a.fightStart, resolve });
    const { defenses } = survivalAudit({
      death: {
        ...replay(0).death, pullId, actorId: a.actorId, class: a.class, spec: a.spec,
        offsetMs: a.impact - a.fightStart, killingBlow: undefined,
      },
      kit: SEED_ABILITIES, actorName: (id) => `Player${id}`, victimCasts: casts, externalsOnVictim: casts,
      auras: { fightStart: a.fightStart, events: a.events, snapshot: a.snapshot },
    });
    expect(defenses.filter((d) => d.abilityId === 116849)).toMatchObject([{
      kind: 'personal', state: 'cast', fromActorId: 11, fromActorName: undefined, sinceLastUseMs: 9529,
    }]);
  });

  it('does not infer the Ironbark caster from its category or a nearby cast without a recorded aura source', () => {
    const { fight, casts, hits, buffs } = defenseWindows[0]!;
    const uses = normalizeCasts(casts, { pullId: fight.id, pullStart: fight.startTime, resolve });
    const { detail } = replay(fatalHits.length, uses);
    for (const events of [[], buffs.map((e) => ({ ...e, sourceID: -1 }))]) {
      expect(detail(hits, events).defenses.find((d) => d.abilityId === 102342)).toMatchObject({
        kind: 'unknown', state: 'active', fromActorId: undefined, fromActorName: undefined,
      });
    }
  });

  it('does not list a defensive press from the previous life as a cast this life', () => {
    const { fight, casts } = defenseWindows[0]!;
    const uses = normalizeCasts(casts, { pullId: fight.id, pullStart: fight.startTime, resolve });
    const { death } = replay(fatalHits.length, uses);
    const { defenses } = survivalAudit({
      death: { ...death, previousDeathMs: death.offsetMs - 100 }, kit: SEED_ABILITIES,
      actorName: () => undefined, victimCasts: uses, externalsOnVictim: uses,
    });
    expect(death.defenses.some((d) => d.state === 'cast')).toBe(true);
    expect(defenses).toEqual([]);
  });

  it('does not offer a Shadow spell or healer-category override to the Discipline priest, with the real casts', () => {
    const casts = normalizeCasts(priestCasts, { pullId: 37, pullStart: 6191085, resolve });
    expect(casts.length).toBeGreaterThan(10);
    const { death, detail } = replay(0, casts);
    for (const result of [death, detail()]) {
      expect(result.spec).toBe('Discipline');
      expect(result.preventability).toBe('unknown');
      expect(result.defenses).toEqual([]);
      expect(result.signals.map((s) => s.code)).toEqual(['readiness_unknown']);
    }
  });

  it('uses the buff snapshot at impact even when the log removes the auras during death cleanup', () => {
    const read = (i: number) => {
      const { fight, casts, hits, buffs } = defenseWindows[i]!;
      const uses = normalizeCasts(casts, { pullId: fight.id, pullStart: fight.startTime, resolve });
      return replay(fatalHits.length + i, uses).detail(hits, buffs);
    };
    const druid = read(0);
    expect(druid.defenses.filter((d) => d.state === 'active')).toMatchObject([
      { name: 'Barkskin', kind: 'personal' },
      { name: 'Ironbark', kind: 'external', fromActorName: 'Player9' },
    ]);
    expect(read(1).defenses.filter((d) => d.state === 'active').map((d) => d.abilityId).sort()).toEqual([48707, 48792]);
    const shadow = read(2);
    expect(shadow.defenses).toMatchObject([{ abilityId: 47585, state: 'active' }]);
    expect(shadow.preventability).toBe('no_fault');
    expect(shadow.signals[0]?.code).toBe('no_fault');
  });

  it('keeps a cast separate from an aura, scopes it to its victim, and respects early removal', () => {
    const { fight, casts, hits, buffs } = defenseWindows[0]!;
    const uses = normalizeCasts(casts, { pullId: fight.id, pullStart: fight.startTime, resolve });
    const { death, detail } = replay(fatalHits.length, uses);
    expect(death.defenses.find((d) => d.abilityId === 102342)?.state).toBe('cast');
    const noSnapshot = hits.map(({ buffs, ...e }) => e);
    const removed = buffs.map((e) => e.type === 'removebuff' ? { ...e, timestamp: e.timestamp - 1 } : e);
    const otherPlayer = { ...buffs[0]!, type: 'applybuff', abilityGameID: 102342, targetID: 22 };
    expect(detail(noSnapshot, [...removed, otherPlayer]).defenses.some((d) => d.state === 'active')).toBe(false);
    const stillUp = detail(noSnapshot, buffs.filter((e) => e.type !== 'removebuff'));
    expect(stillUp.defenses.find((d) => d.abilityId === 102342)?.state).toBe('active');
  });

  it('borrows ownership only from the same actor with matching spec, talent entries and ranks on another pull', () => {
    const death = replay(fatalHits.length).death;
    const { fight, casts } = defenseWindows[0]!;
    const uses = normalizeCasts(casts, { pullId: fight.id, pullStart: fight.startTime, resolve });
    const talentTree = [{ nodeID: 90269, id: 112121, rank: 1 }, { nodeID: 90270, id: 112122, rank: 1 }];
    const info = { type: 'combatantinfo', fight: fight.id, sourceID: death.actorId, specID: 102, talentTree, timestamp: fight.startTime };
    const other = { ...info, fight: 22, talentTree: [...talentTree].reverse() };
    const history = new Map([[22, uses.map((c) => ({ ...c, pullId: 22 }))]]);
    const audit = (events: WclEvent[]) => survivalAudit({
      death, kit: SEED_ABILITIES, victimCasts: [], externalsOnVictim: [], actorName: () => undefined,
      observedOn: observedBuilds(events, history, new Map([[fight.id, 1], [22, 2]])),
    });
    expect(audit([info, other]).defenses).toMatchObject([{ abilityId: 22812, state: 'possible', observedPull: 2 }]);
    for (const changes of [{ specID: 103 }, { sourceID: 14 }, { talentTree: [] },
      { talentTree: [{ ...talentTree[0]!, rank: 2 }, talentTree[1]] }]) {
      expect(audit([info, { ...other, ...changes }]).defenses).toEqual([]);
    }
  });

  it('compares the last successful cast before impact to the nominal cooldown, without claiming a save', () => {
    const { death } = replay(0);
    const spec = { ...death, spec: 'Shadow' };
    const use = (offsetMs: number) => normalizeCasts([{
      type: 'cast', sourceID: 138, abilityGameID: 47585, timestamp: offsetMs,
    }], { pullId: 37, pullStart: 0, resolve })[0]!;
    const audit = (offset: number, who = spec, kit = SEED_ABILITIES) => survivalAudit({
      death: who, kit, victimCasts: [use(168255), use(offset), use(1000)], externalsOnVictim: [], actorName: () => undefined,
    });
    expect(audit(48250).defenses).toMatchObject([{ state: 'possible', sinceLastUseMs: 120000 }]);
    expect(audit(48251).defenses).toMatchObject([{ state: 'cast', sinceLastUseMs: 119999 }]);
    expect(audit(48250, death).defenses).toEqual([]);
    const spell = resolve(47585)!;
    for (const gate of [{ excludeSpecs: ['Shadow'] }, { heroSpec: 'Unconfirmed' }, { cooldownSec: undefined },
      { specCategory: { Shadow: 'healer_cd' as const } }]) {
      expect(audit(48250, spec, [{ ...spell, ...gate }]).defenses).toEqual([]);
    }
  });
});
