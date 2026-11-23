import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it } from 'vitest';
import type { ReviewMark, ReviewTrack, ReviewWaveBurst, ReviewWindow } from '@raid/core';
import { WavesMap } from '../src/components/WavesMap.js';
import type { PlayerInfo } from '../src/components/ReviewView.js';

afterEach(cleanup);

/*
 * SYNTHETIC payload: hand-written to the ReviewWindow shape, not a WCL capture. Two bursts of one
 * emitter each, facing +x from the west edge; A carries from 110 s and loses the egg to a wave at
 * 125 s; B carries the whole window; C never carries.
 */
const emitter = (t: number): ReviewMark => ({ kind: 'emitterCast', t, abilityId: 1298570, x: -50, y: 0, heading: 0 });
const BURSTS: ReviewWaveBurst[] = [
  { index: 4, t: 115_000, layout: 'B', casts: [emitter(115_000)] },
  { index: 5, t: 130_000, layout: 'B', casts: [emitter(130_000)] },
];
const still = (actorId: number, name: string, x: number): ReviewTrack => ({
  kind: 'player',
  actorId,
  name,
  class: 'Mage',
  segments: [Array.from({ length: 41 }, (_, i) => ({ t: 105_000 + i * 1000, x, y: 0 }))],
});
const shell = (kind: 'shellOn' | 'shellOff', actorId: number, t: number, cause?: string): ReviewMark => ({
  kind,
  t,
  abilityId: 1307612,
  actorId,
  ...(cause ? { cause } : {}),
});
const WINDOW: ReviewWindow = {
  tool: 'waves',
  pullId: 1,
  startMs: 105_000,
  endMs: 140_000,
  complete: true,
  bounds: { minX: -50, maxX: 50, minY: -50, maxY: 50 },
  tracks: [still(1, 'Syntha', -10), still(2, 'Synthb', 10), still(3, 'Synthc', 20)],
  marks: [
    shell('shellOn', 1, 110_000),
    shell('shellOn', 2, 100_000),
    ...BURSTS.flatMap((b) => b.casts),
    shell('shellOff', 1, 125_000, 'wave'),
  ].sort((a, b) => a.t - b.t),
  waveModel: { speedYps: 10, leadYards: 15, maxYards: 87, derived: true },
};
const PLAYERS = new Map<number, PlayerInfo>([
  [1, { name: 'Syntha', class: 'Mage' }],
  [2, { name: 'Synthb', class: 'Mage' }],
  [3, { name: 'Synthc', class: 'Mage' }],
]);

function renderMap(win: ReviewWindow = WINDOW) {
  return render(
    <WavesMap
      window={win}
      bursts={BURSTS}
      eggLosses={[]}
      players={PLAYERS}
      abilityIcons={new Map()}
      bounds={win.bounds}
      label="Synthetic"
    />,
  );
}
const svg = () => document.querySelector('.pm-svg')!;
const players = () => [...svg().querySelectorAll('.pm-mark--player title')].map((t) => t.textContent!.split(' · ')[0]);
const fronts = () => [...svg().querySelectorAll('.pm-wave')].map((w) => Number(w.getAttribute('data-front')));
const scrubTo = (t: number) => fireEvent.change(screen.getByRole('slider', { name: 'Time' }), { target: { value: String(t) } });

describe('WavesMap scrubber (synthetic payload)', () => {
  it('draws only carriers, their trails, and the current burst wave at the shown time', () => {
    renderMap();
    // Opens on burst 4's cast: both carriers, never C; the wave front at its lead.
    expect(document.querySelector('.scrub-t')?.textContent).toBe('1:55.0');
    expect(players()).toEqual(['Syntha', 'Synthb']);
    expect(fronts()).toEqual([15]);
    expect(svg().querySelectorAll('.pm-track')).toHaveLength(2);
    expect(svg().querySelector('.pm-wave--spent')).toBeNull();

    // 2.5 s later the front has moved 25 yd.
    scrubTo(117_500);
    expect(fronts()).toEqual([40]);

    // After A's loss at 125 s: A is gone, the loss is marked where it happened, the wave is capped.
    scrubTo(127_000);
    expect(players()).toEqual(['Synthb']);
    const loss = svg().querySelector('.pm-mark--hit title')?.textContent;
    expect(loss).toBe('Syntha · 2:05.0 · egg lost to a wave');
    expect(fronts()).toEqual([87]);
    expect(svg().querySelector('.pm-wave--spent')).not.toBeNull();

    // Burst 5: the old wave and the old loss give way to the new burst.
    fireEvent.click(screen.getByRole('button', { name: /Burst 5/ }));
    expect(document.querySelector('.scrub-t')?.textContent).toBe('2:10.0');
    expect(fronts()).toEqual([15]);
    expect(svg().querySelector('.pm-mark--hit')).toBeNull();
    expect(players()).toEqual(['Synthb']);
  });

  it('says the trail is estimated, and draws only the facing guide without a model', () => {
    renderMap();
    expect(screen.getByText('Wave, estimated')).toBeTruthy();
    expect(svg().querySelector('.pm-wave-trail')).not.toBeNull();
    cleanup();
    renderMap({ ...WINDOW, waveModel: undefined });
    expect(screen.queryByText('Wave, estimated')).toBeNull();
    expect(svg().querySelector('.pm-wave-trail')).toBeNull();
    expect(svg().querySelector('.pm-wave-guide')).not.toBeNull();
  });
});
