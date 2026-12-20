import { describe, expect, it } from 'vitest';
import { buildDeathDetail, buildDeathList, deathRecord, normalizeCasts, normalizeDamageTaken, SEED_ABILITIES } from '@raid/core';
import type { WclEvent } from '@raid/core';
import captures from './fixtures/raid/delayed-deaths.json';
import { PRE_DEATH_WINDOW_MS } from '../../../packages/core/src/survival.js';

// Ula'tek and Midnight Falls. Each death marker names an earlier, non-overkill hit.
// Retain simultaneous absorbs and five later hits to guard against selecting the final event.
// `recap` stands in for the Deaths table's embedded events; `stream` for the full DamageTaken window.
function replay(i: number, extra: WclEvent[] = [], { recap, stream }: { recap?: WclEvent[]; stream?: WclEvent[] } = {}) {
  const { marker, fight, casts, hits } = captures[i]!;
  const entry = recap ? { ...captures[i]!.entry, events: recap } : captures[i]!.entry;
  const rec = deathRecord(marker, fight.startTime)!;
  const resolve = (id: number) => SEED_ABILITIES.find((d) => d.id === id);
  const ctx = { pullId: fight.id, pullStart: fight.startTime, resolve };
  const uses = normalizeCasts(casts, ctx);
  const death = buildDeathList({
    encounter: { encounterID: fight.encounterID, name: fight.name, pulls: [fight] },
    actors: [{ id: entry.id, type: 'Player', subType: entry.type, name: entry.name }],
    castsByFight: new Map([[fight.id, uses]]), markersByFight: new Map([[fight.id, [rec]]]),
    entriesByFight: new Map([[fight.id, [entry]]]), kit: SEED_ABILITIES,
    resolveAbility: (id) => id === marker.deathSaveAbilityGameID ? { name: 'Shroud of Purgatory' } : undefined,
  }).deaths[0]!;
  const events = [...(stream ?? hits), ...extra];
  const detail = buildDeathDetail({
    death, fightStart: fight.startTime, deathTs: marker.timestamp, encounterName: fight.name,
    damageEvents: events, buffEvents: [], victimCasts: uses, externalsOnVictim: [],
    resolveAbility: resolve, actorName: () => undefined, kit: SEED_ABILITIES,
  });
  const marks = normalizeDamageTaken(events, { ...ctx, isPlayer: (id) => id === entry.id, deaths: [rec] });
  return { impact: marker.deathSaveTime - fight.startTime, death, detail, marks };
}

describe('delayed deaths', () => {
  it.each([
    [0, 126610, 259915, 48707, 58448],
    [1, 132152, 137002, 55233, 88171],
    [2, 14860, 282290, 55233, 87876],
  ])('times defenses and links the hit on capture %i', (i, amount, absorbed, abilityId, sinceLastUseMs) => {
    const { death, detail, impact, marks } = replay(i);
    for (const report of [death, detail]) {
      expect(report.killingBlow).toMatchObject({ offsetMs: impact, deathSave: 'Shroud of Purgatory' });
      expect(report.defenses.find((d) => d.abilityId === abilityId)).toMatchObject({ state: 'cast', sinceLastUseMs });
      expect(report.recentDamage.every((h) => h.offsetMs <= impact)).toBe(true);
    }
    expect(detail.killingBlow).toMatchObject({ amount, absorbed, overkill: undefined });
    expect(detail.recentDamage).toContainEqual(expect.objectContaining({ offsetMs: impact, amount }));
    expect(marks.filter((m) => m.deathOffsetMs != null)).toMatchObject([{
      offsetMs: impact, amount, absorbed, hitCount: 1, deathOffsetMs: death.offsetMs,
    }]);
    if (i === 2) expect(detail.defenses.find((d) => d.abilityId === 48707)?.sinceLastUseMs).toBe(88361);
  });

  it('keeps ambiguous trigger amounts unknown rather than taking a later hit', () => {
    const { hits, marker } = captures[0]!;
    const simultaneous = hits.find((e) => e.timestamp === marker.deathSaveTime)!;
    const { detail, marks } = replay(0, [{ ...simultaneous, amount: 1 }]);
    expect(detail.killingBlow?.amount).toBeUndefined();
    expect(marks.some((m) => m.deathOffsetMs != null)).toBe(false);
  });

  it('ignores an impossible trigger outside the victim’s life', () => {
    const { fight, marker } = captures[0]!;
    for (const ts of [fight.startTime - 1, marker.timestamp + 1]) {
      expect(deathRecord({ ...marker, deathSaveTime: ts }, fight.startTime)?.deathSaveOffsetMs).toBeUndefined();
    }
  });

  it('lets the full stream overrule a recap that shows one of two hits at the trigger', () => {
    const { hits, marker } = captures[0]!;
    const trigger = hits.find((e) => e.timestamp === marker.deathSaveTime && e.amount > 0)!;
    const recap = [{ ...trigger, ability: { guid: trigger.abilityGameID, name: 'Mortal Swipe' } }];
    const { death, detail, impact } = replay(0, [{ ...trigger, amount: 1 }], { recap });
    expect(death.killingBlow).toMatchObject({ offsetMs: impact, amount: 126610 });
    expect(detail.killingBlow).toMatchObject({ offsetMs: impact, deathSave: 'Shroud of Purgatory', sourceId: 111 });
    for (const field of ['amount', 'absorbed', 'unmitigated', 'overkill'] as const) {
      expect(detail.killingBlow?.[field]).toBeUndefined();
    }
    expect(detail.recentDamage.filter((h) => h.offsetMs === impact).map((h) => h.amount)).toEqual([126610, 1]);
    const offsets = detail.recentDamage.map((h) => h.offsetMs);
    expect(offsets).toEqual([...offsets].sort((a, b) => a - b));
  });

  it('keeps the trigger time but withholds disputed damage and the hit’s buff snapshot', () => {
    const { hits, marker } = captures[0]!;
    const trigger = hits.find((e) => e.timestamp === marker.deathSaveTime && e.amount > 0)!;
    const other = { ...trigger, amount: 1 };
    for (const [recap, stream] of [
      [[trigger, other], [trigger]],
      [[other, trigger], [other]],
      [[other], [trigger]],
      [[trigger], [other]],
      [[{ ...trigger, absorbed: 1 }], [trigger]],
      [[{ ...trigger, sourceInstance: 1 }], [{ ...trigger, sourceInstance: 2 }]],
    ]) {
      const { detail, impact } = replay(0, [], { recap, stream });
      expect(detail.killingBlow).toMatchObject({ offsetMs: impact, deathSave: 'Shroud of Purgatory', sourceId: 111 });
      for (const field of ['amount', 'absorbed', 'unmitigated', 'overkill', 'sourceInstance'] as const) {
        expect(detail.killingBlow?.[field]).toBeUndefined();
      }
      expect(detail.defenses.some((d) => d.abilityId === 97462)).toBe(false);
    }
    const { detail } = replay(0, [], { recap: [trigger], stream: [trigger] });
    expect(detail.killingBlow).toMatchObject({ amount: 126610, absorbed: 259915 });
    expect(detail.defenses).toContainEqual(expect.objectContaining({ abilityId: 97462, state: 'active' }));
  });

  it('adds the recap’s hit once, in order, when the full stream lacks it', () => {
    const { hits, marker } = captures[0]!;
    const trigger = hits.find((e) => e.timestamp === marker.deathSaveTime && e.amount > 0)!;
    const recap = [{ ...trigger, ability: { guid: trigger.abilityGameID, name: 'Mortal Swipe' } }];
    const earlier = { ...trigger, timestamp: trigger.timestamp - 500, abilityGameID: 1297338, absorbed: 0, amount: 900 };
    const { detail, impact } = replay(0, [], { recap, stream: [earlier] });
    expect(detail.killingBlow).toMatchObject({ offsetMs: impact, amount: 126610, absorbed: 259915 });
    expect(detail.recentDamage.map((h) => [h.offsetMs, h.amount])).toEqual([[impact - 500, 900], [impact, 126610]]);
  });

  it('ignores a trigger the detail window cannot reach', () => {
    const { fight, marker } = captures[0]!;
    const at = (ms: number) => deathRecord({ ...marker, deathSaveTime: marker.timestamp - ms }, fight.startTime);
    expect(at(PRE_DEATH_WINDOW_MS)).toMatchObject({
      deathSaveOffsetMs: marker.timestamp - PRE_DEATH_WINDOW_MS - fight.startTime, deathSaveAbilityId: 116888,
    });
    expect(at(PRE_DEATH_WINDOW_MS + 1)).toMatchObject({ deathSaveOffsetMs: undefined, deathSaveAbilityId: undefined });
  });

  it('ignores a trigger from the victim’s previous life', () => {
    const { marker, entry, fight, hits } = captures[0]!;
    const rec = deathRecord(marker, fight.startTime)!;
    const earlierMs = rec.deathSaveOffsetMs! + 1000;
    const [first, second] = buildDeathList({
      encounter: { encounterID: fight.encounterID, name: fight.name, pulls: [fight] },
      actors: [{ id: entry.id, type: 'Player', subType: entry.type, name: entry.name }],
      castsByFight: new Map(), kit: SEED_ABILITIES,
      markersByFight: new Map([[fight.id, [{ actorId: entry.id, offsetMs: earlierMs }, rec]]]),
      entriesByFight: new Map([[fight.id, [{ ...entry, timestamp: fight.startTime + earlierMs }, entry]]]),
    }).deaths;
    expect(first!.killingBlow?.deathSave).toBeUndefined();
    expect(second).toMatchObject({ previousDeathMs: earlierMs, offsetMs: rec.offsetMs });
    const detail = buildDeathDetail({
      death: second!, fightStart: fight.startTime, deathTs: marker.timestamp, encounterName: fight.name,
      damageEvents: hits, buffEvents: [], victimCasts: [], externalsOnVictim: [],
      resolveAbility: () => undefined, actorName: () => undefined, kit: SEED_ABILITIES,
    });
    for (const report of [second!, detail]) {
      const { abilityId, offsetMs, deathSave, amount } = report.killingBlow!;
      expect({ abilityId, offsetMs, deathSave, amount }).toEqual({ abilityId: 1292403 });
      expect(report.recentDamage.every((h) => h.offsetMs > earlierMs)).toBe(true);
    }
  });

  it('keeps the nested Environment source from a Deaths-table event', () => {
    const hit = {
      timestamp: 2856550, type: 'damage', source: { name: 'Environment', id: -1 },
      targetID: 9, ability: { name: 'Deadly Venom', guid: 1297338 }, fight: 8, amount: 86648,
    };
    const fight = { id: 8, startTime: 2785692, endTime: 2865000 };
    const result = buildDeathList({
      encounter: { encounterID: 3492, name: "Ula'tek", pulls: [fight] },
      actors: [{ id: 9, type: 'Player', name: 'Player9' }], castsByFight: new Map(), kit: [],
      entriesByFight: new Map([[8, [{ id: 9, name: 'Player9', timestamp: 2856614, fight: 8, events: [hit] }]]]),
    });
    expect(result.deaths[0]?.recentDamage).toMatchObject([{ sourceId: -1, sourceName: 'Environment' }]);
  });
});
