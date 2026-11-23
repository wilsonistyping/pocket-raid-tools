import { describe, it, expect } from 'vitest';
import {
  bumpClusters,
  buildTracks,
  carryMarks,
  classifyEggLosses,
  closestApproach,
  eggStates,
  groupBursts,
  headingFromFacing,
  linkEggPickups,
  markFromRow,
  resourceUnit,
  reviewBounds,
  reviewToolsFor,
  shieldMax,
  toYards,
  unitKey,
  ULATEK_REVIEW,
  waveLayout,
} from '@raid/core';
import type { Actor, ReviewTrack, WclEvent } from '@raid/core';
import { singleVictim } from './ulatekFixtures.js';

/**
 * The pure position normalizer and classifiers in @raid/core `positions.ts`. Hand-built rows test
 * the rules the real captures cannot exercise (gaps, deaths, map changes); the single-victim bump is
 * a real capture.
 */

const actors = new Map<number, Actor>([
  [1, { id: 1, name: 'Aeliniel', type: 'Player', subType: 'Priest' }],
  [2, { id: 2, name: 'Bramblewick', type: 'Player', subType: 'DeathKnight' }],
  // One NPC (gameID 265644) logged under two actor ids, as WCL does for Blightscale Spawn.
  [55, { id: 55, name: 'Blightscale Spawn', type: 'NPC', gameID: 265644 }],
  [56, { id: 56, name: 'Blightscale Spawn', type: 'NPC', gameID: 265644 }],
]);

/** A positioned row for `id`, in raw units. */
const at = (t: number, id: number, x: number, y: number, extra: Partial<WclEvent> = {}): WclEvent => ({
  timestamp: t,
  type: 'heal',
  sourceID: id,
  targetID: id,
  resourceActor: 1,
  x,
  y,
  mapID: 2610,
  ...extra,
});

describe('resource unit and units', () => {
  it('positions the source on resourceActor 1, the target on 2, and nothing without it', () => {
    expect(resourceUnit({ timestamp: 0, type: 'damage', sourceID: 24, targetID: 7, resourceActor: 1 })).toEqual({ actorId: 24 });
    expect(resourceUnit({ timestamp: 0, type: 'damage', sourceID: 24, targetID: 7, targetInstance: 3, resourceActor: 2 })).toEqual({
      actorId: 7,
      instance: 3,
    });
    expect(resourceUnit({ timestamp: 0, type: 'applydebuff', sourceID: 24, targetID: 7 })).toBeUndefined();
  });

  it('converts 1/100 yard units and decodes facing as heading = -facing/100', () => {
    expect(toYards(155329)).toBeCloseTo(1553.29);
    expect(headingFromFacing(-315)).toBeCloseTo(3.15);
  });

  it('keys an NPC by gameID and instance, never by actor id', () => {
    expect(unitKey(55, 2, actors)).toBe(unitKey(56, 2, actors));
    expect(unitKey(55, 1, actors)).not.toBe(unitKey(55, 2, actors));
    expect(unitKey(1, undefined, actors)).toBe('a:1');
  });
});

describe('buildTracks', () => {
  const opts = { fightStart: 1000, actors, include: () => true };

  it('breaks at a gap over 2 s, never interpolating across it', () => {
    const [track] = buildTracks([at(1000, 1, 100, 200), at(3000, 1, 200, 200), at(5001, 1, 300, 200)], opts);
    expect(track!.segments.map((s) => s.map((p) => p.t))).toEqual([[0, 2000], [4001]]);
    expect(track!.segments.flat()).toHaveLength(3); // no synthetic samples
  });

  it('breaks at the unit death and at a mapID change', () => {
    const rows = [
      at(1000, 1, 0, 0),
      at(1500, 1, 100, 0),
      { timestamp: 1600, type: 'death', sourceID: -1, targetID: 1 },
      at(1700, 1, 100, 0),
      at(1800, 1, 100, 0, { mapID: 2611 }),
    ];
    const [track] = buildTracks(rows, opts);
    expect(track!.segments.map((s) => s.map((p) => p.t))).toEqual([[0, 500], [700], [800]]);
  });

  it('merges one NPC across its actor ids and labels players with their class', () => {
    const rows = [
      at(1000, 55, 0, 0, { sourceInstance: 1 }),
      at(1100, 56, 0, 0, { sourceInstance: 1 }),
      at(1000, 1, 500, 500, { hitPoints: 50, maxHitPoints: 100 }),
    ];
    const tracks = buildTracks(rows, opts);
    const npc = tracks.find((t) => t.kind === 'npc')!;
    expect(npc).toMatchObject({ gameID: 265644, instance: 1 });
    expect(npc.segments[0]).toHaveLength(2);
    const player = tracks.find((t) => t.kind === 'player')!;
    expect(player).toMatchObject({ actorId: 1, class: 'Priest' });
    expect(player.segments[0]![0]).toEqual({ t: 0, x: 5, y: 5, hp: 50, maxHp: 100 });
  });

  it('honours the include filter', () => {
    const tracks = buildTracks([at(1000, 55, 0, 0), at(1000, 1, 0, 0)], {
      ...opts,
      include: (a) => a?.type === 'Player',
    });
    expect(tracks.map((t) => t.actorId)).toEqual([1]);
  });
});

describe('marks, bursts and layouts', () => {
  it('places a damage mark at the target only when the row positions the target', () => {
    const onTarget = markFromRow('waveHit', { timestamp: 10, type: 'damage', sourceID: 24, targetID: 7, abilityGameID: 1292403, resourceActor: 2, x: 100, y: 200 }, 0);
    expect(onTarget).toMatchObject({ actorId: 7, x: 1, y: 2 });
    const onSource = markFromRow('waveHit', { timestamp: 10, type: 'damage', sourceID: 24, targetID: 7, abilityGameID: 1292403, resourceActor: 1, x: 100, y: 200 }, 0);
    expect(onSource.x).toBeUndefined();
  });

  it('groups casts within 1.5 s of the previous one into one burst', () => {
    const b = groupBursts([{ timestamp: 0 }, { timestamp: 400 }, { timestamp: 1900 }, { timestamp: 3401 }], 1500);
    expect(b.map((x) => x.length)).toEqual([3, 1]);
  });

  it("names the layout by the side burst 4 spawns on, against the pull's bursts 2 and 3", () => {
    const m = (x: number) => ({ kind: 'emitterCast' as const, t: 0, abilityId: 1298570, x, y: 1553 });
    // Bursts 2 and 3 of knHDMChY7Rd3JbcQ (yards): symmetric about the ring centre.
    const reference = [m(-39.72), m(38.5), m(-55.85), m(54.83)];
    expect(waveLayout(reference, [m(-39.72), m(-39.54)])).toBe('A'); // pulls 1, 3, 5, 6
    expect(waveLayout(reference, [m(54.83), m(39.6)])).toBe('B'); // pulls 2, 4, 7, 8
    expect(waveLayout([], [m(1)])).toBe('');
    expect(waveLayout(reference, [{ kind: 'emitterCast', t: 0, abilityId: 1298570 }])).toBe('');
  });

  it('bounds cover tracks and positioned marks', () => {
    const tracks = buildTracks([at(1000, 1, -100, 300)], { fightStart: 1000, actors, include: () => true });
    expect(reviewBounds(tracks, [{ kind: 'soak', t: 0, abilityId: 1, x: 5, y: -2 }])).toEqual({ minX: -1, maxX: 5, minY: -2, maxY: 3 });
  });
});

describe('registry', () => {
  it('is Mythic 3492 only, accepting the PTR id', () => {
    expect(reviewToolsFor(3492, 5)).toBe(ULATEK_REVIEW);
    expect(reviewToolsFor(53492, 5)).toBe(ULATEK_REVIEW);
    expect(reviewToolsFor(3492, 4)).toBeUndefined();
    expect(reviewToolsFor(3470, 5)).toBeUndefined();
  });
});

describe('closestApproach', () => {
  const track = (actorId: number, segments: Array<Array<[number, number, number]>>): ReviewTrack => ({
    kind: 'player',
    actorId,
    name: String(actorId),
    segments: segments.map((s) => s.map(([t, x, y]) => ({ t, x, y }))),
  });

  it('finds the minimum between samples, by interpolation within each track', () => {
    // A walks east along y=0, B walks west along y=1; they pass at t=500 at 1 yd.
    const a = track(1, [[[0, 0, 0], [1000, 10, 0]]]);
    const b = track(2, [[[0, 10, 1], [1000, 0, 1]]]);
    expect(closestApproach(a, b, 0, 1000)).toEqual({ t: 500, yards: 1, staleMs: 500 });
  });

  it('never bridges a gap between segments', () => {
    // A would pass B at t=500 if its two samples were joined, but they are in separate segments.
    const a = track(1, [[[0, 0, 0]], [[1000, 10, 0]]]);
    const b = track(2, [[[0, 5, 0], [1000, 5, 0]]]);
    expect(closestApproach(a, b, 0, 1000)).toEqual({ t: 0, yards: 5, staleMs: 0 });
  });

  it('respects the time range and returns undefined when the tracks never overlap', () => {
    const a = track(1, [[[0, 0, 0], [1000, 10, 0]]]);
    const b = track(2, [[[0, 10, 1], [1000, 0, 1]]]);
    expect(closestApproach(a, b, 0, 200)!.t).toBe(200);
    expect(closestApproach(a, track(2, [[[2000, 0, 0]]]), 0, 3000)).toBeUndefined();
  });
});

describe('bump clusters and carries', () => {
  it('splits one victim hit twice 199 ms apart into two single-victim clusters (real capture)', () => {
    const clusters = bumpClusters(singleVictim.rows, ULATEK_REVIEW);
    expect(clusters.map((c) => [c.n, c.victims, c.lastAbs - c.firstAbs])).toEqual([
      [0, [52], 0],
      [1, [52], 0],
    ]);
    expect(clusters[1]!.firstAbs - clusters[0]!.firstAbs).toBe(199);
  });

  it('marks carries overlapping a window with their true start, and a shellOff only inside it', () => {
    const rows: WclEvent[] = [
      { timestamp: 100, type: 'applydebuff', targetID: 1, abilityGameID: 1307612 },
      { timestamp: 500, type: 'applydebuff', targetID: 2, abilityGameID: 1307612 },
      { timestamp: 700, type: 'removedebuff', targetID: 2, abilityGameID: 1307612 },
      { timestamp: 800, type: 'applydebuff', targetID: 3, abilityGameID: 1307612 },
      { timestamp: 2500, type: 'removedebuff', targetID: 3, abilityGameID: 1307612 },
      { timestamp: 50, type: 'applydebuff', targetID: 4, abilityGameID: 1307612 },
      { timestamp: 300, type: 'removedebuff', targetID: 4, abilityGameID: 1307612 },
    ];
    const marks = carryMarks(rows, 1307612, { startAbs: 600, endAbs: 2000, fightStart: 0, fightEnd: 3000 }, () => 'soak');
    expect(marks.map((m) => [m.kind, m.actorId, m.t, m.cause])).toEqual([
      ['shellOn', 1, 100, undefined], // still carrying at the end: no shellOff
      ['shellOn', 2, 500, undefined],
      ['shellOff', 2, 700, 'soak'],
      ['shellOn', 3, 800, undefined], // ends after the window
    ]);
  });
});

describe('stage two helpers', () => {
  const eggActors = new Map<number, Actor>([
    ...actors,
    [25, { id: 25, name: 'Blightscale Spawn', type: 'NPC', gameID: 268121 }],
  ]);
  const eggAt = (t: number, instance: number, x: number, y: number, hp: number): WclEvent => ({
    timestamp: t, type: 'damage', sourceID: 1, targetID: 25, targetInstance: instance, resourceActor: 2, x, y, hitPoints: hp, maxHitPoints: 100,
  });
  const absorbed = (t: number, instance: number, amount: number): WclEvent => ({
    timestamp: t, type: 'absorbed', sourceID: 25, targetID: 25, targetInstance: instance, abilityGameID: 1299650, amount,
  });
  const broke = (t: number, instance: number): WclEvent => ({
    timestamp: t, type: 'removebuff', sourceID: 25, targetID: 25, targetInstance: instance, abilityGameID: 1299650,
  });

  it('thins a track to the first sample of each bucket, never moving one', () => {
    const [t] = buildTracks([at(1000, 1, 0, 0), at(1100, 1, 100, 0), at(1260, 1, 200, 0), at(1490, 1, 300, 0)], {
      fightStart: 1000, actors, include: () => true, bucketMs: 250,
    });
    expect(t!.segments.flat().map((s) => [s.t, s.x])).toEqual([[0, 0], [260, 2]]);
  });

  it('reads egg position, HP bracket, shield break and running absorbs per instance', () => {
    const eggs = eggStates(
      [eggAt(100, 1, 500, 500, 80), eggAt(200, 1, 500, 500, 1), absorbed(50, 1, 10), absorbed(60, 1, 5), broke(70, 1), eggAt(100, 2, 900, 900, 50)],
      [268121], 1299650, eggActors,
    );
    const one = eggs.find((e) => e.instance === 1)!;
    expect(one).toMatchObject({ gameID: 268121, x: 5, y: 5, bracket: [100, 200], shieldBrokenAbs: 70 });
    expect(one.absorbed.map((a) => a.total)).toEqual([10, 15]);
    expect(shieldMax(eggs)).toBe(15);
    // A second broken egg with a different total makes the max unknown.
    expect(shieldMax(eggStates([absorbed(50, 1, 10), broke(70, 1), absorbed(50, 2, 12), broke(70, 2)], [268121], 1299650, eggActors))).toBeUndefined();
  });

  it('links a pickup only when exactly one egg is eligible', () => {
    const eggs = eggStates([eggAt(10, 1, 0, 0, 50), broke(20, 1), eggAt(10, 2, 300, 0, 50), broke(20, 2)], [268121], 1299650, eggActors);
    const players = buildTracks([at(1000, 1, 100, 0), at(1000, 2, 150, 0)], { fightStart: 0, actors, include: () => true });
    // Player 1 at 1 yd from egg 1 and 2 yd from egg 2 (both within 6 yd): ambiguous.
    // Player 2 at 1.5 yd from each: ambiguous too.
    const links = linkEggPickups([{ t: 1000, actorId: 1 }, { t: 1000, actorId: 2 }], eggs, players, 0, { maxYards: 6, maxSampleAgeMs: 500 });
    expect(links).toEqual([undefined, undefined]);
    const one = linkEggPickups([{ t: 1000, actorId: 1 }], eggs, players, 0, { maxYards: 1.5, maxSampleAgeMs: 500 });
    expect(one).toEqual([{ gameID: 268121, instance: 1 }]);
  });
});

describe('bump partner fallback (real capture, another report)', () => {
  it('names the nearest carrier as a derived partner when the victim was splashed alone', () => {
    // Findings: one victim (actor 52) hit twice 199 ms apart; carrier 18 was 1.10 yd away 460 ms
    // before and kept its Shell. No second Splash victim, so the partner can only be a guess.
    const { fight, rows } = singleVictim;
    const losses = classifyEggLosses(rows, ULATEK_REVIEW, { fightStart: fight.startTime, fightEnd: fight.endTime });
    expect(losses).toEqual([{ t: 331413, actorId: 52, cause: 'bump', partnerId: 18, derived: true }]);
  });
});
