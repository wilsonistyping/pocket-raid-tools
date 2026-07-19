import { describe, it, expect, beforeEach, vi } from 'vitest';
import { render, screen, act, cleanup, fireEvent, waitFor } from '@testing-library/react';

/**
 * The PHONE-tier Keystone Compare action (App.tsx report-tools sheet) is a SEPARATE handler from the
 * desktop nav button, so the desktop test does not protect it: reverting only the phone line to a bare
 * openCompare() leaves the desktop suite green while mobile users lose the preserved board. This drives
 * the phone path: drill in, open the "⋯" sheet, tap Keystone Compare, and assert the board, pin, lane,
 * focus and one-fetch counts all survive.
 */

// Force the PHONE tier: match the max-width + coarse-pointer queries. Set before any render so
// responsive.ts's first useMedia() read (and its module-level MQL cache) sees phone.
window.matchMedia = ((query: string) => ({
  matches: /max-width|hover: none|pointer: coarse/.test(query),
  media: query, onchange: null,
  addEventListener: () => {}, removeEventListener: () => {},
  addListener: () => {}, removeListener: () => {}, dispatchEvent: () => false,
})) as unknown as typeof window.matchMedia;

vi.mock('../src/components/EncounterView.js', () => ({
  EncounterView: (props: { encounterID: number }) => <div data-testid="encounter-stub">encounter {props.encounterID}</div>,
}));
vi.mock('../src/components/Timeline.js', () => ({
  Timeline: (props: { rows: Array<{ id: string; onLabelClick?: () => void }> }) => (
    <div data-testid="timeline">
      {props.rows.map((r) => (
        <div key={r.id} data-testid={`row-${r.id}`}>
          {r.onLabelClick && <button data-testid={`drill-${r.id}`} onClick={r.onLabelClick}>drill</button>}
        </div>
      ))}
    </div>
  ),
}));
vi.mock('../src/api.js', () => ({
  api: {
    mplusSeason: vi.fn(), mplusCompare: vi.fn(), mplusPinnedRun: vi.fn(), abilities: vi.fn(), report: vi.fn(),
    mplusOwnRuns: vi.fn(), mplusOwnRunPlayers: vi.fn(), guildReports: vi.fn(), lookupGuild: vi.fn(),
  },
  UNAUTHORIZED_EVENT: 'prt:unauthorized',
}));

import { api } from '../src/api.js';
import { App } from '../src/App.js';
import { SEASON, TAX, BOARD, PIN, REPORT, COMPARE_URL } from './compareDrillFixtures.js';

const mockApi = api as unknown as Record<'mplusSeason' | 'mplusCompare' | 'mplusPinnedRun' | 'abilities' | 'report', ReturnType<typeof vi.fn>>;
const counts = () => ({ board: mockApi.mplusCompare.mock.calls.length, pin: mockApi.mplusPinnedRun.mock.calls.length, tax: mockApi.abilities.mock.calls.length });
const boardReady = () => waitFor(() => expect(screen.getByText(/WCL ranking order/)).toBeTruthy(), { timeout: 3000 });
const laneOn = () => screen.getByRole('button', { name: 'Defensive' }).getAttribute('aria-pressed') === 'true';
const focusShown = () => screen.queryByText(/0:00 to 2:00 elapsed/) != null;
const pinShown = () => screen.queryByTestId('row-MINE0000:9:4') != null;

beforeEach(() => {
  mockApi.mplusSeason.mockReset().mockResolvedValue(SEASON);
  mockApi.mplusCompare.mockReset().mockResolvedValue(BOARD);
  mockApi.mplusPinnedRun.mockReset().mockResolvedValue(PIN);
  mockApi.abilities.mockReset().mockResolvedValue(TAX);
  mockApi.report.mockReset().mockResolvedValue(REPORT);
  window.history.replaceState(null, '', COMPARE_URL);
});

describe('phone: the report-tools sheet reopens the preserved board (§6)', () => {
  it('drill in, open ⋯ sheet, tap Keystone Compare — route, pin, lane, focus and one-fetch counts survive', async () => {
    render(<App />);
    await boardReady();
    // Sanity: we really are on the phone tier (the ⋯ sheet trigger exists; the desktop nav does not).
    expect(screen.getByRole('button', { name: 'Report tools' })).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Compare' })).toBeNull();
    expect(counts()).toEqual({ board: 1, pin: 1, tax: 1 });

    // Isolate a lane + focus a segment.
    fireEvent.click(screen.getByRole('button', { name: 'Defensive' }));
    fireEvent.click(screen.getByRole('button', { name: /Tyz/ }));
    fireEvent.click(screen.getByRole('button', { name: /Ick/ }));
    expect(laneOn()).toBe(true);
    expect(focusShown()).toBe(true);

    // Drill into the run.
    fireEvent.click(screen.getByTestId('drill-RUNRPT01:14:4'));
    await waitFor(() => expect(screen.getByTestId('encounter-stub')).toBeTruthy());

    // Phone path back to compare: open the ⋯ sheet, tap Keystone Compare (the mobile equivalent of the
    // desktop Compare nav). It must reopen the PRESERVED route, not a bare {}.
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Report tools' })); });
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: /Keystone Compare/i })); });
    await boardReady();

    expect(counts()).toEqual({ board: 1, pin: 1, tax: 1 }); // no refetch
    expect(pinShown()).toBe(true);
    expect(laneOn()).toBe(true);
    expect(focusShown()).toBe(true);
    expect(decodeURIComponent(window.location.search)).toContain('pin=MINE0000:9:4');
    cleanup();
  });
});
