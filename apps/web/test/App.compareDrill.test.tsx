import { describe, it, expect, beforeEach, vi } from 'vitest';
import { render, screen, act, cleanup, fireEvent } from '@testing-library/react';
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
const nav = (url: string) => window.history.pushState(null, '', url);

beforeEach(() => {
  mockApi.mplusSeason.mockReset().mockResolvedValue(SEASON);
  mockApi.mplusCompare.mockReset().mockResolvedValue(BOARD);
  mockApi.mplusPinnedRun.mockReset().mockResolvedValue(PIN);
  mockApi.abilities.mockReset().mockResolvedValue(TAX);
  mockApi.report.mockReset().mockResolvedValue(REPORT);
  window.history.replaceState(null, '', COMPARE_URL);
});

const settle = () => act(async () => { await vi.advanceTimersByTimeAsync(500); });
const counts = () => ({ board: mockApi.mplusCompare.mock.calls.length, pin: mockApi.mplusPinnedRun.mock.calls.length, tax: mockApi.abilities.mock.calls.length });

describe('drill-in from a board row + Back restoration', () => {
  it('restores the board, pin, lane and focus with no board/pin/taxonomy refetch, across repeated cycles', async () => {
    vi.useFakeTimers();
    render(<App />);
    await settle();

    // The board (with the merged pin) is loaded, each source fetched exactly once.
    expect(screen.getByText(/WCL ranking order/)).toBeTruthy();
    expect(screen.getByTestId('row-MINE0000:9:4')).toBeTruthy(); // the pinned run merged in
    expect(counts()).toEqual({ board: 1, pin: 1, tax: 1 });

    // Isolate a lane and focus a segment (transient UI state that must survive the round-trip).
    fireEvent.click(screen.getByRole('button', { name: 'Defensive' }));
    expect(screen.getByRole('button', { name: 'Defensive' }).getAttribute('aria-pressed')).toBe('true');
    fireEvent.click(screen.getByRole('button', { name: /Tyz/ })); // expand Tyz's rail run
    fireEvent.click(screen.getByRole('button', { name: /Ick/ })); // focus its boss segment
    expect(screen.getByText(/0:00 to 2:00 elapsed/)).toBeTruthy();

    for (let cycle = 0; cycle < 3; cycle++) {
      // DRILL into Tyz's run: loads that report and opens the single-run view.
      await act(async () => { fireEvent.click(screen.getByTestId('drill-RUNRPT01:14:4')); await vi.advanceTimersByTimeAsync(1); });
      expect(mockApi.report).toHaveBeenCalledWith('RUNRPT01', expect.anything());
      expect(screen.getByTestId('encounter-stub')).toBeTruthy();
      expect(window.location.pathname).toBe('/RUNRPT01/encounter/10658/pull/14');

      // BACK to the compare board.
      await act(async () => {
        nav(COMPARE_URL);
        window.dispatchEvent(new PopStateEvent('popstate'));
        await vi.advanceTimersByTimeAsync(500);
      });

      // The board is shown again — identical, WITHOUT refetching board / pin / taxonomy.
      expect(screen.getByText(/WCL ranking order/)).toBeTruthy();
      expect(counts(), `cycle ${cycle}`).toEqual({ board: 1, pin: 1, tax: 1 });
      // Pin, lane and focus all survived the drill-in.
      expect(screen.getByTestId('row-MINE0000:9:4')).toBeTruthy();
      expect(screen.getByRole('button', { name: 'Defensive' }).getAttribute('aria-pressed')).toBe('true');
      expect(screen.getByText(/0:00 to 2:00 elapsed/)).toBeTruthy();
    }

    vi.useRealTimers();
    cleanup();
  });
});
