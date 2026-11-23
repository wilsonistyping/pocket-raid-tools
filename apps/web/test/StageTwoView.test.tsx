import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { ReviewIndex, ReviewMark, ReviewPullSummary, ReviewTrack, ReviewWindow } from '@raid/core';
import { StageTwoView, defaultPicks, healthPaths, jumpEvents } from '../src/components/StageTwoView.js';
import type { PlayerInfo, PullInfo, ToolContext } from '../src/components/ReviewView.js';
import { newWindowStore } from '../src/reviewStore.js';
import { indexTrack } from '../src/reviewWaves.js';

afterEach(cleanup);

/*
 * SYNTHETIC Stage Two payload: hand-written to the ReviewWindow shape, not a WCL capture. Player 1
 * carries a small egg (picked from egg instance 4), player 2 the Doomscale egg, player 3 carries
 * nothing and dies; one egg NPC with a shield then health.
 */
const SHELL = 1307612;
const DOOM = 1300312;
const mark = (kind: ReviewMark['kind'], t: number, abilityId: number, actorId?: number, extra: Partial<ReviewMark> = {}): ReviewMark => ({
  kind,
  t,
  abilityId,
  ...(actorId != null ? { actorId } : {}),
  ...extra,
});
const player = (actorId: number, name: string, hp: (t: number) => number, gap = false): ReviewTrack => {
  const ts = Array.from({ length: 21 }, (_, i) => 175_000 + i * 5000);
  const segs = gap ? [ts.filter((t) => t < 220_000), ts.filter((t) => t > 230_000)] : [ts];
  return {
    kind: 'player',
    actorId,
    name,
    class: 'Mage',
    segments: segs.map((s) => s.map((t) => ({ t, x: actorId * 10, y: 1550, hp: hp(t), maxHp: 1000 }))),
  };
};
const WIN: ReviewWindow = {
  tool: 'stageTwo',
  pullId: 7,
  startMs: 174_000,
  endMs: 275_000,
  complete: true,
  bounds: { minX: -120, maxX: 120, minY: 1460, maxY: 1640 },
  tracks: [
    player(1, 'Synthone', () => 800),
    player(2, 'Synthtwo', (t) => (t < 220_000 ? 1000 : 500), true),
    player(3, 'Synththree', () => 300),
    {
      kind: 'npc',
      actorId: 25,
      instance: 4,
      gameID: 268121,
      name: 'Egg',
      segments: [[200_000, 210_000].map((t, i) => ({ t, x: 60, y: 1620, hp: [900, 400][i], maxHp: 1000 }))],
    },
    // A second egg, never linked to a pickup, that drops to 1 HP.
    {
      kind: 'npc',
      actorId: 25,
      instance: 5,
      gameID: 268121,
      name: 'Egg',
      segments: [[205_000, 230_000].map((t, i) => ({ t, x: -60, y: 1620, hp: [500, 1][i], maxHp: 1000 }))],
    },
  ],
  marks: [
    mark('eggShield', 190_000, 1299650, 25, { gameID: 268121, instance: 4, value: 250, max: 1000 }),
    mark('eggShield', 199_000, 1299650, 25, { gameID: 268121, instance: 4, value: 1000, max: 1000 }),
    mark('shellOn', 215_000, SHELL, 1, { eggGameID: 268121, eggInstance: 4, derived: true }),
    mark('shellOn', 216_500, SHELL, 1),
    mark('shellOn', 250_000, DOOM, 2),
    mark('shellOff', 262_000, DOOM, 2),
    mark('death', 270_000, 0, 3),
  ],
  waveModel: { speedYps: 9.57, leadYards: 14.9, maxYards: 87, derived: true },
};

describe('stage two lookups', () => {
  it('jumps to carry starts and deaths, nearby same-kind starts merged', () => {
    expect(jumpEvents(WIN, SHELL, DOOM).map((j) => [j.kind, j.t, j.count])).toEqual([
      ['egg', 215_000, 2],
      ['doom', 250_000, 1],
      ['death', 270_000, 1],
    ]);
  });

  it('picks everyone who carries by default', () => {
    expect([...defaultPicks(WIN, SHELL, DOOM)].sort()).toEqual([1, 2]);
  });

  it('draws health per segment on a 0 to 100% scale, leaving gaps empty', () => {
    const paths = healthPaths(indexTrack(WIN.tracks[1]!), 175_000, 275_000, 100, 20);
    expect(paths).toHaveLength(2);
    // Full health sits at the top (y 0); half health at mid height.
    expect(paths[0]).toContain('V0.0');
    expect(paths[1]).toContain(' 10.0');
  });
});

describe('StageTwoView (synthetic payload)', () => {
  const pull: ReviewPullSummary = {
    pullId: 7,
    kill: false,
    durationMs: 465_000,
    complete: true,
    phases: [{ id: 2, name: 'Stage Two', offsetMs: 174_000 }],
    anchors: [],
    eggLosses: [],
    waveBursts: [],
    bumps: [],
  };
  const index: ReviewIndex = { encounterID: 3492, tools: ['waves', 'eggLosses', 'stageTwo'], pulls: [pull] };
  const players = new Map<number, PlayerInfo>([
    [1, { name: 'Synthone', class: 'Mage' }],
    [2, { name: 'Synthtwo', class: 'Mage' }],
    [3, { name: 'Synththree', class: 'Mage' }],
  ]);
  const ctx = (p: ReviewPullSummary): ToolContext => ({
    index,
    pull: p,
    info: undefined,
    onSelectPull: vi.fn(),
    store: newWindowStore(),
    fetchWindow: vi.fn(async () => WIN),
    refreshSeq: 0,
    pulls: new Map<number, PullInfo>(),
    players,
    abilityIcons: new Map(),
    frame: { minX: -60, maxX: 60, minY: 1490, maxY: 1615 },
    artFor: () => undefined,
  });
  const scrubTo = (t: number) => fireEvent.change(screen.getByRole('slider', { name: 'Time' }), { target: { value: String(t) } });
  const mapPlayers = () => [...document.querySelectorAll('.review-main .pm-mark--player title')].map((x) => x.textContent!.split(' · ')[0]);
  const egg = () => document.querySelector('.review-main .pm-mark--egg title')?.textContent;

  it('draws picked players only, carry badges, egg states, and one health strip per pick', async () => {
    render(<StageTwoView ctx={ctx(pull)} />);
    await screen.findByRole('slider', { name: 'Time' });
    scrubTo(180_000);
    expect(mapPlayers()).toEqual(['Synthone', 'Synthtwo']);
    expect(document.querySelectorAll('.s2-hrow')).toHaveLength(2);

    // Shield three quarters left at 190 s, broken at 199 s, then the egg's own health, then picked up.
    scrubTo(195_000);
    expect(egg()).toMatch(/shield 75%/);
    scrubTo(205_000);
    expect(egg()).toMatch(/health 90%/);
    scrubTo(215_200);
    expect(egg()).toMatch(/picked up/);
    expect(document.querySelector('.review-main .pm-badge--egg')).not.toBeNull();

    // The unlinked egg at 1 HP reads broken, never "health 0%".
    scrubTo(232_000);
    const eggs = [...document.querySelectorAll('.review-main .pm-mark--egg title')].map((x) => x.textContent);
    expect(eggs).toContain('Egg · 3:52.0 · broken');
    expect(eggs.join(' ')).not.toMatch(/health 0%/);

    scrubTo(255_000);
    expect(document.querySelector('.review-main .pm-badge--doom')).not.toBeNull();
    // Health at the cursor, beside the name.
    expect(document.querySelectorAll('.s2-hpct')[1]?.textContent).toBe('50%');

    // Picking the non-carrier adds them to the map and the strips; unpicking hides.
    fireEvent.click(screen.getByRole('button', { name: 'Synththree' }));
    expect(mapPlayers()).toContain('Synththree');
    expect(document.querySelectorAll('.s2-hrow')).toHaveLength(3);
    fireEvent.click(screen.getByRole('button', { name: 'Synthone' }));
    expect(mapPlayers()).not.toContain('Synthone');

    // A tap on a strip scrubs there (jsdom has no layout: the left edge, the stage start).
    fireEvent.click(document.querySelector('.s2-hsvg')!, { clientX: 0 });
    expect(document.querySelector('.scrub-t')?.textContent).toBe('2:54.0');
  });

  it('says a pull did not reach stage two, without asking the server', () => {
    const c = ctx({ ...pull, phases: [] });
    render(<StageTwoView ctx={c} />);
    expect(screen.getByText('Did not reach stage two')).toBeTruthy();
    expect(c.fetchWindow).not.toHaveBeenCalled();
  });
});
