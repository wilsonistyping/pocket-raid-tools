import { describe, expect, it, vi } from 'vitest';
import { buildDeathDetail, buildDeathList, deathRecord, fatalImpact, normalizeCasts, SEED_ABILITIES } from '@raid/core';
import type { CooldownUse, WclEvent } from '@raid/core';
import fatalHits from './fixtures/raid/fatal-hits.json';
import defenseWindows from './fixtures/raid/defense-windows.json';
import defenseAuras from './fixtures/raid/defense-auras.json';
import priestCasts from './fixtures/raid/priest-casts.json';
import * as kit from '../../../packages/core/src/kit.js';
import { createSurvivalAudit, observedBuilds, survivalAudit } from '../../../packages/core/src/survival.js';

const captures = [...fatalHits, ...defenseWindows];
const resolve = (id: number) => SEED_ABILITIES.find((d) => d.id === id || d.aliases?.includes(id));

// WCL Deaths table + corresponding death event, with player names replaced and gear omitted.
// Coiled Altar 37/39, Midnight Falls 5, Ula'tek 8. Keep simultaneous swings and multiple
// overkills intact. The first damage source in the table is deliberately not always the killer.
function replay(index: number, casts: CooldownUse[] = [], omitTable = false, recap?: WclEvent[]) {
  const { fight, entry, actors, marker } = captures[index]!;
  const result = buildDeathList({
    encounter: { encounterID: fight.encounterID, name: fight.name, pulls: [fight] },
    actors, entriesByFight: new Map([[fight.id, omitTable ? [] : [{ ...entry, events: recap ?? entry.events }]]]),
    castsByFight: new Map([[fight.id, casts]]), kit: SEED_ABILITIES,
    markersByFight: new Map([[fight.id, [{
      actorId: marker.targetID, offsetMs: marker.timestamp - fight.startTime,
      killerId: marker.killerID, abilityId: marker.killingAbilityGameID,
      killerInstance: 'killerInstance' in marker ? marker.killerInstance : undefined,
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
  // Midnight Falls, pull 17. WCL recorded The Darkwell 34 ms before the death event.
  const fight = { id: 17, encounterID: 3183, name: 'Midnight Falls', startTime: 3511097, endTime: 3639504, difficulty: 5, kill: false };
  const marker = { type: 'death', timestamp: 3639487, targetID: 3, killerID: -1, killingAbilityGameID: 1282028, fight: 17 };
  const instant = {
    type: 'instakill', timestamp: 3639453, targetID: 3, source: { name: 'Environment', id: -1 },
    ability: { name: 'The Darkwell', guid: 1282028 }, fight: 17,
  };
  function darkwell(events: WclEvent[], deathSaveTime?: number) {
    const entry = {
      id: 3, name: 'Player3', type: 'Paladin', icon: 'Paladin-Retribution', timestamp: marker.timestamp,
      fight: 17, overkill: 0, killingBlow: instant.ability, events,
    };
    return buildDeathList({
      encounter: { encounterID: 3183, name: fight.name, pulls: [fight] }, actors: [],
      entriesByFight: new Map([[17, [entry]]]), castsByFight: new Map(), kit: SEED_ABILITIES,
      markersByFight: new Map([[17, [deathRecord({ ...marker, deathSaveTime }, fight.startTime)!]]]),
    }).deaths[0]!;
  }

  it('times an instant kill without treating it as damage or suggesting a defensive', () => {
    const death = darkwell([instant]);
    const detail = (base: typeof death, damageEvents: WclEvent[]) => buildDeathDetail({
      death: base, fightStart: fight.startTime, deathTs: marker.timestamp, encounterName: fight.name,
      damageEvents, buffEvents: [{ ...instant, type: 'applybuff', abilityGameID: 642, sourceID: 3, timestamp: 3639454 }],
      victimCasts: [], externalsOnVictim: [], kit: SEED_ABILITIES, observedOn: () => 1,
      resolveAbility: resolve, actorName: () => undefined,
    });
    const flat = { type: 'instakill', targetID: 3, sourceID: -1, timestamp: 3639453, abilityGameID: 1282028, fight: 17 };
    for (const report of [death, detail(death, []), detail(darkwell([]), [flat])]) {
      expect(report).toMatchObject({
        offsetMs: 128390, killingBlow: { offsetMs: 128356, abilityName: 'The Darkwell' },
        preventability: 'unknown', defenses: [], recentDamage: [],
      });
      expect(report.killingBlow?.amount).toBeUndefined();
      expect(report.killingBlow?.overkill).toBeUndefined();
    }
  });

  it('requires one matching instant kill and gives a valid death save priority', () => {
    const unrelated = [
      { ...instant, source: { id: 3 } }, { ...instant, targetID: 4 }, { ...instant, fight: 18 },
      { ...instant, ability: { guid: 123982 } }, { ...instant, timestamp: marker.timestamp + 1 },
      { ...instant, timestamp: marker.timestamp - 10001 },
    ];
    expect(darkwell(unrelated).killingBlow?.offsetMs).toBeUndefined();
    expect(darkwell([...unrelated, instant]).killingBlow?.offsetMs).toBe(128356);
    expect(darkwell([instant, { ...instant, timestamp: 3639454 }]).killingBlow?.offsetMs).toBeUndefined();
    expect(darkwell([instant], 3636453).killingBlow).toMatchObject({ offsetMs: 125356, deathSave: 'Death save' });
  });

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

  it.each([
    ['an earlier hit with more overkill', 1000, 34850],
    ['a simultaneous hit with less overkill', 0, 1],
  ] as const)('ranks the lethal hit above %s regardless of which stream reports it', (_, earlierBy, overkill) => {
    const { ability, ...event } = fatalHits[0]!.entry.events[0]!;
    const lethal = { ...event, abilityGameID: ability.guid };
    const other = { ...lethal, timestamp: event.timestamp - earlierBy, overkill, amount: 40000, buffs: '97463.' };
    const aura = { ...lethal, type: 'applybuff', abilityGameID: 102342, sourceID: 9, timestamp: event.timestamp - 500 };
    const tied = [other, { ...other, amount: 41000 }];
    for (const report of [
      replay(0, [], false, [lethal]).detail([other], [aura]),
      replay(0, [], false, [other]).detail([lethal], [aura]),
      replay(0, [], false, [lethal]).detail(tied, [aura]),
      replay(0, [], false, tied).detail([lethal], [aura]),
    ]) {
      expect(report.killingBlow).toMatchObject({ offsetMs: 168250, amount: 37387, overkill: 34849 });
      expect(report.defenses).toMatchObject([{ abilityId: 102342, state: 'active', fromActorId: 9 }]);
      expect(report.recentDamage.filter((h) => h.overkill === 34849)).toHaveLength(1);
    }
  });

  it('keeps the lethal row and the four most recent absorbs even when only the recap has the hit', () => {
    const { ability, ...event } = fatalHits[0]!.entry.events[0]!;
    const lethal = { ...event, abilityGameID: ability.guid };
    const absorbs = Array.from({ length: 5 }, (_, i) => ({
      ...lethal, timestamp: event.timestamp + i + 1, amount: 0, absorbed: i + 1, overkill: undefined,
    }));
    const { detail } = replay(0);
    for (const report of [
      detail(absorbs), detail([lethal, ...absorbs]), replay(0, [], false, [lethal, ...absorbs]).detail(),
    ]) {
      expect(report.recentDamage).toMatchObject([
        { offsetMs: 168250, amount: 37387, overkill: 34849 },
        { offsetMs: 168252, absorbed: 2 },
        { offsetMs: 168253, absorbed: 3 },
        { offsetMs: 168254, absorbed: 4 },
        { offsetMs: 168255, absorbed: 5 },
      ]);
    }
  });

  it('leaves exact overkill ties unresolved in either order and across both streams', () => {
    const { ability, ...event } = fatalHits[0]!.entry.events[0]!;
    const first = { ...event, abilityGameID: ability.guid, buffs: '97463.' };
    const second = { ...first, amount: 7, absorbed: 42, buffs: '22812.' };
    for (const pair of [[first, second], [second, first]]) {
      const tied = replay(0, [], false, pair);
      const single = replay(0, [], false, [pair[0]!]);
      for (const report of [tied.death, tied.detail([first]), single.detail(pair), single.detail([pair[1]!])]) {
        expect(report.killingBlow).toMatchObject({ abilityId: 1288635, sourceId: 320 });
        for (const key of ['offsetMs', 'amount', 'overkill', 'absorbed', 'unmitigated'] as const) {
          expect(report.killingBlow?.[key]).toBeUndefined();
        }
        expect(report.defenses).toEqual([]);
      }
      expect(tied.death.recentDamage.map((h) => h.amount)).toEqual([7, 37387]);
      expect(fatalImpact(tied.death.recentDamage)).toBeUndefined();
      const larger = { ...first, overkill: 34850 };
      const later = { ...first, timestamp: event.timestamp + 1, overkill: 1 };
      expect(replay(0, [], false, [...pair, larger]).death.killingBlow?.overkill).toBe(34850);
      expect(replay(0, [], false, [later, ...pair]).death.killingBlow?.overkill).toBe(1);
    }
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
  it('shares eligibility within a list while keeping casts and report icons separate', ({ onTestFinished }) => {
    const builds = vi.spyOn(kit, 'eligibleKit');
    onTestFinished(() => builds.mockRestore());
    const { fight, entry, actors, casts } = defenseWindows[0]!;
    const other = actors.find((a) => a.id === 9)!;
    const peer = { id: other.id, name: other.name, icon: entry.icon, fight: fight.id, timestamp: entry.timestamp };
    const uses = normalizeCasts(casts, { pullId: fight.id, pullStart: fight.startTime, resolve });
    for (const icon of ['first-report', 'second-report']) {
      const { deaths } = buildDeathList({
        encounter: { encounterID: fight.encounterID, name: fight.name, pulls: [fight] },
        actors, entriesByFight: new Map([[fight.id, [entry, peer]]]),
        castsByFight: new Map([[fight.id, uses]]), kit: [{ ...resolve(22812)!, icon }, resolve(102342)!],
      });
      expect(builds).toHaveBeenCalledTimes(1);
      builds.mockClear();
      expect(deaths[0]!.defenses).toMatchObject([
        { abilityId: 22812, state: 'cast', icon }, { abilityId: 102342, fromActorId: other.id },
      ]);
      expect(deaths[1]!.defenses).toEqual([]);
    }
  });

  it('separates class, pull spec and hero tree even when a different selection was checked first', () => {
    const { fight, casts } = defenseWindows[2]!;
    const { death } = replay(fatalHits.length + 2);
    const victimCasts = normalizeCasts(casts, { pullId: fight.id, pullStart: fight.startTime, resolve });
    const audit = createSurvivalAudit([{ ...resolve(47585)!, heroSpec: 'Required' }]);
    const check = (who: typeof death, heroSpec?: string) => audit({
      death: who, heroSpec, victimCasts, externalsOnVictim: [], actorName: () => undefined,
    }).defenses;
    expect(check(death, 'Other')).toEqual([]);
    expect(check(death, 'Required')).toMatchObject([{ abilityId: 47585, state: 'cast' }]);
    expect(check(death)).toEqual([]);
    expect(check({ ...death, spec: 'Discipline' }, 'Required')).toEqual([]);
    expect(check({ ...death, class: undefined }, 'Required')).toEqual([]);
  });

  it('uses the resolved hit’s own snapshot when only the death marker identifies the source instance', () => {
    const { hits } = defenseWindows[0]!;
    const { sourceInstance, ...partial } = hits.at(-1)!;
    const { detail } = replay(fatalHits.length);
    const other = { ...partial, sourceInstance: sourceInstance! + 1, buffs: '97463.' };
    for (const events of [[partial], [other, partial], [partial, other]]) {
      const report = detail(events);
      expect(report.killingBlow).toMatchObject({ amount: 355581, sourceInstance: 1 });
      expect(report.defenses.map((d) => d.abilityId)).toEqual([22812, 102342]);
    }
    expect(detail([other]).defenses).toEqual([]);
  });

  it('preserves each confirmed Ironbark caster through refreshes and simultaneous cleanup in either order', () => {
    const { hits, buffs } = defenseWindows[0]!;
    const { detail } = replay(fatalHits.length);
    const ironbark = buffs.filter((e) => e.abilityGameID === 102342);
    const applications = [ironbark[0]!, { ...ironbark[0]!, sourceID: 13 }, { ...ironbark[0]!, type: 'refreshbuff' }];
    const removals = [ironbark[1]!, { ...ironbark[1]!, sourceID: 13 }];
    const providers = (events: WclEvent[]) => detail(hits, events).defenses
      .filter((d) => d.abilityId === 102342).map((d) => [d.state, d.kind, d.fromActorId]);
    for (const events of [applications, [...applications, ...removals], [...applications, removals[0]!]]) {
      const expected = [['active', 'external', 9], ['active', 'personal', 13]];
      expect(providers(events)).toEqual(expected);
      expect(providers([...events].reverse())).toEqual(expected);
    }
    const early = { ...removals[0]!, timestamp: removals[0]!.timestamp - 2 };
    expect(providers([...applications, early])).toEqual([['active', 'personal', 13]]);
  });

  it('keeps a recent Ironbark cast when only the other caster’s aura remains active', () => {
    const { fight, casts, hits, buffs } = defenseWindows[0]!;
    const first = normalizeCasts(casts, { pullId: fight.id, pullStart: fight.startTime, resolve })
      .find((c) => c.abilityId === 102342)!;
    const second = { ...first, actorId: 10, offsetMs: first.offsetMs + 1000 };
    const [apply, remove] = buffs.filter((e) => e.abilityGameID === first.abilityId);
    const impact = hits.at(-1)!.timestamp - fight.startTime;
    const { detail } = replay(fatalHits.length, [
      first, second, { ...first, actorId: -1 }, { ...first, pullId: fight.id + 1 },
      { ...first, offsetMs: impact - 10001 }, { ...first, offsetMs: impact + 1 },
    ]);
    const report = detail(hits, [
      apply!, { ...apply!, sourceID: second.actorId, timestamp: apply!.timestamp + 1000 },
      { ...remove!, timestamp: remove!.timestamp - 2 },
    ]);
    expect(report.defenses.filter((d) => d.abilityId === first.abilityId)).toMatchObject([
      { state: 'active', kind: 'external', fromActorId: 10 },
      { state: 'cast', kind: 'external', fromActorId: 9, fromActorName: 'Player9', sinceLastUseMs: 7309 },
    ]);
  });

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

  it('keeps the victim’s own recent Scales press only when the active aura is from someone else', () => {
    const a = defenseAuras[4]!;
    const pullId = a.events[0]!.fight;
    const offsetMs = a.impact - a.fightStart;
    const original = replay(0).death;
    const death = {
      ...original, pullId, actorId: a.actorId, class: 'Evoker', spec: 'Preservation', offsetMs,
      killingBlow: { ...original.killingBlow!, offsetMs },
    };
    const press = { ...a.casts[0]!, sourceID: a.actorId, targetID: a.actorId };
    const check = (events: WclEvent[], castTime = press.timestamp) => survivalAudit({
      death, kit: [resolve(a.cast)!], externalsOnVictim: [], actorName: () => undefined,
      victimCasts: normalizeCasts([{ ...press, timestamp: castTime }], { pullId, pullStart: a.fightStart, resolve }),
      auras: { fightStart: a.fightStart, events, snapshot: a.snapshot },
      observedOn: () => 1,
    }).defenses;
    expect(check(a.events)).toMatchObject([
      { kind: 'external', state: 'active', fromActorId: 10 },
      { kind: 'personal', state: 'cast', sinceLastUseMs: 2056 },
    ]);
    expect(check(a.events.map((e) => ({ ...e, sourceID: a.actorId })))).toMatchObject([
      { kind: 'personal', state: 'active', fromActorId: a.actorId },
    ]);
    expect(check([])).toMatchObject([{ kind: 'unknown', state: 'active' }]);
    for (const time of [a.impact + 1, a.impact - 10_001]) {
      expect(check(a.events, time)).toMatchObject([{ kind: 'external', state: 'active' }]);
    }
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
      expect(detail(hits, events).defenses.filter((d) => d.abilityId === 102342)).toMatchObject([{
        kind: 'unknown', state: 'active', fromActorId: undefined, fromActorName: undefined,
      }]);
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
