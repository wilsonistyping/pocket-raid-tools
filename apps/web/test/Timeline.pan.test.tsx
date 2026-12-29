import { Profiler } from 'react';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { Timeline, type TimelineRow } from '../src/components/Timeline.js';

vi.mock('../src/responsive.js', async (importOriginal) => ({
  ...await importOriginal<typeof import('../src/responsive.js')>(),
  useBreakpoint: () => 'phone',
  usePointerKind: () => 'coarse',
}));

const trackWidth = 264; // 372px timeline minus the 108px label column
const maxMs = 480_000; // Opens at 4x, a two-minute window
const maxPan = trackWidth * 3;
const pull = (id: number): TimelineRow => ({
  id, labelMain: `Pull ${id}`, durationMs: maxMs, uses: [], deaths: [90_000],
  phases: [{ offsetMs: 60_000, name: 'P2', kind: 'phase' }],
});

beforeEach(() => {
  vi.spyOn(HTMLElement.prototype, 'clientWidth', 'get').mockReturnValue(372);
  vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockReturnValue(new DOMRect(0, 0, 372, 400));
  vi.stubGlobal('ResizeObserver', class {
    constructor(private callback: () => void) {}
    observe() { this.callback(); }
    disconnect() {}
  });
  // jsdom has no pointer capture.
  Object.assign(HTMLElement.prototype, {
    setPointerCapture() {}, releasePointerCapture() {}, hasPointerCapture: () => false,
  });
});
afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

function open() {
  const onRender = vi.fn();
  const view = (rows: TimelineRow[], max = maxMs) => (
    <Profiler id="timeline" onRender={onRender}><Timeline rows={rows} maxMs={max} /></Profiler>
  );
  const { container, rerender } = render(view([pull(1), pull(2)]));
  onRender.mockClear();
  const timeline = container.querySelector<HTMLElement>('.timeline')!;
  const touch = (type: 'pointerDown' | 'pointerMove' | 'pointerUp' | 'pointerCancel', x: number, id = 1, y = 100) =>
    fireEvent[type](timeline, { pointerId: id, pointerType: 'touch', clientX: x, clientY: y, button: 0 });
  /** Every track, the ruler's included, has to sit at the same offset. */
  const pan = () => {
    const pans = new Set([...container.querySelectorAll<HTMLElement>('.tl-track')]
      .map((track) => -Number(/^translateX\((.+)px\)$/.exec(track.style.transform)![1])));
    expect(pans.size).toBe(1);
    return [...pans][0]!;
  };
  /** Every row, the ruler's included, has to be as wide as the others. */
  const zoom = () => {
    const widths = new Set([...container.querySelectorAll<HTMLElement>('.tl-row')]
      .map((row) => Number(/\* ([\d.]+)\)$/.exec(row.style.width)![1])));
    expect(widths.size).toBe(1);
    return [...widths][0]!;
  };
  const minimap = () => {
    const win = container.querySelector<HTMLElement>('.tl-minimap-win')!;
    return { left: parseFloat(win.style.left), width: parseFloat(win.style.width) };
  };
  return { view, rerender, timeline, touch, pan, zoom, minimap, onRender };
}

it('moves every track and the minimap with the finger, without a React render', () => {
  const { touch, pan, zoom, minimap, onRender } = open();
  expect(zoom()).toBe(4);
  touch('pointerDown', 300);
  touch('pointerMove', 290);
  onRender.mockClear(); // the first step off zero arms the reset chip
  for (let x = 280; x >= 200; x -= 10) touch('pointerMove', x);
  expect(pan()).toBe(100);
  expect(minimap()).toEqual({ left: 25, width: 25 });
  touch('pointerUp', 200);
  expect(pan()).toBe(100);
  expect(onRender).not.toHaveBeenCalled();
});

it('stops at both ends of the fight', () => {
  const { touch, pan } = open();
  touch('pointerDown', 300);
  touch('pointerMove', -2_000);
  expect(pan()).toBe(maxPan);
  touch('pointerMove', 2_000);
  expect(pan()).toBeCloseTo(0);
});

it.each(['pointerUp', 'pointerCancel'] as const)('stays put on %s and starts the next drag from there', (end) => {
  const { touch, pan } = open();
  touch('pointerDown', 300);
  touch('pointerMove', 250);
  touch(end, 250);
  expect(pan()).toBe(50);
  touch('pointerDown', 100);
  touch('pointerMove', 80);
  expect(pan()).toBe(70);
});

it('keeps the finger position when a live update adds a pull, and puts the new row there too', () => {
  const { view, rerender, touch, pan, zoom } = open();
  touch('pointerDown', 300);
  touch('pointerMove', 200);
  rerender(view([pull(1), pull(2), pull(3)]));
  expect(pan()).toBe(100);
  expect(zoom()).toBe(4);
  touch('pointerMove', 190);
  expect(pan()).toBe(110);
});

it('returns to the default view when the axis changes to another pull', () => {
  const { view, rerender, touch, pan, zoom } = open();
  touch('pointerDown', 300);
  touch('pointerMove', 200);
  rerender(view([pull(3)], 240_000));
  expect(pan()).toBeCloseTo(0);
  expect(zoom()).toBe(2);
});

it('leaves a vertical swipe to the page', () => {
  const { touch, pan } = open();
  touch('pointerDown', 200, 1, 300);
  touch('pointerMove', 195, 1, 200);
  touch('pointerMove', 100, 1, 200);
  expect(pan()).toBeCloseTo(0);
});

it('pinches about the midpoint with the ruler and zoom label in step', () => {
  const { timeline, touch, pan, zoom } = open();
  const ticks = () => timeline.querySelectorAll('.tl-tick').length;
  const before = ticks();
  touch('pointerDown', 200, 1);
  touch('pointerDown', 240, 2);
  touch('pointerMove', 180, 1);
  touch('pointerMove', 260, 2);
  // 40px became 80px about x = 220, which is 112px into the track.
  expect(zoom()).toBe(8);
  expect(pan()).toBe(112 * 2 - 112);
  expect(screen.getByText('8.0×')).toBeTruthy();
  expect(ticks()).toBeGreaterThan(before);
});

it('pans on the wheel and hands it back to the page at the edge', () => {
  const { timeline, pan } = open();
  expect(fireEvent.wheel(timeline, { deltaX: 100 })).toBe(false);
  expect(fireEvent.wheel(timeline, { deltaX: 30 })).toBe(false);
  expect(pan()).toBe(130);
  fireEvent.wheel(timeline, { deltaX: 5_000 });
  expect(pan()).toBe(maxPan);
  expect(fireEvent.wheel(timeline, { deltaX: 100 })).toBe(true);
});

it('zooms by button about the center of what the pan left in view', () => {
  const { timeline, pan, zoom } = open();
  fireEvent.wheel(timeline, { deltaX: 100 });
  fireEvent.click(screen.getByRole('button', { name: 'Zoom in' }));
  expect(zoom()).toBe(6);
  expect(pan()).toBeCloseTo((100 + trackWidth / 2) * 1.5 - trackWidth / 2);
  fireEvent.click(screen.getByRole('button', { name: 'Reset' }));
  expect(zoom()).toBe(4);
  expect(pan()).toBeCloseTo(0);
});
