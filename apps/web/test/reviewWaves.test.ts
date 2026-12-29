// @vitest-environment node

import { describe, expect, it } from 'vitest';
import type { ReviewMark, ReviewTrack } from '@raid/core';
import {
  carriesByPlayer,
  indexTrack,
  isCarrying,
  nearestSample,
  trailTo,
  waveFront,
  type WaveModel,
} from '../src/reviewWaves.js';

// SYNTHETIC values throughout: hand-written to the payload shapes, not a WCL capture.
const MODEL: WaveModel = { speedYps: 10, leadYards: 15, maxYards: 87, derived: true };
const shell = (kind: 'shellOn' | 'shellOff', actorId: number, t: number): ReviewMark => ({
  kind,
  t,
  abilityId: 1307612,
  actorId,
});

describe('waveFront', () => {
  it('is the lead plus speed times seconds since the cast, capped, and absent before the cast', () => {
    expect(waveFront(MODEL, 100_000, 99_999)).toBeNull();
    expect(waveFront(MODEL, 100_000, 100_000)).toBe(15);
    expect(waveFront(MODEL, 100_000, 102_500)).toBeCloseTo(40);
    // 15 + 10 * 7.2 = 87: the cap, and it holds after.
    expect(waveFront(MODEL, 100_000, 107_200)).toBeCloseTo(87);
    expect(waveFront(MODEL, 100_000, 130_000)).toBe(87);
  });
});

describe('carriers from Shell marks', () => {
  const carries = carriesByPlayer([
    // Player 1 picked up before the window (true earlier time) and lost it at 120 s.
    shell('shellOn', 1, 95_000),
    shell('shellOff', 1, 120_000),
    // Player 2 picks up at 110 s and still holds it at the window's end.
    shell('shellOn', 2, 110_000),
    // Player 3 carries twice.
    shell('shellOn', 3, 100_000),
    shell('shellOff', 3, 105_000),
    shell('shellOn', 3, 115_000),
    shell('shellOff', 3, 125_000),
  ]);

  it('carries at t when a shellOn at or before t has no shellOff at or before t', () => {
    const at = (t: number) => [1, 2, 3].filter((id) => isCarrying(carries.get(id), t));
    expect(at(100_000)).toEqual([1, 3]);
    expect(at(107_000)).toEqual([1]);
    expect(at(110_000)).toEqual([1, 2]);
    expect(at(119_999)).toEqual([1, 2, 3]);
    // The loss instant is no longer a carry.
    expect(at(120_000)).toEqual([2, 3]);
    expect(at(140_000)).toEqual([2]);
    expect(isCarrying(carries.get(9), 110_000)).toBe(false);
  });

  it('keeps the shellOff mark on the closed carry', () => {
    expect(carries.get(1)).toEqual([{ on: 95_000, off: 120_000, offMark: shell('shellOff', 1, 120_000) }]);
    expect(carries.get(2)).toEqual([{ on: 110_000 }]);
  });
});

describe('sample lookups', () => {
  const track: ReviewTrack = {
    kind: 'player',
    actorId: 1,
    name: 'Synthetic',
    segments: [
      [0, 1000, 2000, 3000].map((t) => ({ t, x: t / 1000, y: 0 })),
      [6000, 6500, 7000].map((t) => ({ t, x: t / 1000, y: 1 })),
    ],
  };
  const idx = indexTrack(track);

  it('finds the nearest own sample within tolerance by binary search, never interpolating', () => {
    expect(nearestSample(idx, 1400, 500)).toBe(1);
    expect(nearestSample(idx, 1600, 500)).toBe(2);
    // In the 3 s gap: nothing within 500 ms.
    expect(nearestSample(idx, 4500, 500)).toBe(-1);
    expect(nearestSample(idx, 6400, 500)).toBe(5);
  });

  it('trails back over its own segment only', () => {
    expect(trailTo(idx, 2, 3000)).toEqual([
      { x: 0, y: 0 },
      { x: 1, y: 0 },
      { x: 2, y: 0 },
    ]);
    // The trail stops at the gap, not at the earlier segment.
    expect(trailTo(idx, 5, 3000)).toEqual([
      { x: 6, y: 1 },
      { x: 6.5, y: 1 },
    ]);
  });
});
