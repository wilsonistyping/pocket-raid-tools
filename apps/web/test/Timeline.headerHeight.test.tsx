import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { cleanup, render } from '@testing-library/react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { Timeline, type TimelineRow } from '../src/components/Timeline.js';

// EncounterView writes the sticky header's height to --tl-axis-top on .main. A custom property restyles
// everything that inherits it, so it has to reach the two pinned rows and no mark.
const row = (id: TimelineRow['id'], sticky?: boolean): TimelineRow => ({
  id, sticky, labelMain: String(id), durationMs: 90_000, deaths: [50_000],
  uses: [{
    pullId: 19, actorId: 7, abilityId: 2, abilityName: 'Spell', category: 'utility', lane: 'utility',
    offsetMs: 20_000, durationMs: 8_000,
  }],
});

let sheet: HTMLStyleElement;
beforeEach(() => {
  vi.stubGlobal('ResizeObserver', class { observe() {} disconnect() {} });
  sheet = document.createElement('style');
  sheet.textContent = readFileSync(join(__dirname, '..', 'src', 'styles.css'), 'utf8');
  document.head.append(sheet);
});
afterEach(() => {
  cleanup();
  sheet.remove();
  vi.unstubAllGlobals();
});

it('stops the header height above every mark and lets the pinned rows read it', () => {
  const { container } = render(<Timeline rows={[row('boss', true), row(1), row(2)]} maxMs={90_000} onDeathClick={() => {}} />);
  container.style.setProperty('--tl-axis-top', '44px');
  const height = (el: Element) => getComputedStyle(el).getPropertyValue('--tl-axis-top');
  for (const pinned of ['.tl-axis', '.tl-row--sticky']) {
    const el = container.querySelector(pinned)!;
    expect(getComputedStyle(el).top).toContain('--tl-axis-top');
    expect(height(el)).toBe('44px');
  }
  // Every mark, tick and name sits in one of these cells. Rows come first: once jsdom has read a
  // child, it reports the inherited value for a parent that resets it.
  const rows = [...container.querySelectorAll('.tl-row')];
  expect(rows.map(height)).toEqual(['44px', '44px', '', '']);
  const cells = rows.flatMap((el) => [...el.children]);
  expect(cells).toHaveLength(8);
  expect(cells.map(height)).toEqual(cells.map(() => ''));
});
