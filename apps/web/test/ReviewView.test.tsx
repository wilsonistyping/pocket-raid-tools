import { cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { ReviewIndex, ReviewMark, ReviewPullSummary, ReviewWindow } from '@raid/core';
import { ULATEK_REVIEW } from '@raid/core';
import { ReviewView, indexWindow, type PlayerInfo, type PullInfo } from '../src/components/ReviewView.js';
import { classColor, iconUrl, playerIconSlug } from '../src/wow.js';

afterEach(cleanup);

/*
 * SYNTHETIC payloads: hand-written to the ReviewIndex / ReviewWindow shapes, loosely modelled on a
 * layout B pull (boss at negative x, burst 4 emitters at positive x). Not a WCL capture; these test
 * rendering and step switching only. The server's own tests cover real captures.
 */
const [BOSS_WAVE, TAIL_WAVE] = ULATEK_REVIEW.anchors.waveCasts as [number, number];
const emitter = (t: number, x: number, y: number, heading: number): ReviewMark => ({
  kind: 'emitterCast', t, abilityId: ULATEK_REVIEW.anchors.emitterCast, actorId: 74, x, y, heading,
});
const burst = (index: number, t: number, casts: ReviewMark[]) => ({ index, t, layout: 'B', casts });

const BURSTS = [
  burst(1, 37_900, [emitter(37_900, -55.9, 1553.6, 6.28), emitter(37_900, -39.7, 1513.8, 6.75)]),
  burst(4, 115_600, [emitter(115_600, 39.6, 1593.2, 3.59), emitter(115_600, 54.8, 1553.3, 3.15)]),
  burst(5, 125_700, [emitter(125_700, -0.1, 1609.8, 4.04), emitter(125_700, 38.5, 1514.4, 2.72)]),
  burst(6, 132_200, [emitter(132_200, -55.9, 1553.6, 5.65), emitter(132_200, -39.5, 1592.9, 5.17)]),
  burst(7, 144_000, [emitter(144_000, 39.6, 1593.2, 3.59), emitter(144_000, 54.8, 1553.3, 3.15)]),
];
const ANCHORS: ReviewMark[] = [
  { kind: 'tailCast', t: 55_900, abilityId: TAIL_WAVE, x: 39.9, y: 1553.3, heading: 3.1 },
  { kind: 'bossCast', t: 55_900, abilityId: BOSS_WAVE, x: 1.2, y: 1599.8, heading: 4.7 },
  { kind: 'tailCast', t: 112_900, abilityId: TAIL_WAVE, x: -0.1, y: 1512.6, heading: 7.86 },
  { kind: 'bossCast', t: 112_900, abilityId: BOSS_WAVE, x: -45.5, y: 1552.8, heading: 6.27 },
];

function pull(pullId: number, extra: Partial<ReviewPullSummary> = {}): ReviewPullSummary {
  return {
    pullId,
    kill: false,
    durationMs: 200_000,
    complete: true,
    phases: [],
    anchors: ANCHORS,
    eggLosses: [
      { t: 40_300, actorId: 1, cause: 'soak' },
      { t: 118_700, actorId: 2, cause: 'wave' },
      { t: 129_230, actorId: 1, cause: 'bump', partnerId: 2 },
      { t: 129_260, actorId: 2, cause: 'bump', partnerId: 1, derived: true },
      { t: 150_000, actorId: 2, cause: 'wave' },
    ],
    waveBursts: BURSTS,
    wavesWindow: { startMs: 105_900, endMs: 138_500, burstIndexes: [4, 5, 6] },
    ...extra,
  };
}

const INDEX: ReviewIndex = {
  encounterID: 3492,
  tools: ['waves'],
  pulls: [
    pull(7),
    // Died before the window: only two wave casts.
    pull(9, { anchors: ANCHORS.slice(0, 2), waveBursts: BURSTS.slice(0, 1), durationMs: 90_000, wavesWindow: undefined }),
  ],
};

const track = (actorId: number, name: string, cls: string, x: number) => ({
  kind: 'player' as const,
  actorId,
  name,
  class: cls,
  segments: [[115_400, 125_600, 132_300].map((t) => ({ t, x, y: 1550 }))],
});

const WINDOW: ReviewWindow = {
  tool: 'waves',
  pullId: 7,
  startMs: 105_900,
  endMs: 138_500,
  complete: false,
  bounds: { minX: -55.9, maxX: 54.8, minY: 1509.6, maxY: 1609.8 },
  tracks: [
    track(1, 'Synthone', 'Warrior', -10),
    track(2, 'Synthtwo', 'Mage', 10),
    // Never positioned in the window: omitted from the map.
    { kind: 'player', actorId: 3, name: 'Synthnone', class: 'Priest', segments: [] },
  ],
  marks: [
    ANCHORS[2]!,
    ANCHORS[3]!,
    ...BURSTS.slice(1, 4).flatMap((b) => b.casts),
    { kind: 'waveHit', t: 127_000, abilityId: 1292403, actorId: 2, x: 12, y: 1551 },
    { kind: 'death', t: 133_000, abilityId: 0, actorId: 1, x: -9, y: 1549 },
    { kind: 'soak', t: 134_600, abilityId: 1299010, actorId: 75, x: -17.4, y: 1510.1 },
    { kind: 'soak', t: 137_500, abilityId: 1299010, actorId: 75, x: 19.9, y: 1509.6 },
  ].sort((a, b) => a.t - b.t),
};

const PULLS = new Map<number, PullInfo>([
  [7, { pullId: 7, pullNumber: 7, kill: false, fightPercentage: 18.9, bossPercentage: 26.54 }],
  [9, { pullId: 9, pullNumber: 9, kill: false, fightPercentage: 90, bossPercentage: 90 }],
]);
const PLAYERS = new Map<number, PlayerInfo>([
  [1, { name: 'Synthone', class: 'Warrior', spec: 'Arms' }],
  [2, { name: 'Synthtwo', class: 'Mage' }],
]);
const ABILITY_ICONS = new Map<number, string>([[1299010, 'synthetic_coil_icon']]);

const mainMap = () => document.querySelector('.review-main .pm-svg')!;
const count = (style: string) => mainMap().querySelectorAll(`.pm-mark--${style}`).length;
const titles = (style: string) =>
  [...mainMap().querySelectorAll(`.pm-mark--${style} title`)].map((t) => t.textContent);

function renderView(onSelectPull = vi.fn()) {
  render(
    <ReviewView
      index={INDEX}
      selectedPullId={7}
      onSelectPull={onSelectPull}
      window={WINDOW}
      windowLoading={false}
      windowError={null}
      pulls={PULLS}
      players={PLAYERS}
      abilityIcons={ABILITY_ICONS}
    />,
  );
  return onSelectPull;
}

describe('ReviewView waves (synthetic payload)', () => {
  it("takes the window bursts and bounds from the server's wavesWindow", () => {
    const w = indexWindow(INDEX.pulls[0]!)!;
    expect(w.bursts.map((b) => b.index)).toEqual([4, 5, 6]);
    expect(w.startMs).toBe(105_900);
    expect(w.endMs).toBe(138_500);
    expect(indexWindow(INDEX.pulls[1]!)).toBeNull();
  });

  it('heads the pull with its layout and the boss side, and flags an incomplete window', () => {
    renderView();
    const head = document.querySelector('.review-head')!;
    expect(head.textContent).toContain('#7');
    expect(head.textContent).toContain('Layout B');
    expect(head.textContent).toContain('Boss left');
    expect(head.textContent).toContain('Window incomplete');
  });

  it('steps through the bursts and All', () => {
    renderView();
    const steps = within(document.querySelector('.review-steps') as HTMLElement);
    expect(steps.getAllByRole('button').map((b) => b.textContent)).toEqual([
      'Burst 41:55.6',
      'Burst 52:05.7',
      'Burst 62:12.2',
      'All',
    ]);

    // Burst 4 opens first: its two emitters with facing lines, boss, tail, both soaks, the two
    // positioned players at the cast, and nothing hit before burst 5.
    expect(titles('emitter')).toEqual(['Emitter · 1:55.6 · burst 4', 'Emitter · 1:55.6 · burst 4']);
    expect(mainMap().querySelectorAll('.pm-axis')).toHaveLength(2);
    expect(count('boss')).toBe(1);
    expect(count('tail')).toBe(1);
    expect(count('soak')).toBe(2);
    expect(count('player')).toBe(2);
    expect(count('hit')).toBe(0);
    expect(count('death')).toBe(0);

    // Players are their spec icon (class icon without a spec), ringed in class color.
    const icons = [...mainMap().querySelectorAll('.pm-mark--player image')].map((i) => i.getAttribute('href'));
    expect(icons).toEqual([iconUrl(playerIconSlug('Warrior', 'Arms')!), iconUrl(playerIconSlug('Mage')!)]);
    // The soak point carries the soak ability's icon; the boss its portrait.
    expect(mainMap().querySelector('.pm-mark--soak image')?.getAttribute('href')).toBe(iconUrl('synthetic_coil_icon'));
    expect(mainMap().querySelector('.pm-mark--boss image')).not.toBeNull();

    fireEvent.click(steps.getByRole('button', { name: /Burst 5/ }));
    // The player hit in this burst is drawn over the others.
    const order = [...mainMap().querySelectorAll('.pm-mark--player title')].map((t) => t.textContent);
    expect(order[order.length - 1]).toMatch(/^Synthtwo/);
    expect(titles('emitter')).toEqual(['Emitter · 2:05.7 · burst 5', 'Emitter · 2:05.7 · burst 5']);
    expect(titles('hit')).toEqual(['Synthtwo · 2:07.0 · wave hit']);
    expect(count('death')).toBe(0);
    // Class color on the hit, the player's own.
    expect(mainMap().querySelector('.pm-mark--hit rect:not(.pm-halo)')?.getAttribute('stroke')).toBe(classColor('Mage'));

    fireEvent.click(steps.getByRole('button', { name: /Burst 6/ }));
    expect(count('hit')).toBe(0);
    expect(titles('death')).toEqual(['Synthone · 2:13.0 · death']);

    fireEvent.click(steps.getByRole('button', { name: 'All' }));
    expect(count('emitter')).toBe(6);
    expect(mainMap().querySelectorAll('.pm-axis')).toHaveLength(6);
    expect(count('hit')).toBe(1);
    expect(count('death')).toBe(1);
    expect(count('player')).toBe(0);
  });

  it('lists the egg losses by cause, bumps one row per loss with the partner', () => {
    renderView();
    const losses = document.querySelector('.review-losses') as HTMLElement;
    const heads = [...losses.querySelectorAll('.review-loss-head')].map((h) => h.textContent);
    expect(heads).toEqual(['Bump2', 'Wave2', 'Soak1']);
    const bumpRows = [...losses.querySelectorAll('.review-loss-group')][0]!.querySelectorAll('.review-loss-row');
    expect([...bumpRows].map((r) => r.textContent)).toEqual([
      '2:09.2Synthone with Synthtwo',
      '2:09.3Synthtwo with Synthone (guess)',
    ]);
  });

  it('lists only pulls that reached the window across pulls, with window counts, and selects on tap', () => {
    const onSelectPull = renderView();
    const cards = document.querySelectorAll('.review-card');
    expect(cards).toHaveLength(1);
    // The 150 s wave loss falls after the window; 118.7 s and the two bumps fall inside.
    expect(cards[0]!.querySelector('.review-card-counts')?.textContent).toBe('wave 1 · bump 2');
    // Six emitters and the boss and tail, from the index alone.
    expect(cards[0]!.querySelectorAll('.pm-mark--emitter')).toHaveLength(6);
    expect(cards[0]!.querySelectorAll('.pm-mark--boss')).toHaveLength(1);
    fireEvent.click(cards[0]!);
    expect(onSelectPull).toHaveBeenCalledWith(7);
  });

  it('says a pull ended before the window and draws no map', () => {
    render(
      <ReviewView
        index={INDEX}
          selectedPullId={9}
        onSelectPull={vi.fn()}
        window={null}
        windowLoading={false}
        windowError={null}
        pulls={PULLS}
        players={PLAYERS}
        abilityIcons={ABILITY_ICONS}
      abilityIcons={ABILITY_ICONS}
      />,
    );
    expect(screen.getByText('Ended before the window')).toBeTruthy();
    expect(document.querySelector('.review-main .pm-svg')).toBeNull();
  });
});
