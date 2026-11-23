import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { ReviewIndex, ReviewMark, ReviewPullSummary, ReviewTrack, ReviewWindow } from '@raid/core';
import { BumpsView, bumpRows, burstBefore } from '../src/components/BumpsView.js';
import { DistanceStrip } from '../src/components/DistanceStrip.js';
import type { PlayerInfo, PullInfo, ToolContext } from '../src/components/ReviewView.js';
import { newWindowStore } from '../src/reviewStore.js';
import { distanceSeries, indexTrack, positionAt } from '../src/reviewWaves.js';

afterEach(cleanup);
beforeEach(() => sessionStorage.clear());

/*
 * SYNTHETIC payloads throughout: hand-written to the review shapes, not WCL captures. Modelled on
 * the shape of report knHDMChY7Rd3JbcQ pull 2 (one bump, victims 14 and 9) and pull 5 (two bumps).
 */
const burst = (index: number, t: number) => ({ index, t, layout: 'B', casts: [] as ReviewMark[] });
function pull(pullId: number, bumps: ReviewPullSummary['bumps']): ReviewPullSummary {
  return {
    pullId,
    kill: false,
    durationMs: 200_000,
    complete: true,
    phases: [],
    anchors: [],
    eggLosses: [],
    waveBursts: [burst(4, 115_600), burst(5, 125_700), burst(6, 131_800)],
    bumps,
  };
}
const INDEX: ReviewIndex = {
  encounterID: 3492,
  tools: ['waves', 'eggLosses', 'stageTwo'],
  pulls: [
    pull(5, [
      { n: 0, t: 133_739, victims: [14, 3], partnerDerived: false },
      { n: 1, t: 134_147, victims: [14, 9], partnerDerived: false },
    ]),
    pull(2, [{ n: 0, t: 129_233, victims: [14, 9], partnerDerived: false }]),
    pull(3, []),
  ],
};

describe('bump table rows', () => {
  it('lists every bump by pull then time, with the burst it followed and by how long', () => {
    const rows = bumpRows(INDEX.pulls).map((r) => [r.pull.pullId, r.bump.n, r.burst?.index, r.burst?.afterMs]);
    expect(rows).toEqual([
      [2, 0, 5, 3533],
      [5, 0, 6, 1939],
      [5, 1, 6, 2347],
    ]);
    expect(burstBefore(INDEX.pulls[0]!, 100_000)).toBeUndefined();
    // Long after the last burst (a Stage Two bump): no burst, not "Burst 6 +74 s".
    expect(burstBefore(INDEX.pulls[0]!, 131_800 + 74_000)).toBeUndefined();
    expect(burstBefore(INDEX.pulls[0]!, 131_800 + 10_000)).toEqual({ index: 6, afterMs: 10_000 });
  });
});

describe('victim distance', () => {
  // Two straight walks towards each other; B has a 1 s gap in its samples.
  const walk = (actorId: number, x0: number, v: number, segs: number[][]): ReviewTrack => ({
    kind: 'player',
    actorId,
    name: `S${actorId}`,
    segments: segs.map((ts) => ts.map((t) => ({ t, x: x0 + (v * (t - 0)) / 1000, y: 0 }))),
  });
  const a = indexTrack(walk(1, 0, 1, [[0, 1000, 2000, 3000, 4000]]));
  const b = indexTrack(walk(2, 10, -1, [[0, 1000, 2000], [3000, 4000]]));

  it('interpolates only inside a segment and leaves gaps empty', () => {
    expect(positionAt(a, 1500)).toEqual({ x: 1.5, y: 0 });
    expect(positionAt(b, 2500)).toBeUndefined();
    const s = distanceSeries(a, b, 0, 4000, 500);
    expect(s.map((p) => (p.d == null ? null : Math.round(p.d * 10) / 10))).toEqual([10, 9, 8, 7, 6, null, 4, 3, 2]);
  });

  it('draws the strip with the Splash, the closest approach labelled estimated, and a cursor that seeks', () => {
    const onSeek = vi.fn();
    const { container } = render(
      <DistanceStrip
        series={distanceSeries(a, b, 0, 4000, 500)}
        start={0}
        end={4000}
        splashT={3500}
        closest={{ t: 4000, yards: 2 }}
        t={1000}
        onSeek={onSeek}
      />,
    );
    expect(screen.getByText('Closest 2.0 yd, estimated')).toBeTruthy();
    expect(screen.getByText('Splash')).toBeTruthy();
    // The gap splits the line in two; no threshold line is drawn.
    expect(container.querySelectorAll('.dist-line')).toHaveLength(2);
    expect(container.querySelector('.dist-cursor')).not.toBeNull();
    fireEvent.click(container.querySelector('svg')!, { clientX: 0 });
    expect(onSeek).toHaveBeenCalledWith(0);
  });
});

describe('BumpsView', () => {
  const shellOn = (actorId: number, t: number): ReviewMark => ({ kind: 'shellOn', t, abilityId: 1307612, actorId });
  const still = (actorId: number, x: number): ReviewTrack => ({
    kind: 'player',
    actorId,
    name: `S${actorId}`,
    class: 'Mage',
    segments: [Array.from({ length: 13 }, (_, i) => ({ t: 124_000 + i * 500, x, y: 1550 }))],
  });
  const win: ReviewWindow = {
    tool: 'eggLosses',
    pullId: 2,
    startMs: 124_233,
    endMs: 130_270,
    complete: true,
    bounds: { minX: -50, maxX: 50, minY: 1500, maxY: 1600 },
    tracks: [still(14, 0), still(9, 1), still(5, 20)],
    marks: [shellOn(14, 111_000), shellOn(9, 100_000), shellOn(5, 110_000)],
    pairs: [{ a: 14, b: 9, t: 128_806, yards: 0.59, staleMs: 105, derived: true }],
    waveModel: { speedYps: 9.57, leadYards: 14.9, maxYards: 87, derived: true },
  };
  const players = new Map<number, PlayerInfo>([
    [14, { name: 'Synthfour', class: 'Warlock' }],
    [9, { name: 'Synthnine', class: 'Warlock' }],
    [3, { name: 'Synththree', class: 'Mage' }],
    [5, { name: 'Synthfive', class: 'Mage' }],
  ]);
  const ctx = (p: ReviewPullSummary, onSelectPull = vi.fn()): ToolContext => ({
    index: INDEX,
    pull: p,
    info: undefined,
    onSelectPull,
    store: newWindowStore(),
    fetchWindow: vi.fn(async () => win),
    refreshSeq: 0,
    pulls: new Map<number, PullInfo>(),
    players,
    abilityIcons: new Map(),
    frame: { minX: -60, maxX: 60, minY: 1490, maxY: 1615 },
    artFor: () => undefined,
  });

  it('lists the pull bumps, opens paused at the closest approach with the victims emphasised', async () => {
    const c = ctx(INDEX.pulls[1]!);
    render(<BumpsView ctx={c} />);
    expect(document.querySelector('.bump-btn')?.textContent).toBe('2:09.2Synthfour, Synthnine');
    await screen.findByRole('slider', { name: 'Time' });
    expect(c.fetchWindow).toHaveBeenCalledWith(2, 'eggLosses', { fresh: false, n: 0 });
    expect(document.querySelector('.scrub-t')?.textContent).toBe('2:08.8');
    const rings = [...document.querySelectorAll('.review-main .pm-player-ring--em')];
    expect(rings).toHaveLength(2);
    expect(screen.getByText('Closest 0.6 yd, estimated')).toBeTruthy();
  });

  it('says a pull has no bumps and still lists the report table; a row opens its pull', () => {
    const onSelectPull = vi.fn();
    render(<BumpsView ctx={ctx(INDEX.pulls[2]!, onSelectPull)} />);
    expect(screen.getAllByText('No bumps')).toHaveLength(1);
    const rows = document.querySelectorAll('button.bump-tr');
    expect([...rows].map((r) => r.querySelector('.bump-after')?.textContent)).toEqual([
      'Burst 5 +3.5 s',
      'Burst 6 +1.9 s',
      'Burst 6 +2.3 s',
    ]);
    fireEvent.click(rows[2]!);
    expect(onSelectPull).toHaveBeenCalledWith(5);
  });
});
