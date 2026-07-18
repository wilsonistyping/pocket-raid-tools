import { describe, it, expect, beforeEach, vi } from 'vitest';
import { render, screen, act, cleanup, fireEvent } from '@testing-library/react';
import type { CompareBoard, CompareEntry, MplusSeasonInfo } from '@raid/core';
import type { OwnRun, OwnRunPlayer } from '../src/api.js';

// Mock the api module CompareView imports; both resolve to src/api.ts, so the component gets these.
vi.mock('../src/api.js', () => ({
  api: {
    mplusSeason: vi.fn(), mplusCompare: vi.fn(), mplusPinnedRun: vi.fn(), abilities: vi.fn(),
    mplusOwnRuns: vi.fn(), mplusOwnRunPlayers: vi.fn(),
  },
}));

// A DemonHunter kit so the lane filter appears (it is kit-derived, not observed).
const TAX = [
  { id: 191427, name: 'Metamorphosis', category: 'major_dps', class: 'DemonHunter', spec: 'Havoc', icon: 'a' },
  { id: 198589, name: 'Blur', category: 'defensive_personal', class: 'DemonHunter', icon: 'b' },
];

import { api } from '../src/api.js';
import { CompareView, OwnRunEntry } from '../src/components/CompareView.js';
import type { CompareRoute } from '../src/format.js';

const mockApi = api as unknown as {
  mplusSeason: ReturnType<typeof vi.fn>;
  mplusCompare: ReturnType<typeof vi.fn>;
  mplusPinnedRun: ReturnType<typeof vi.fn>;
  abilities: ReturnType<typeof vi.fn>;
  mplusOwnRuns: ReturnType<typeof vi.fn>;
  mplusOwnRunPlayers: ReturnType<typeof vi.fn>;
};

/** A valid pinned own-run CompareEntry (source.kind 'pinned' — no rank/amount). */
const pinnedEntry = (name: string): CompareEntry => ({
  rowId: 'RPT:14:4',
  source: { kind: 'pinned' },
  run: { code: 'RPT', fightID: 14, dungeon: { encounterID: 10658, name: 'Pit of Saron' }, keystone: { level: 20, affixes: [], result: 'timed' }, segments: [], durationMs: 1 },
  player: { actorId: 4, name, uses: [] },
});

const SEASON: MplusSeasonInfo = {
  zoneId: 47,
  name: 'Mythic+ Season 1',
  difficultyId: 10,
  dungeons: [{ encounterID: 10658, name: 'Pit of Saron' }],
  classes: [{ id: 12, name: 'Demon Hunter', slug: 'DemonHunter', specs: [{ id: 1, name: 'Havoc', slug: 'Havoc' }] }],
};

const board = (n: number): CompareBoard => ({
  dungeon: { encounterID: 10658, name: 'Pit of Saron' },
  class: 'DemonHunter',
  spec: 'Havoc',
  metric: 'dps',
  season: { zoneId: 47, name: 'Mythic+ Season 1', difficultyId: 10 },
  entries: Array.from({ length: n }, (_, i) => ({
    rowId: `C${i}:14:4`,
    source: { kind: 'ranked', ranking: { code: `C${i}`, fightID: 14, rank: i + 1, keyLevel: 23, character: { name: `P${i}`, class: 'DemonHunter', spec: 'Havoc' }, amount: 1000, metric: 'dps' } },
    run: { code: `C${i}`, fightID: 14, dungeon: { encounterID: 10658, name: 'Pit of Saron' }, keystone: { level: 23, affixes: [], result: 'timed' }, segments: [], durationMs: 1 },
    player: { actorId: 4, name: `P${i}`, uses: [] },
  })),
  scan: { loaded: n, skipped: [], rowsScanned: 100, candidatesResolved: n, predictedPointsSpent: 25, hasMorePages: true, stoppedBy: 'satisfied' },
});


const COMPLETE: CompareRoute = { dungeon: 10658, className: 'DemonHunter', specName: 'Havoc', metric: 'dps' };
const flush = () => act(async () => { await Promise.resolve(); });

beforeEach(() => {
  vi.useRealTimers();
  mockApi.mplusSeason.mockReset().mockResolvedValue(SEASON);
  mockApi.mplusCompare.mockReset().mockResolvedValue(board(10));
  mockApi.mplusPinnedRun.mockReset().mockResolvedValue(pinnedEntry('Me'));
  mockApi.abilities.mockReset().mockResolvedValue(TAX);
  mockApi.mplusOwnRuns.mockReset();
  mockApi.mplusOwnRunPlayers.mockReset();
});

describe('CompareView is controlled by the route prop', () => {
  it('renders the pickers from the seeded route selection', async () => {
    render(<CompareView route={COMPLETE} onRoute={() => {}} />);
    await flush();
    expect((screen.getByRole('combobox', { name: /dungeon/i }) as HTMLSelectElement).value).toBe('10658');
    expect((screen.getByRole('combobox', { name: /class/i }) as HTMLSelectElement).value).toBe('DemonHunter');
    expect((screen.getByRole('combobox', { name: /spec/i }) as HTMLSelectElement).value).toBe('Havoc');
    cleanup();
  });

  it('replays a route change (back/forward): the board reloads for the new selection', async () => {
    vi.useFakeTimers();
    const { rerender } = render(<CompareView route={{}} onRoute={() => {}} />);
    await act(async () => { await mockApi.mplusSeason.mock.results[0]!.value; });
    expect(mockApi.mplusCompare).not.toHaveBeenCalled(); // incomplete: no load

    rerender(<CompareView route={COMPLETE} onRoute={() => {}} />);
    await act(async () => { await vi.advanceTimersByTimeAsync(400); });
    expect(mockApi.mplusCompare).toHaveBeenCalledTimes(1); // the prop change drove the load
    vi.useRealTimers();
    cleanup();
  });

  it('honors n from the route and sends it explicitly (so the limiter charge matches)', async () => {
    vi.useFakeTimers();
    render(<CompareView route={{ ...COMPLETE, n: 25 }} onRoute={() => {}} />);
    await act(async () => { await vi.advanceTimersByTimeAsync(400); });
    expect(mockApi.mplusCompare).toHaveBeenCalledWith(expect.objectContaining({ n: 25 }), expect.anything());
    vi.useRealTimers();
    cleanup();
  });

  it('preserves pin through a picker change rather than erasing it', async () => {
    const onRoute = vi.fn();
    render(<CompareView route={{ ...COMPLETE, pin: 'X:1:2' }} onRoute={onRoute} />);
    await flush();
    fireEvent.click(screen.getByRole('button', { name: 'HPS' }));
    expect(onRoute).toHaveBeenCalledWith(expect.objectContaining({ metric: 'hps', pin: 'X:1:2' }), 'replace');
    cleanup();
  });
});

describe('the sequence guard protects complete -> incomplete', () => {
  it('a late board response cannot restore a board after the spec is cleared', async () => {
    vi.useFakeTimers();
    let release!: (b: CompareBoard) => void;
    mockApi.mplusCompare.mockReturnValueOnce(new Promise<CompareBoard>((r) => (release = r)));

    // Same CompareView instance throughout (rerender with a changed route prop), so the monotonic
    // guard is genuinely exercised rather than reset by a remount.
    const { rerender } = render(<CompareView route={COMPLETE} onRoute={() => {}} />);
    await act(async () => { await vi.advanceTimersByTimeAsync(400); }); // debounce -> fetch starts, pending
    expect(mockApi.mplusCompare).toHaveBeenCalledTimes(1);

    // Clear the spec while the board is in flight. This must invalidate the pending response.
    rerender(<CompareView route={{ ...COMPLETE, specName: undefined }} onRoute={() => {}} />);
    await act(async () => { await vi.advanceTimersByTimeAsync(400); });

    // The stale response arrives now — it must NOT render a board.
    await act(async () => { release(board(10)); await Promise.resolve(); });
    expect(screen.queryByText(/loaded ·/)).toBeNull();
    expect(screen.getByText(/pick a dungeon, class, and spec/i)).toBeTruthy();
    vi.useRealTimers();
    cleanup();
  });
});

describe('the isolated lane persists across an async board reload (owned by CompareView)', () => {
  it('keeps the lane isolated when the board is replaced by a metric change', async () => {
    vi.useFakeTimers();
    const { rerender } = render(<CompareView route={COMPLETE} onRoute={() => {}} />);
    await act(async () => { await vi.advanceTimersByTimeAsync(400); }); // season + taxonomy + board

    // Isolate Defensive (from the kit).
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Defensive' })); });
    expect(screen.getByRole('button', { name: 'Defensive' }).getAttribute('aria-pressed')).toBe('true');

    // Change the metric: this replaces the board asynchronously (loading unmounts the rows, then a
    // fresh board mounts). If the lane state lived in the unmounted rows, it would reset here.
    mockApi.mplusCompare.mockResolvedValue({ ...board(10), metric: 'hps' });
    rerender(<CompareView route={{ ...COMPLETE, metric: 'hps' }} onRoute={() => {}} />);
    await act(async () => { await vi.advanceTimersByTimeAsync(400); });

    // The isolate survived the board replacement.
    expect(screen.getByRole('button', { name: 'Defensive' }).getAttribute('aria-pressed')).toBe('true');
    expect(screen.getByRole('button', { name: 'All' }).getAttribute('aria-pressed')).toBe('false');
    vi.useRealTimers();
    cleanup();
  });
});

describe('the taxonomy lifecycle is owned by CompareView (loading / failure / retry)', () => {
  it('shows loading, surfaces a failure, and retry re-requests then restores the lane controls', async () => {
    // The compareRows unit test only proves the child fires onRetryTaxonomy. This drives the real
    // owner: a rejected first request must show the failure note (board still usable), Retry must
    // make a SECOND api.abilities() call (the nonce dependency), and resolving it must restore the
    // lane buttons. Removing the nonce dep or the retry wiring fails HERE.
    vi.useFakeTimers();
    let rejectFirst!: (e: unknown) => void;
    let resolveSecond!: (t: unknown) => void;
    mockApi.abilities
      .mockReset()
      .mockReturnValueOnce(new Promise((_res, rej) => { rejectFirst = rej; }))
      .mockReturnValueOnce(new Promise((res) => { resolveSecond = res; }));

    render(<CompareView route={COMPLETE} onRoute={() => {}} />);
    // Board loads (debounce) while the first taxonomy request is still pending -> a loading note,
    // NOT an empty kit (no lane buttons yet).
    await act(async () => { await vi.advanceTimersByTimeAsync(400); });
    expect(screen.getByText(/loading cooldown filters/i)).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'All' })).toBeNull();

    // First request FAILS: the note becomes the retry state, but the board stays visible.
    await act(async () => { rejectFirst(new Error('boom')); await Promise.resolve(); });
    expect(screen.getByText(/cooldown filters unavailable/i)).toBeTruthy();
    expect(screen.queryByText(/loading cooldown filters/i)).toBeNull();
    expect(screen.getByText(/WCL ranking order/)).toBeTruthy(); // board not blanked
    expect(mockApi.abilities).toHaveBeenCalledTimes(1);

    // Retry: the owner increments the nonce, driving a SECOND request and returning to loading.
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: /retry/i })); });
    expect(mockApi.abilities).toHaveBeenCalledTimes(2);
    expect(screen.getByText(/loading cooldown filters/i)).toBeTruthy();
    expect(screen.queryByText(/cooldown filters unavailable/i)).toBeNull();

    // Resolve the second request with a kit: notes clear and the lane controls appear.
    await act(async () => { resolveSecond(TAX); await Promise.resolve(); });
    expect(screen.queryByText(/loading cooldown filters/i)).toBeNull();
    expect(screen.queryByText(/cooldown filters unavailable/i)).toBeNull();
    expect(screen.getByRole('button', { name: 'All' })).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Defensive' })).toBeTruthy();
    vi.useRealTimers();
    cleanup();
  });
});

describe('the pinned own-run merges into the ranked board (§6)', () => {
  it('fetches the pin for the current selection and shows it at the top of the board', async () => {
    vi.useFakeTimers();
    render(<CompareView route={{ ...COMPLETE, pin: 'RPT:14:4' }} onRoute={() => {}} />);
    await act(async () => { await vi.advanceTimersByTimeAsync(400); });

    // Called with the PARSED pin plus the current selection (the server validates dungeon + spec).
    expect(mockApi.mplusPinnedRun).toHaveBeenCalledWith(
      expect.objectContaining({ code: 'RPT', fightID: 14, actorId: 4, dungeon: 10658, className: 'DemonHunter', specName: 'Havoc' }),
      expect.anything(),
    );
    // The pinned player renders, merged into the ranked board.
    expect(screen.getByText('Me')).toBeTruthy();
    vi.useRealTimers();
    cleanup();
  });

  it('does not fetch a pin while the selection is incomplete (server could not validate it)', async () => {
    vi.useFakeTimers();
    render(<CompareView route={{ dungeon: 10658, pin: 'RPT:14:4' }} onRoute={() => {}} />);
    await act(async () => { await vi.advanceTimersByTimeAsync(400); });
    expect(mockApi.mplusPinnedRun).not.toHaveBeenCalled();
    vi.useRealTimers();
    cleanup();
  });

  it('surfaces a pin failure nonfatally (ranked board still shows) and Remove clears the pin', async () => {
    vi.useFakeTimers();
    const onRoute = vi.fn();
    mockApi.mplusPinnedRun.mockRejectedValue(new Error('played Vengeance, not Havoc'));
    render(<CompareView route={{ ...COMPLETE, pin: 'RPT:14:4' }} onRoute={onRoute} />);
    await act(async () => { await vi.advanceTimersByTimeAsync(400); });

    expect(screen.getByText(/pinned run unavailable/i)).toBeTruthy();
    expect(screen.getByText('P0')).toBeTruthy(); // the ranked board is unaffected

    fireEvent.click(screen.getByRole('button', { name: /remove/i }));
    expect(onRoute).toHaveBeenCalledWith(expect.objectContaining({ pin: undefined }), 'replace');
    vi.useRealTimers();
    cleanup();
  });

  it('ignores a stale pin response after the spec changed (monotonic guard)', async () => {
    vi.useFakeTimers();
    let release!: (e: CompareEntry) => void;
    mockApi.mplusPinnedRun.mockReturnValueOnce(new Promise<CompareEntry>((r) => (release = r)));

    const { rerender } = render(<CompareView route={{ ...COMPLETE, pin: 'RPT:14:4' }} onRoute={() => {}} />);
    await act(async () => { await vi.advanceTimersByTimeAsync(400); }); // pin fetch in flight

    // Change the spec: the pin must re-validate; the in-flight response is now stale.
    mockApi.mplusPinnedRun.mockResolvedValue(pinnedEntry('Me'));
    rerender(<CompareView route={{ ...COMPLETE, specName: 'Vengeance', pin: 'RPT:14:4' }} onRoute={() => {}} />);
    await act(async () => { await vi.advanceTimersByTimeAsync(400); });

    // The stale response resolves now with a DIFFERENT name; it must not overwrite the fresh one.
    await act(async () => { release(pinnedEntry('Stale')); await Promise.resolve(); });
    expect(screen.queryByText('Stale')).toBeNull();
    vi.useRealTimers();
    cleanup();
  });
});

describe('own-run entry: the two-stage pin selection (§9c)', () => {
  const OWN_RUNS: OwnRun[] = [
    { fightID: 14, dungeon: { encounterID: 10658, name: 'Pit of Saron' }, keyLevel: 22, durationMs: 1_700_000, startTime: 1_783_000_000_000 },
    { fightID: 20, dungeon: { encounterID: 99999, name: 'Other Dungeon' }, keyLevel: 20, durationMs: 1, startTime: 1 }, // different dungeon
  ];
  const PLAYERS: OwnRunPlayer[] = [
    { actorId: 4, name: 'Meself', class: 'DemonHunter', spec: 'Havoc' },
    { actorId: 5, name: 'Healer', class: 'Priest', spec: 'Discipline' },
  ];
  const base = { dungeon: 10658, dungeonName: 'Pit of Saron', className: 'DemonHunter', specName: 'Havoc' } as const;

  it('paste → pick run (filtered to the dungeon) → pick a matching player sets the pin; off-spec disabled', async () => {
    mockApi.mplusOwnRuns.mockResolvedValue(OWN_RUNS);
    mockApi.mplusOwnRunPlayers.mockResolvedValue(PLAYERS);
    const onPin = vi.fn();
    render(<OwnRunEntry {...base} pinned={false} onPin={onPin} />);

    fireEvent.click(screen.getByRole('button', { name: /add your own run/i }));
    fireEvent.change(screen.getByLabelText(/report url or code/i), {
      target: { value: 'https://www.warcraftlogs.com/reports/RPTcode1234' },
    });
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: /find runs/i })); await Promise.resolve(); });

    expect(mockApi.mplusOwnRuns).toHaveBeenCalledWith('RPTcode1234', expect.anything());
    // Only the selected dungeon's run is offered; the other dungeon is filtered out.
    expect(screen.getByRole('button', { name: /Pit of Saron/ })).toBeTruthy();
    expect(screen.queryByRole('button', { name: /Other Dungeon/ })).toBeNull();

    await act(async () => { fireEvent.click(screen.getByRole('button', { name: /Pit of Saron/ })); await Promise.resolve(); });
    expect(mockApi.mplusOwnRunPlayers).toHaveBeenCalledWith('RPTcode1234', 14, expect.anything());

    // The off-spec candidate is shown but not pinnable; the matching one pins with a parsed ref.
    expect((screen.getByRole('button', { name: /Healer/ }) as HTMLButtonElement).disabled).toBe(true);
    fireEvent.click(screen.getByRole('button', { name: /Meself/ }));
    expect(onPin).toHaveBeenCalledWith({ code: 'RPTcode1234', fightID: 14, actorId: 4 });
  });

  it('#fight= preselects the run and auto-advances to its players', async () => {
    mockApi.mplusOwnRuns.mockResolvedValue(OWN_RUNS);
    mockApi.mplusOwnRunPlayers.mockResolvedValue(PLAYERS);
    render(<OwnRunEntry {...base} pinned={false} onPin={vi.fn()} />);
    fireEvent.click(screen.getByRole('button', { name: /add your own run/i }));
    fireEvent.change(screen.getByLabelText(/report url or code/i), {
      target: { value: 'https://www.warcraftlogs.com/reports/RPTcode1234#fight=14' },
    });
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: /find runs/i }));
      await Promise.resolve();
      await Promise.resolve();
    });
    // Players fetched for fight 14 without a manual run click.
    expect(mockApi.mplusOwnRunPlayers).toHaveBeenCalledWith('RPTcode1234', 14, expect.anything());
    expect(screen.getByRole('button', { name: /Meself/ })).toBeTruthy();
  });

  it('a stage-2 failure offers Retry, which re-fetches the SAME run (nonce, not reselection)', async () => {
    mockApi.mplusOwnRuns.mockResolvedValue(OWN_RUNS);
    mockApi.mplusOwnRunPlayers.mockRejectedValueOnce(new Error('boom')).mockResolvedValueOnce(PLAYERS);
    render(<OwnRunEntry {...base} pinned={false} onPin={vi.fn()} />);
    fireEvent.click(screen.getByRole('button', { name: /add your own run/i }));
    fireEvent.change(screen.getByLabelText(/report url or code/i), { target: { value: 'RPTcode1234' } });
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: /find runs/i })); await Promise.resolve(); });
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: /Pit of Saron/ })); await Promise.resolve(); });

    // First attempt failed; the list is not shown, but a retry is offered.
    expect(screen.getByText(/could not load players/i)).toBeTruthy();
    expect(mockApi.mplusOwnRunPlayers).toHaveBeenCalledTimes(1);
    expect(screen.queryByRole('button', { name: /Meself/ })).toBeNull();

    // Retry re-fetches the SAME run without reselecting it, and the list recovers.
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: /try again/i })); await Promise.resolve(); });
    expect(mockApi.mplusOwnRunPlayers).toHaveBeenCalledTimes(2);
    expect(mockApi.mplusOwnRunPlayers).toHaveBeenLastCalledWith('RPTcode1234', 14, expect.anything());
    expect(screen.getByRole('button', { name: /Meself/ })).toBeTruthy();
  });

  it('aborts a pending STAGE-2 request when the fight changes; its late result cannot replace the newer one', async () => {
    // Two runs of the SAME dungeon, so the fight can be switched while stage 2 is in flight.
    const RUNS_2: OwnRun[] = [
      { fightID: 14, dungeon: { encounterID: 10658, name: 'Pit of Saron' }, keyLevel: 22, durationMs: 1, startTime: 2 },
      { fightID: 15, dungeon: { encounterID: 10658, name: 'Pit of Saron' }, keyLevel: 20, durationMs: 1, startTime: 1 },
    ];
    mockApi.mplusOwnRuns.mockResolvedValue(RUNS_2);
    let releaseFight14!: (p: OwnRunPlayer[]) => void;
    mockApi.mplusOwnRunPlayers
      .mockReturnValueOnce(new Promise<OwnRunPlayer[]>((r) => (releaseFight14 = r))) // fight 14: stays pending
      .mockResolvedValueOnce([{ actorId: 9, name: 'FreshPlayer', class: 'DemonHunter', spec: 'Havoc' }]); // fight 15

    render(<OwnRunEntry {...base} pinned={false} onPin={vi.fn()} />);
    fireEvent.click(screen.getByRole('button', { name: /add your own run/i }));
    fireEvent.change(screen.getByLabelText(/report url or code/i), { target: { value: 'RPTcode1234' } });
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: /find runs/i })); await Promise.resolve(); });

    // Select fight 14 -> stage 2 starts and stays pending; capture its signal.
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: /\+22 Pit of Saron/ })); await Promise.resolve(); });
    const fight14Signal = mockApi.mplusOwnRunPlayers.mock.calls[0]![2] as AbortSignal;
    expect(fight14Signal.aborted).toBe(false); // in flight

    // Switch to fight 15: the superseded fight-14 request MUST abort (removing ac.abort() fails here).
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: /\+20 Pit of Saron/ })); await Promise.resolve(); });
    expect(fight14Signal.aborted).toBe(true);
    expect(mockApi.mplusOwnRunPlayers).toHaveBeenLastCalledWith('RPTcode1234', 15, expect.anything());
    expect(screen.getByRole('button', { name: /FreshPlayer/ })).toBeTruthy();

    // The stale fight-14 response arrives now — it must NOT overwrite the fight-15 list.
    await act(async () => { releaseFight14([{ actorId: 1, name: 'StalePlayer', class: 'DemonHunter', spec: 'Havoc' }]); await Promise.resolve(); });
    expect(screen.queryByRole('button', { name: /StalePlayer/ })).toBeNull();
    expect(screen.getByRole('button', { name: /FreshPlayer/ })).toBeTruthy();
  });

  it('passes an abort signal that fires on unmount (so the server stops its work)', async () => {
    let release!: (r: OwnRun[]) => void;
    mockApi.mplusOwnRuns.mockReturnValueOnce(new Promise<OwnRun[]>((r) => (release = r)));
    const { unmount } = render(<OwnRunEntry {...base} pinned={false} onPin={vi.fn()} />);
    fireEvent.click(screen.getByRole('button', { name: /add your own run/i }));
    fireEvent.change(screen.getByLabelText(/report url or code/i), { target: { value: 'RPTcode1234' } });
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: /find runs/i })); await Promise.resolve(); });

    const signal = mockApi.mplusOwnRuns.mock.calls[0]![1] as AbortSignal;
    expect(signal).toBeInstanceOf(AbortSignal);
    expect(signal.aborted).toBe(false); // in flight

    unmount();
    expect(signal.aborted).toBe(true); // unmount aborts the client call -> server request gate stops
    release([]); // releasing the orphan must not throw
  });

  it('says "no <dungeon> runs" when the report has none of the selected dungeon', async () => {
    mockApi.mplusOwnRuns.mockResolvedValue([OWN_RUNS[1]!]); // only the other dungeon
    render(<OwnRunEntry {...base} pinned={false} onPin={vi.fn()} />);
    fireEvent.click(screen.getByRole('button', { name: /add your own run/i }));
    fireEvent.change(screen.getByLabelText(/report url or code/i), { target: { value: 'RPTcode1234' } });
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: /find runs/i })); await Promise.resolve(); });
    expect(screen.getByText(/No Pit of Saron runs in that log/i)).toBeTruthy();
  });

  it('shows the pinned state with Remove (not the flow) when a pin is active', () => {
    const onPin = vi.fn();
    render(<OwnRunEntry {...base} pinned onPin={onPin} />);
    expect(screen.getByText(/your run is pinned/i)).toBeTruthy();
    expect(screen.queryByRole('button', { name: /add your own run/i })).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: /remove/i }));
    expect(onPin).toHaveBeenCalledWith(null);
  });
});

describe('the picker debounce', () => {
  it('collapses rapid selection changes into a single board load', async () => {
    vi.useFakeTimers();
    const { rerender } = render(<CompareView route={COMPLETE} onRoute={() => {}} />);
    // Three quick changes within the debounce window.
    rerender(<CompareView route={{ ...COMPLETE, metric: 'hps' }} onRoute={() => {}} />);
    await act(async () => { await vi.advanceTimersByTimeAsync(100); });
    rerender(<CompareView route={{ ...COMPLETE, metric: 'dps' }} onRoute={() => {}} />);
    await act(async () => { await vi.advanceTimersByTimeAsync(100); });
    rerender(<CompareView route={{ ...COMPLETE, metric: 'hps' }} onRoute={() => {}} />);
    await act(async () => { await vi.advanceTimersByTimeAsync(400); });

    expect(mockApi.mplusCompare).toHaveBeenCalledTimes(1); // one load, not three
    vi.useRealTimers();
    cleanup();
  });
});

