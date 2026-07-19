import { describe, it, expect, beforeEach, vi } from 'vitest';
import { render, screen, act, cleanup, fireEvent, waitFor } from '@testing-library/react';
import type { CompareBoard, CompareEntry, MplusSeasonInfo, ReportMeta } from '@raid/core';

/**
 * Drill-in + Back restoration (docs/SPEC-MPLUS-COMPARE.md §6). Clicking a board row loads that run's
 * report and opens the built single-run view; browser Back must restore the EXACT compare board, pin,
 * lane and focus window WITHOUT refetching board/pin/taxonomy. App keeps CompareView mounted (hidden)
 * to achieve that. Repeated drill/Back cycles must not accumulate fetches (or history/listeners).
 */

// EncounterView is the drill target; stub it so the test needs none of its own data fetches.
vi.mock('../src/components/EncounterView.js', () => ({
  EncounterView: (props: { encounterID: number }) => <div data-testid="encounter-stub">encounter {props.encounterID}</div>,
}));
// Overview is where an ordinary report load lands; stub it so unmount-of-compare is what we observe.
vi.mock('../src/components/Overview.js', () => ({
  Overview: () => <div data-testid="overview-stub">overview</div>,
}));

// Mock Timeline so the row's drill affordance is an unambiguous button (the real Timeline renders the
// player name, which would collide with the focus rail's run toggles). The focus rail + lane bar are
// rendered by CompareBoardRows itself and stay REAL.
vi.mock('../src/components/Timeline.js', () => ({
  Timeline: (props: { rows: Array<{ id: string; onLabelClick?: () => void }> }) => (
    <div data-testid="timeline">
      {props.rows.map((r) => (
        <div key={r.id} data-testid={`row-${r.id}`}>
          {r.onLabelClick && (
            <button data-testid={`drill-${r.id}`} onClick={r.onLabelClick}>drill</button>
          )}
        </div>
      ))}
    </div>
  ),
}));

vi.mock('../src/api.js', () => ({
  api: {
    mplusSeason: vi.fn(),
    mplusCompare: vi.fn(),
    mplusPinnedRun: vi.fn(),
    abilities: vi.fn(),
    report: vi.fn(),
    // Present but unused on this path.
    mplusOwnRuns: vi.fn(),
    mplusOwnRunPlayers: vi.fn(),
    guildReports: vi.fn(),
    lookupGuild: vi.fn(),
  },
  UNAUTHORIZED_EVENT: 'prt:unauthorized',
}));

import { api } from '../src/api.js';
import { App } from '../src/App.js';

const mockApi = api as unknown as Record<'mplusSeason' | 'mplusCompare' | 'mplusPinnedRun' | 'abilities' | 'report', ReturnType<typeof vi.fn>>;

const SEASON: MplusSeasonInfo = {
  zoneId: 47, name: 'Mythic+ Season 1', difficultyId: 10,
  dungeons: [{ encounterID: 10658, name: 'Pit of Saron' }],
  classes: [{ id: 12, name: 'Demon Hunter', slug: 'DemonHunter', specs: [{ id: 1, name: 'Havoc', slug: 'Havoc' }] }],
};
const TAX = [
  { id: 191427, name: 'Metamorphosis', category: 'major_dps', class: 'DemonHunter', spec: 'Havoc', icon: 'a' },
  { id: 198589, name: 'Blur', category: 'defensive_personal', class: 'DemonHunter', icon: 'b' },
];
const seg = (id: number, boss: boolean, s: number, e: number) =>
  ({ id, name: boss ? 'Ick' : 'Trash', boss, encounterID: boss ? 999 : 0, kill: boss, startMs: s, endMs: e, enemyActorIds: [] });
const blur = { pullId: 14, actorId: 4, abilityId: 198589, abilityName: 'Blur', category: 'defensive_personal' as const, lane: 'defensive' as const, offsetMs: 1000, icon: 'b' };

const BOARD: CompareBoard = {
  dungeon: { encounterID: 10658, name: 'Pit of Saron' },
  class: 'DemonHunter', spec: 'Havoc', metric: 'dps',
  season: { zoneId: 47, name: 'Mythic+ Season 1', difficultyId: 10 },
  entries: [{
    rowId: 'RUNRPT01:14:4',
    source: { kind: 'ranked', ranking: { code: 'RUNRPT01', fightID: 14, rank: 1, keyLevel: 23, character: { name: 'Tyz', server: 'S', region: 'EU', class: 'DemonHunter', spec: 'Havoc' }, amount: 250000, metric: 'dps', startTime: 1 } },
    run: { code: 'RUNRPT01', fightID: 14, dungeon: { encounterID: 10658, name: 'Pit of Saron' }, keystone: { level: 23, affixes: [], result: 'timed' }, segments: [seg(1, true, 0, 120000), seg(2, false, 150000, 200000)], durationMs: 1_700_000 },
    player: { actorId: 4, name: 'Tyz', class: 'DemonHunter', spec: 'Havoc', uses: [blur], deaths: [] },
  }],
  scan: { loaded: 1, skipped: [], rowsScanned: 100, candidatesResolved: 1, predictedPointsSpent: 25, hasMorePages: false, stoppedBy: 'exhausted' },
};
const PIN: CompareEntry = {
  rowId: 'MINE0000:9:4', source: { kind: 'pinned' },
  run: { code: 'MINE0000', fightID: 9, dungeon: { encounterID: 10658, name: 'Pit of Saron' }, keystone: { level: 20, affixes: [], result: 'timed' }, segments: [seg(1, true, 0, 90000)], durationMs: 1_600_000 },
  player: { actorId: 4, name: 'Myself', class: 'DemonHunter', spec: 'Havoc', uses: [blur], deaths: [] },
};
const REPORT = {
  code: 'RUNRPT01', title: 'Run Report', startTime: 0, endTime: 1, zoneName: 'z', guild: null,
  encounters: [{ encounterID: 10658, name: 'Pit of Saron', kind: 'dungeon', pulls: [{ id: 14 }] }], actors: [],
} as unknown as ReportMeta;

const COMPARE_URL = '/compare?dungeon=10658&class=DemonHunter&spec=Havoc&metric=dps&pin=MINE0000:9:4';

beforeEach(() => {
  mockApi.mplusSeason.mockReset().mockResolvedValue(SEASON);
  mockApi.mplusCompare.mockReset().mockResolvedValue(BOARD);
  mockApi.mplusPinnedRun.mockReset().mockResolvedValue(PIN);
  mockApi.abilities.mockReset().mockResolvedValue(TAX);
  mockApi.report.mockReset().mockResolvedValue(REPORT);
  window.history.replaceState(null, '', COMPARE_URL);
});

const counts = () => ({ board: mockApi.mplusCompare.mock.calls.length, pin: mockApi.mplusPinnedRun.mock.calls.length, tax: mockApi.abilities.mock.calls.length });
// Real timers throughout: the board fetch is debounced (350ms), and history.back() fires popstate on
// a task — both must actually elapse. waitFor polls for the resulting DOM.
const boardReady = () => waitFor(() => expect(screen.getByText(/WCL ranking order/)).toBeTruthy(), { timeout: 3000 });
/** Real browser Back: traverse history (not a synthetic popstate), then let the popstate task run. */
const goBack = () => act(async () => {
  window.history.back();
  await new Promise((r) => setTimeout(r, 0));
});
/** Isolate Defensive + focus Tyz's Ick segment — the transient UI state that must survive a drill-in. */
function setLaneAndFocus() {
  fireEvent.click(screen.getByRole('button', { name: 'Defensive' }));
  fireEvent.click(screen.getByRole('button', { name: /Tyz/ })); // expand Tyz's rail run
  fireEvent.click(screen.getByRole('button', { name: /Ick/ })); // focus its boss segment
}
const laneOn = () => screen.getByRole('button', { name: 'Defensive' }).getAttribute('aria-pressed') === 'true';
const focusShown = () => screen.queryByText(/0:00 to 2:00 elapsed/) != null;
const pinShown = () => screen.queryByTestId('row-MINE0000:9:4') != null;

describe('drill-in from a board row + Back restoration (§6)', () => {
  it('real browser Back restores the board, pin, lane and focus with no refetch, across THREE cycles', async () => {
    render(<App />);
    await boardReady();
    expect(pinShown()).toBe(true); // the pinned run merged in
    expect(counts()).toEqual({ board: 1, pin: 1, tax: 1 });

    setLaneAndFocus();
    expect(laneOn()).toBe(true);
    expect(focusShown()).toBe(true);

    for (let cycle = 0; cycle < 3; cycle++) {
      // DRILL into Tyz's run -> the single-run view; a NEW history entry is pushed.
      fireEvent.click(screen.getByTestId('drill-RUNRPT01:14:4'));
      await waitFor(() => expect(screen.getByTestId('encounter-stub')).toBeTruthy());
      expect(mockApi.report).toHaveBeenCalledWith('RUNRPT01', expect.anything());
      expect(window.location.pathname, `drill ${cycle}`).toBe('/RUNRPT01/encounter/10658/pull/14');

      // BROWSER BACK: traverse to the preserved compare entry (drill must leave a usable Back entry).
      await goBack();
      await boardReady();

      // Address is the ORIGINAL compare route (a replaceState drill-in would have destroyed it).
      expect(window.location.pathname, `back ${cycle}`).toBe('/compare');
      expect(decodeURIComponent(window.location.search)).toContain('pin=MINE0000:9:4');
      // No board/pin/taxonomy refetch, and pin/lane/focus all survived.
      expect(counts(), `back ${cycle}`).toEqual({ board: 1, pin: 1, tax: 1 });
      expect(pinShown(), `pin ${cycle}`).toBe(true);
      expect(laneOn(), `lane ${cycle}`).toBe(true);
      expect(focusShown(), `focus ${cycle}`).toBe(true);
    }
    cleanup();
  });

  it('the Compare nav reopens the PRESERVED board while drilled in (does not blank it)', async () => {
    render(<App />);
    await boardReady();
    setLaneAndFocus();

    fireEvent.click(screen.getByTestId('drill-RUNRPT01:14:4'));
    await waitFor(() => expect(screen.getByTestId('encounter-stub')).toBeTruthy());

    // Clicking Compare (the obvious alternative to Back) must reopen compareRoute, not a bare {}.
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Compare' })); });
    await boardReady();

    expect(counts()).toEqual({ board: 1, pin: 1, tax: 1 }); // no refetch
    expect(pinShown()).toBe(true);
    expect(laneOn()).toBe(true);
    expect(focusShown()).toBe(true);
    expect(decodeURIComponent(window.location.search)).toContain('pin=MINE0000:9:4'); // URL reflects the preserved selection
    cleanup();
  });

  it('an ordinary report load UNMOUNTS the compare view (clears the route)', async () => {
    render(<App />);
    await boardReady();
    expect(document.querySelector('.compare-host')).not.toBeNull();

    // A deliberate report load (topbar form), NOT a drill-in, must drop the compare view entirely.
    fireEvent.change(screen.getByPlaceholderText(/WCL report code or URL/i), { target: { value: 'RUNRPT01' } });
    fireEvent.click(screen.getByRole('button', { name: 'Load' }));

    await waitFor(() => expect(screen.getByTestId('overview-stub')).toBeTruthy());
    expect(screen.queryByText(/WCL ranking order/)).toBeNull();
    expect(document.querySelector('.compare-host')).toBeNull(); // CompareView unmounted, not just hidden
    cleanup();
  });
});
