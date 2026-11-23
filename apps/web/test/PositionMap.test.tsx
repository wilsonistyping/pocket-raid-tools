import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it } from 'vitest';
import { FLIP_X, PositionMap, makeProjection, type MapMarker } from '../src/components/PositionMap.js';
import { classColor } from '../src/wow.js';

const WARRIOR = classColor('Warrior');

afterEach(cleanup);

// SYNTHETIC payload: hand-written yards, not a WCL capture. Rendering only.
const BOUNDS = { minX: -50, maxX: 50, minY: 1500, maxY: 1600 };
const MARKERS: MapMarker[] = [
  { id: 'e1', x: 40, y: 1550, style: 'emitter', title: 'Emitter · 1:55.6 · burst 4' },
  { id: 'b', x: -40, y: 1550, style: 'boss', label: 'Boss', title: 'Boss · 1:52.9 · cast position' },
  { id: 'p1', x: 0, y: 1550, style: 'player', color: WARRIOR, title: 'Synthetic · 1:55.6 · position' },
  { id: 'h1', x: 10, y: 1560, style: 'hit', color: WARRIOR, title: 'Synthetic · 2:04.3 · wave hit' },
  { id: 'd1', x: -10, y: 1540, style: 'death', title: 'Synthetic · 2:11.6 · death' },
];

/** The (x1, y1, x2, y2) of each axis line. */
const lines = (c: HTMLElement) =>
  [...c.querySelectorAll('line.pm-axis')].map((l) => ['x1', 'y1', 'x2', 'y2'].map((k) => Number(l.getAttribute(k))));

describe('PositionMap (synthetic payload)', () => {
  it('draws every marker as a square with a title, and nothing round', () => {
    const { container } = render(<PositionMap bounds={BOUNDS} markers={MARKERS} label="Synthetic map" />);
    expect(container.querySelectorAll('.pm-mark')).toHaveLength(MARKERS.length);
    for (const g of container.querySelectorAll('.pm-mark')) {
      const r = g.querySelector('rect')!;
      expect(r.getAttribute('width')).toBe(r.getAttribute('height'));
    }
    // Each marker group carries its own <title> (its accessible name and native hover tip).
    const titles = [...container.querySelectorAll('.pm-mark > title')].map((t) => t.textContent);
    expect(titles.sort()).toEqual(MARKERS.map((m) => m.title).sort());
    expect(container.querySelector('circle, ellipse')).toBeNull();
    expect(container.querySelector('[rx], [ry]')).toBeNull();
    // Player color is the class color it was given; the boss carries its on-map label.
    expect(container.querySelector('.pm-mark--player rect')?.getAttribute('fill')).toBe(WARRIOR);
    expect(screen.getByText('Boss')).toBeTruthy();
    // A yard scale bar.
    expect(container.querySelector('.pm-scale text')?.textContent).toMatch(/^\d+ yd$/);
  });

  it('draws x to the right and y up', () => {
    expect(FLIP_X).toBe(false);
    const p = makeProjection(BOUNDS, 320, 14);
    const [lx] = p.toScreen(-40, 1550);
    const [rx] = p.toScreen(40, 1550);
    const [, top] = p.toScreen(0, 1590);
    const [, bottom] = p.toScreen(0, 1510);
    expect(rx).toBeGreaterThan(lx);
    expect(top).toBeLessThan(bottom);
    // Equal aspect: a yard is the same length on both axes.
    expect(rx - lx).toBeCloseTo(bottom - top);
  });

  it('points an axis line along its heading: 0 is right, pi/2 is up', () => {
    const { container } = render(
      <PositionMap
        bounds={BOUNDS}
        markers={[]}
        axes={[
          { id: 'a0', x: 0, y: 1550, heading: 0, length: 20 },
          { id: 'a1', x: 0, y: 1550, heading: Math.PI / 2, length: 20 },
          // Headings are not wrapped: 2 pi + pi is the same as pi (left).
          { id: 'a2', x: 0, y: 1550, heading: 3 * Math.PI, length: 20 },
        ]}
        label="Synthetic axes"
      />,
    );
    const [right, up, left] = lines(container);
    expect(right![2]).toBeGreaterThan(right![0]!);
    expect(right![3]).toBeCloseTo(right![1]!);
    expect(up![3]).toBeLessThan(up![1]!);
    expect(up![2]).toBeCloseTo(up![0]!);
    expect(left![2]).toBeLessThan(left![0]!);
  });

  it('shows the nearest marker in the readout on tap or click', () => {
    const { container } = render(<PositionMap bounds={BOUNDS} markers={MARKERS} label="Synthetic map" />);
    const svg = container.querySelector('svg')!;
    // jsdom has no layout: the SVG sits at 0,0 at its default width, so screen = SVG coords.
    const [sx, sy] = makeProjection(BOUNDS, 320, 14).toScreen(-10, 1540);
    fireEvent.click(svg, { clientX: sx + 2, clientY: sy - 1 });
    expect(container.querySelector('.pm-readout')?.textContent).toBe('Synthetic · 2:11.6 · death');
    expect(container.querySelector('.pm-sel')).not.toBeNull();
    // A tap on empty ground clears it.
    fireEvent.click(svg, { clientX: 2, clientY: 2 });
    expect(container.querySelector('.pm-readout')?.textContent).toBe('');
  });

  it('is inert and unlabelled as a small multiple', () => {
    const { container } = render(<PositionMap bounds={BOUNDS} markers={MARKERS} compact label="" />);
    expect(container.querySelector('svg')?.getAttribute('aria-hidden')).toBe('true');
    expect(container.querySelector('.pm-label')).toBeNull();
    expect(container.querySelector('.pm-readout')).toBeNull();
    expect(container.querySelector('.pm-scale')).toBeNull();
  });
});
