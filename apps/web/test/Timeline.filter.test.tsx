import { cleanup, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import type { CooldownUse, DamageTakenMark } from '@raid/core';
import { Timeline, type TimelineMark, type TimelineRow } from '../src/components/Timeline.js';

// Synthetic marks. The filtered spell comes first, so every later mark changes position.
const first = 1;
const cast = (abilityId: number, offsetMs: number, more?: Partial<CooldownUse>): CooldownUse => ({
  pullId: 19, actorId: 7, abilityId, abilityName: `Spell ${abilityId}`,
  category: 'defensive_personal', lane: 'defensive', offsetMs, durationMs: 8_000, ...more,
});
const hit = (abilityId: number, offsetMs: number, more?: Partial<DamageTakenMark>): DamageTakenMark => ({
  kind: 'damage', pullId: 19, actorId: 7, abilityId, abilityName: `Hit ${abilityId}`,
  offsetMs, durationMs: 1_300, amount: 100, hitCount: 2, ...more,
});
const casts = [cast(first, 5_000), cast(2, 20_000), cast(first, 30_000), cast(2, 40_000), cast(3, 40_000)];
const hits = [hit(first, 5_000), hit(2, 20_000, { sourceId: 4 }), hit(2, 20_000, { sourceId: 5 }), hit(3, 40_000)];

const view = (uses: TimelineMark[], startMs = 0) => {
  const row: TimelineRow = {
    id: 19, labelMain: 'Pull 1', durationMs: 90_000 + startMs, startMs,
    uses: uses.map((u) => ({ ...u, offsetMs: u.offsetMs + startMs })),
  };
  return <Timeline rows={[row]} maxMs={120_000} castSource={() => 'Player'} />;
};
const without = (uses: TimelineMark[]) => uses.filter((u) => u.abilityId !== first);

beforeEach(() => {
  vi.stubGlobal('ResizeObserver', class { observe() {} disconnect() {} });
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

it.each([['casts', casts], ['hits', hits]])('keeps the markers and duration bars of the other %s when a spell is hidden and shown', (_, uses) => {
  const { container, rerender } = render(view(uses));
  const nodes = (selector: string) => [...container.querySelectorAll<HTMLElement>(selector)];
  const kept = (all: HTMLElement[]) => all.filter((_, i) => uses[i]!.abilityId !== first);
  const marks = kept(nodes('.tl-cast'));
  const bars = kept(nodes('.tl-window'));
  expect(bars).toHaveLength(without(uses).length);

  rerender(view(without(uses)));
  expect(nodes('.tl-cast')).toEqual(marks);
  nodes('.tl-cast').forEach((node, i) => expect(node).toBe(marks[i]));
  nodes('.tl-window').forEach((node, i) => expect(node).toBe(bars[i]));

  rerender(view(uses));
  const names = nodes('.tl-cast').map((node) => node.getAttribute('aria-label'));
  expect(names.map((name) => Number(/ (\d)/.exec(name!)![1]))).toEqual(uses.map((u) => u.abilityId));
  kept(nodes('.tl-cast')).forEach((node, i) => expect(node).toBe(marks[i]));
  kept(nodes('.tl-window')).forEach((node, i) => expect(node).toBe(bars[i]));
});

it('leaves keyboard focus on its cast when an earlier spell is hidden', () => {
  const { rerender } = render(view(casts));
  const target = screen.getByRole('button', { name: /^Spell 3/ });
  target.focus();
  rerender(view(without(casts)));
  expect(document.activeElement).toBe(target);
  expect(target.isConnected).toBe(true);
});

it('keeps both of two identical casts at the same moment', () => {
  const twice = [cast(first, 5_000), cast(2, 20_000), cast(2, 20_000, { variantId: 22 })];
  const errors = vi.spyOn(console, 'error');
  const { rerender } = render(view(twice));
  const pair = screen.getAllByRole('button', { name: /^Spell 2/ });
  expect(pair).toHaveLength(2);
  pair[1]!.focus();
  rerender(view(without(twice)));
  expect(screen.getAllByRole('button', { name: /^Spell 2/ })).toHaveLength(2);
  expect(document.activeElement).toBe(pair[1]);
  expect(errors).not.toHaveBeenCalled();
  errors.mockRestore();
});

it('moves the same markers and bars when a phase alignment shifts the pull', () => {
  const { container, rerender } = render(view(casts));
  const nodes = () => [...container.querySelectorAll('.tl-cast, .tl-window')];
  const before = nodes();
  rerender(view(casts, 12_000));
  nodes().forEach((node, i) => expect(node).toBe(before[i]));
});
