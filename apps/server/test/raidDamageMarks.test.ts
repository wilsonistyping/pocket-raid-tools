import { describe, expect, it } from 'vitest';
import { normalizeDamageTaken, TRAIN_MIN_GAP_MS } from '@raid/core';
import type { DamageTakenMark, DeathRecord, WclEvent } from '@raid/core';
import damageMarks from './fixtures/raid/damage-marks.json';
import fatalHits from './fixtures/raid/fatal-hits.json';

// Raw WCL DamageTaken events and death markers for a few victims per pull, with buffs, positions and
// stats dropped. Midnight Falls pull 5 was fetched with includeResources; the others were not.
// Midnight Falls 5 and 4, Ula'tek 8, Coiled Altar 39 (one DoT only).
type Capture = {
  name: string;
  fight: { id: number; startTime: number };
  players: number[];
  deaths: { timestamp: number; targetID: number; killerID?: number; killingAbilityGameID?: number }[];
  events: WclEvent[];
};
const captures = damageMarks as Capture[];
const HEAVENS_GLAIVES = 1254076;
const SHATTERED_SKY = 1249797;
const TERMINATE = 1286276;

function replay(name: string, edit: (d: DeathRecord) => DeathRecord = (d) => d) {
  const c = captures.find((x) => x.name === name)!;
  const deaths: DeathRecord[] = c.deaths.map((m) => edit({
    actorId: m.targetID,
    offsetMs: m.timestamp - c.fight.startTime,
    killerId: m.killerID,
    abilityId: m.killingAbilityGameID,
  }));
  const marks = normalizeDamageTaken(c.events, {
    pullId: c.fight.id,
    pullStart: c.fight.startTime,
    resolve: () => undefined,
    isPlayer: (id) => c.players.includes(id),
    deaths,
  });
  const of = (actorId: number, abilityId: number) =>
    marks.filter((m) => m.actorId === actorId && m.abilityId === abilityId);
  return { c, deaths, marks, of };
}

/** The hit WCL's own Deaths table recap names, from the death-attribution fixture. */
function recapHit(index: number) {
  const { entry, fight } = fatalHits[index]!;
  const hit = entry.events.find((e) => e.ability.guid === entry.killingBlow.guid && (e.overkill ?? 0) > 0)!;
  return { offsetMs: hit.timestamp - fight.startTime, amount: hit.amount, absorbed: hit.absorbed, overkill: hit.overkill };
}

const isMiss = (e: WclEvent) => !e.amount && !e.absorbed && !e.overkill;
const total = (xs: { [k: string]: unknown }[], k: string) => xs.reduce((s, x) => s + ((x[k] as number) ?? 0), 0);

describe('damage marks from raw WCL hits', () => {
  it('keeps each Heaven’s Glaives impact separate and links only the lethal one', () => {
    const glaives = replay('Midnight Falls pull 5').of(15, HEAVENS_GLAIVES);
    expect(glaives.map((m) => [m.offsetMs, m.hitCount])).toEqual([[56299, 1], [56343, 1], [56513, 1], [56626, 1]]);
    expect(glaives[3]!.offsetMs - glaives[2]!.offsetMs).toBe(113);
    expect(glaives.map((m) => m.deathOffsetMs)).toEqual([undefined, undefined, undefined, 56643]);
    expect(glaives[3]).toMatchObject({ sourceId: 63, ...recapHit(3) });
  });

  it('links a death to the marker’s ability and killer, never to overkill alone', () => {
    const fall = replay('Midnight Falls pull 4');
    // A cheat death logged 3.4M overkill on Terminate; the player died to Shattered Sky 15.8 s later.
    expect(fall.of(4, TERMINATE)).toMatchObject([{ overkill: 3465430, deathOffsetMs: undefined }]);
    expect(fall.of(4, SHATTERED_SKY).at(-1)).toMatchObject({ offsetMs: 24995, overkill: 11067, deathOffsetMs: 25005 });

    const ulatek = replay("Ula'tek pull 8");
    // Self-damage with overkill inside the same death window.
    const self = ulatek.of(6, 1309786);
    expect(self.some((m) => (m.overkill ?? 0) > 0)).toBe(true);
    expect(self.every((m) => m.deathOffsetMs == null)).toBe(true);
    expect(ulatek.of(6, 1292403).filter((m) => m.deathOffsetMs != null))
      .toEqual([expect.objectContaining({ sourceId: 111, deathOffsetMs: 67523, hitCount: 1, ...recapHit(4) })]);
  });

  it('requires the marker’s killer, spell and a hit inside the death window', () => {
    // The real Heaven's Glaives death with one marker field changed at a time.
    const first = (d: DeathRecord) => d.actorId === 15 && d.offsetMs === 56643;
    const linked = (edit: (d: DeathRecord) => DeathRecord) =>
      replay('Midnight Falls pull 5', (d) => (first(d) ? edit(d) : d)).of(15, HEAVENS_GLAIVES)
        .filter((m) => m.deathOffsetMs != null).map((m) => m.offsetMs);
    expect(linked((d) => d)).toEqual([56626]);
    expect(linked((d) => ({ ...d, killerId: 90 }))).toEqual([]);
    expect(linked((d) => ({ ...d, abilityId: SHATTERED_SKY }))).toEqual([]);
    expect(linked((d) => ({ ...d, offsetMs: 56626 + 10_001 }))).toEqual([]);
  });

  it('leaves deaths with no lethal damage event unlinked', () => {
    // Absorbed by a cheat-death shield, then an instakill: the marker's spell never logged overkill.
    expect(replay('Midnight Falls pull 4').marks.filter((m) => m.actorId === 25 && m.deathOffsetMs != null)).toEqual([]);
    expect(replay("Ula'tek pull 8").marks.filter((m) => m.actorId === 22 && m.deathOffsetMs != null)).toEqual([]);
  });

  it('links each life separately after a battle res', () => {
    const { marks } = replay('Midnight Falls pull 5');
    expect(marks.filter((m) => m.actorId === 15 && m.deathOffsetMs != null).map((m) => [m.abilityId, m.sourceId, m.offsetMs, m.deathOffsetMs]))
      .toEqual([[HEAVENS_GLAIVES, 63, 56626, 56643], [1251789, 90, 89520, 89589]]);
  });

  it('still links the current overkill when the save trigger belongs to the previous life', () => {
    const { of } = replay('Midnight Falls pull 5', (d) => {
      if (d.actorId !== 15) return d;
      // Put the earlier marker inside the 10s recap so only the life boundary rules out the save.
      return d.offsetMs === 56643 ? { ...d, offsetMs: 85589 } : { ...d, deathSaveOffsetMs: 85589 };
    });
    expect(of(15, 1251789).filter((m) => m.deathOffsetMs != null))
      .toMatchObject([{ offsetMs: 89520, deathOffsetMs: 89589 }]);
  });

  it('holds a sustained Shattered Sky train in one mark per window', () => {
    const { c, of } = replay('Midnight Falls pull 5');
    const raw = c.events.filter((e) => e.targetID === 15 && e.abilityGameID === SHATTERED_SKY && !isMiss(e));
    const train = of(15, SHATTERED_SKY);
    expect(train.map((m) => [m.offsetMs, m.hitCount])).toEqual([[34, 26], [30008, 26], [60008, 26]]);
    expect(total(train, 'hitCount')).toBe(raw.length);
    const gaps = raw.slice(1).map((e, i) => e.timestamp - raw[i]!.timestamp).filter((g) => g < 1500);
    expect(Math.min(...gaps)).toBeGreaterThanOrEqual(TRAIN_MIN_GAP_MS);
  });

  it('never merges hits from different sources or source instances', () => {
    const coiled = replay('Coiled Altar pull 39');
    // Two players' DoTs tick on one victim ~330 ms apart.
    expect(coiled.of(136, 1287663).map((m) => [m.sourceId, m.hitCount]).sort())
      .toEqual([[1, 5], [122, 8], [41, 5]]);

    // Four instances of one add, each hitting once at a train-like 0.6-1.4 s spacing.
    const raw = coiled.c.events.filter((e) => e.targetID === 129 && e.abilityGameID === 1247379);
    expect(new Set(raw.map((e) => e.sourceInstance)).size).toBe(4);
    expect(coiled.of(129, 1247379).map((m) => m.hitCount)).toEqual([1, 1, 1, 1]);
  });

  it('chains WCL ticks even when they come faster than a train', () => {
    const { c, of } = replay('Midnight Falls pull 5');
    // Fel Armor: a self-inflicted tick every ~470 ms.
    const ticks = c.events.filter((e) => e.targetID === 15 && e.abilityGameID === 387846 && !isMiss(e));
    expect(ticks.every((e) => e.tick)).toBe(true);
    expect(ticks[1]!.timestamp - ticks[0]!.timestamp).toBeLessThan(TRAIN_MIN_GAP_MS);
    const marks = of(15, 387846);
    expect(total(marks, 'hitCount')).toBe(ticks.length);
    expect(marks.length).toBeLessThan(ticks.length / 10);
  });

  it('drops misses, conserves totals and never spans a death', () => {
    // Immunes and parries are in the captures and must not become marks.
    expect(replay('Midnight Falls pull 5').c.events.filter(isMiss).length).toBeGreaterThan(0);
    for (const { name } of captures) {
      const { c, deaths, marks } = replay(name);
      const hits = c.events.filter((e) => e.type === 'damage' && c.players.includes(e.targetID!) && !isMiss(e));
      expect(total(marks, 'hitCount'), name).toBe(hits.length);
      for (const k of ['amount', 'unmitigatedAmount', 'absorbed', 'overkill']) {
        expect(total(marks, k), `${name} ${k}`).toBe(total(hits, k));
      }
      for (const d of deaths) {
        const spanning = marks.filter((m: DamageTakenMark) => m.actorId === d.actorId &&
          m.offsetMs < d.offsetMs && m.offsetMs + (m.durationMs ?? 0) > d.offsetMs);
        expect(spanning, `${name} death ${d.actorId}@${d.offsetMs}`).toEqual([]);
        expect(marks.filter((m) => m.actorId === d.actorId && m.deathOffsetMs === d.offsetMs).length).toBeLessThanOrEqual(1);
      }
      expect(marks.map((m) => m.offsetMs)).toEqual([...marks.map((m) => m.offsetMs)].sort((a, b) => a - b));
    }
  });

  it('measures max-HP fraction only from the victim’s own resources', () => {
    const fall5 = replay('Midnight Falls pull 5');
    expect(fall5.of(15, HEAVENS_GLAIVES).map((m) => m.hpPctMax)).toEqual([0.2474, 0.2566, 0.2566, 0.1984]);
    expect(fall5.marks.filter((m) => m.amount === 0).every((m) => m.hpPctMax == null)).toBe(true);
    expect(replay('Midnight Falls pull 4').marks.every((m) => m.hpPctMax == null)).toBe(true);
  });
});
