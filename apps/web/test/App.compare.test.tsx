import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { render, screen, act, cleanup, fireEvent } from '@testing-library/react';
import type { CompareBoard, MplusSeasonInfo } from '@raid/core';

/**
 * App-level integration for Keystone Compare. The CompareView unit tests all SUPPLY a route +
 * callback, so they would stay green even if App stopped owning the route (the split-brain bug).
 * These drive the real App: a picker click must move BOTH the URL and the rendered picker, a
 * popstate must move the pickers, and re-clicking the active nav must preserve the selection.
 */

vi.mock('../src/api.js', () => ({
  api: {
    mplusSeason: vi.fn(),
    mplusCompare: vi.fn(),
    // Everything else App/children reference; none is called on the /compare path.
    report: vi.fn(),
    guildReports: vi.fn(),
    lookupGuild: vi.fn(),
  },
  UNAUTHORIZED_EVENT: 'prt:unauthorized',
}));

import { api } from '../src/api.js';
import { App } from '../src/App.js';

const mockApi = api as unknown as { mplusSeason: ReturnType<typeof vi.fn>; mplusCompare: ReturnType<typeof vi.fn> };

const SEASON: MplusSeasonInfo = {
  zoneId: 47,
  name: 'Mythic+ Season 1',
  difficultyId: 10,
  dungeons: [{ encounterID: 10658, name: 'Pit of Saron' }],
  classes: [{ id: 12, name: 'Demon Hunter', slug: 'DemonHunter', specs: [{ id: 1, name: 'Havoc', slug: 'Havoc' }] }],
};
const BOARD: CompareBoard = {
  dungeon: { encounterID: 10658, name: 'Pit of Saron' },
  class: 'DemonHunter', spec: 'Havoc', metric: 'dps',
  season: { zoneId: 47, name: 'Mythic+ Season 1', difficultyId: 10 },
  entries: [],
  scan: { loaded: 0, skipped: [], rowsScanned: 0, candidatesResolved: 0, predictedPointsSpent: 0, hasMorePages: false, stoppedBy: 'exhausted' },
};

const COMPLETE = '/compare?dungeon=10658&class=DemonHunter&spec=Havoc&metric=dps';
const nav = (url: string) => window.history.replaceState(null, '', url);
const search = () => window.location.search;
const pressed = (name: string) => (screen.getByRole('button', { name }) as HTMLButtonElement).getAttribute('aria-pressed');

beforeEach(() => {
  // jsdom has no matchMedia; the widest fallback (all queries false) resolves to the desktop tier,
  // where the Compare nav link is shown.
  window.matchMedia = vi.fn().mockImplementation((query: string) => ({
    matches: false, media: query, onchange: null,
    addEventListener: vi.fn(), removeEventListener: vi.fn(), addListener: vi.fn(), removeListener: vi.fn(), dispatchEvent: vi.fn(),
  }));
  mockApi.mplusSeason.mockReset().mockResolvedValue(SEASON);
  mockApi.mplusCompare.mockReset().mockResolvedValue(BOARD);
  nav(COMPLETE);
});
afterEach(() => { cleanup(); nav('/'); });

async function renderAppAtCompare() {
  render(<App />);
  await act(async () => { await mockApi.mplusSeason.mock.results[0]?.value; await Promise.resolve(); });
}

describe('App owns the compare route', () => {
  it('a picker click updates BOTH the URL and the controlled picker state', async () => {
    await renderAppAtCompare();
    expect(pressed('DPS')).toBe('true'); // controlled render from the seeded URL

    await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'HPS' })); });

    // If App stopped owning the route (deleting setCompareRoute), the URL would still update but the
    // picker would NOT — this asserts both, so that regression fails here.
    expect(search()).toContain('metric=hps');
    expect(pressed('HPS')).toBe('true');
    expect(pressed('DPS')).toBe('false');
  });

  it('a popstate with another Compare query updates the rendered pickers', async () => {
    await renderAppAtCompare();
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'HPS' })); });
    expect(pressed('HPS')).toBe('true');

    // Simulate browser Back to a different compare selection.
    await act(async () => {
      nav('/compare?dungeon=10658&class=DemonHunter&spec=Havoc&metric=dps');
      window.dispatchEvent(new PopStateEvent('popstate'));
      await Promise.resolve();
    });
    expect(pressed('DPS')).toBe('true'); // pickers followed the URL
    expect(pressed('HPS')).toBe('false');
  });

  it('re-clicking the active Compare nav preserves the selection', async () => {
    await renderAppAtCompare();
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'HPS' })); });
    expect(search()).toContain('metric=hps');

    // The nav entry (a topbar button labelled "Compare") must be a no-op while already in Compare.
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Compare' })); });
    expect(search()).toContain('metric=hps'); // not wiped to a bare /compare
    expect(pressed('HPS')).toBe('true');
  });
});
