import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import type { DamageTakenMark } from '@raid/core';
import { Timeline, type TimelineRow } from '../src/components/Timeline.js';

vi.mock('../src/responsive.js', async (importOriginal) => ({
  ...await importOriginal<typeof import('../src/responsive.js')>(),
  useBreakpoint: () => 'phone',
  usePointerKind: () => 'coarse',
}));
vi.mock('../src/api.js', () => ({ api: { spellTooltip: async () => null } }));

// The Coiled Altar. The fatal impact and its death event are 10ms apart.
const hit: DamageTakenMark = {
  kind: 'damage', pullId: 37, actorId: 138, abilityId: 1288635, abilityName: 'Dreadful Presence',
  offsetMs: 168_250, deathOffsetMs: 168_260, amount: 37_387, overkill: 34_849, hitCount: 1,
};
const key = '37:138:168260';
const maxMs = 407_987;
const row: TimelineRow = { id: 37, labelMain: 'Pull 1', durationMs: 188_556, uses: [hit] };
const trackWidth = 264; // 390px viewport minus gutters, border and the 108px label column

beforeEach(() => {
  vi.spyOn(HTMLElement.prototype, 'clientWidth', 'get').mockReturnValue(372);
  vi.stubGlobal('ResizeObserver', class {
    constructor(private callback: () => void) {}
    observe() { this.callback(); }
    disconnect() {}
  });
});
afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

it('waits for the requested hit, centers it once, and leaves subsequent pan and zoom alone', () => {
  const view = (rows: TimelineRow[], revealDeathKey?: string) =>
    <Timeline rows={rows} maxMs={maxMs} revealDeathKey={revealDeathKey} />;
  const { container, rerender } = render(view([{ ...row, uses: [{ ...hit, actorId: 12 }] }], key));
  const timeline = container.querySelector<HTMLElement>('.timeline')!;
  const pan = () => parseFloat(timeline.style.getPropertyValue('--tl-pan'));
  const zoom = () => Number(timeline.style.getPropertyValue('--tl-zoom'));
  expect(pan()).toBe(0);
  rerender(view([row], key));
  expect(zoom()).toBeCloseTo(maxMs / 120_000);
  expect(pan()).toBeCloseTo((hit.offsetMs / 120_000 - 0.5) * trackWidth);
  expect(screen.getByRole('button', { current: true }).getAttribute('aria-label')).toContain('Dreadful Presence');
  expect(document.activeElement).toBe(screen.getByRole('button', { current: true }));

  fireEvent.wheel(timeline, { deltaX: -100 });
  fireEvent.click(screen.getByRole('button', { name: 'Zoom in' }));
  const moved = pan();
  const enlarged = zoom();
  rerender(view([{ ...row }], key));
  expect(pan()).toBe(moved);
  expect(zoom()).toBe(enlarged);

  rerender(view([row]));
  expect(screen.queryByRole('button', { current: true })).toBeNull();
  rerender(view([row], key));
  expect(pan()).not.toBe(moved);
  expect(pan()).toBeCloseTo((hit.offsetMs / maxMs * enlarged - 0.5) * trackWidth);
});

it('uses the shifted position on a new axis while matching the original death time', () => {
  const { container, rerender } = render(<Timeline rows={[]} maxMs={1} revealDeathKey={key} />);
  const startMs = 20_000;
  const shifted = { ...row, startMs, durationMs: row.durationMs + startMs,
    uses: [{ ...hit, offsetMs: hit.offsetMs + startMs }] };
  rerender(<Timeline rows={[shifted]} maxMs={maxMs} anchorMs={148_474} revealDeathKey={key} />);
  const timeline = container.querySelector<HTMLElement>('.timeline')!;
  expect(parseFloat(timeline.style.getPropertyValue('--tl-pan')))
    .toBeCloseTo(((hit.offsetMs + startMs) / 120_000 - 0.5) * trackWidth);
});

it('keeps the track against its right edge for a killing blow in the last second', () => {
  const last: DamageTakenMark = {
    kind: 'damage', pullId: 39, actorId: 138, abilityId: 1282408, abilityName: 'Coalesced Venom',
    offsetMs: 407_511, deathOffsetMs: 407_511, amount: 21_359, overkill: 12_297, hitCount: 1,
  };
  const pull = { id: 39, labelMain: 'Pull 3', durationMs: maxMs, uses: [last] };
  const { container } = render(<Timeline rows={[pull]} maxMs={maxMs} revealDeathKey="39:138:407511" />);
  const timeline = container.querySelector<HTMLElement>('.timeline')!;
  expect(parseFloat(timeline.style.getPropertyValue('--tl-pan')))
    .toBeCloseTo((maxMs / 120_000 - 1) * trackWidth);
});

it('keeps keyboard focus on the same player and pull when their IDs overlap other rows', () => {
  const open = vi.fn();
  const label = (id: number, labelMain: string) => ({ ...row, id, labelMain, uses: [], onLabelClick: open });
  const player = (
    <Timeline rows={[label(5, 'Pull 5'), label(7, 'Pull 7')]} maxMs={maxMs}
      rowJump={{ mode: 'byPlayer', originId: 7 }} />
  );
  const pull = (
    <Timeline rows={[label(5, 'Other player'), label(7, 'Selected player')]} maxMs={maxMs}
      rowJump={{ mode: 'byPull', originId: 5 }} />
  );
  const { rerender } = render(player);
  const source = screen.getByRole('button', { name: 'Pull 5' });
  source.focus();
  expect(fireEvent.keyDown(source, { key: 'Enter' })).toBe(false);
  rerender(pull);
  const target = screen.getByRole('button', { name: 'Selected player' });
  expect(document.activeElement).toBe(target);
  expect(fireEvent.keyDown(target, { key: 'Enter', repeat: true })).toBe(false);
  expect(open).toHaveBeenCalledTimes(1);
  expect(fireEvent.keyDown(target, { key: ' ' })).toBe(false);
  rerender(player);
  expect(open).toHaveBeenCalledTimes(2);
  expect(document.activeElement).toBe(screen.getByRole('button', { name: 'Pull 5' }));
  // A mode switch from outside the timeline must not reuse the focused pull as player 5.
  rerender(pull);
  expect(document.activeElement).toBe(document.body);
});

it.each([
  [120, -16], // partially behind the pinned boss row
  [170, 0],
  [492, 10], // partially below the viewport
])('scrolls only the obscured part of a row starting at y=%i', (top, delta) => {
  const boss = { ...row, id: 'boss', sticky: true, uses: [] };
  const view = (revealDeathKey?: string) => (
    <main className="main"><Timeline rows={[boss, row]} maxMs={maxMs} revealDeathKey={revealDeathKey} /></main>
  );
  const { container, rerender } = render(view());
  const main = screen.getByRole('main');
  main.scrollTop = 100;
  vi.spyOn(main, 'getBoundingClientRect').mockReturnValue(new DOMRect(0, 100, 390, 400));
  vi.spyOn(container.querySelector('.tl-row--sticky')!, 'getBoundingClientRect')
    .mockReturnValue(new DOMRect(0, 118, 372, 18));
  vi.spyOn(container.querySelector('.tl-dmg')!.closest('.tl-row')!, 'getBoundingClientRect')
    .mockReturnValue(new DOMRect(0, top, 372, 18));
  rerender(view(key));
  expect(main.scrollTop).toBe(100 + delta);
});
