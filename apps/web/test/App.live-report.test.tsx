import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import type { EncounterCooldownPreview, Fight, ReportMeta } from '@raid/core';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('../src/api.js', () => ({
  api: {
    report: vi.fn(),
    pollReport: vi.fn(),
    pollOverview: vi.fn(),
    encounterCooldowns: vi.fn(),
    abilities: async () => [],
    playerSummary: () => new Promise(() => {}),
    guildReports: vi.fn(),
    lookupGuild: vi.fn(),
  },
  UNAUTHORIZED_EVENT: 'prt:unauthorized',
}));

vi.mock('../src/components/Overview.js', () => ({
  Overview: ({ report }: { report: ReportMeta }) => (
    <div data-testid="pull-count">
      {report.encounters.reduce((total, encounter) => total + encounter.pulls.length, 0)}
    </div>
  ),
}));

import { api } from '../src/api.js';
import { App } from '../src/App.js';

const CODE = 'LIVEFIXTURE00';
const NOW = Date.parse('2026-07-17T20:00:00Z');
const reportMock = vi.mocked(api.report);
const pollMock = vi.mocked(api.pollReport);
const overviewPoll = vi.mocked(api.pollOverview);

function fight(id: number): Fight {
  return {
    id,
    encounterID: 3183,
    name: 'Midnight Falls',
    kill: false,
    fightPercentage: 50,
    startTime: id * 10_000,
    endTime: id * 10_000 + 5_000,
    difficulty: 5,
    friendlyPlayers: [],
  };
}

function report(pulls: number, endTime: number, startTime = NOW - 60 * 60 * 1000): ReportMeta {
  return {
    code: CODE,
    title: 'Live raid',
    startTime,
    endTime,
    actors: [],
    abilities: [],
    encounters: [
      {
        encounterID: 3183,
        name: 'Midnight Falls',
        kind: 'raid',
        pulls: Array.from({ length: pulls }, (_, index) => fight(index + 1)),
      },
    ],
  };
}

beforeEach(() => {
  vi.useFakeTimers();
  vi.setSystemTime(NOW);
  reportMock.mockReset();
  pollMock.mockReset();
  overviewPoll.mockReset();
  vi.mocked(api.encounterCooldowns).mockReset();
  window.history.replaceState(null, '', `/${CODE}`);
});

const full = (n = 1): ReportMeta => ({
  ...report(n, NOW - 5000 + n * 1000),
  actors: [{ id: 7, name: 'Seven', type: 'Player', subType: 'Druid', spec: 'Balance' }],
});
const timeline = (meta: ReportMeta) => ({
  report: meta, encounterID: 3183, encounterName: 'Midnight Falls',
  pulls: meta.encounters[0]!.pulls.map(({ id }) => ({
    pullId: id, pullNumber: id, label: 'Pull ' + id, durationMs: 5000,
    fightPercentage: 50, kill: false, phases: [], players: [], bossUses: [],
  })),
});

async function visit(path: string) {
  await act(async () => {
    window.history.pushState(null, '', '/' + CODE + path);
    window.dispatchEvent(new PopStateEvent('popstate'));
  });
}

describe('deferred player data', () => {
  it('upgrades from the first timeline, preserves the switcher and avoids a duplicate fetch on Refresh', async () => {
    reportMock.mockResolvedValue({ ...report(1, NOW - 4000), playersDeferred: true });
    vi.mocked(api.encounterCooldowns)
      .mockResolvedValueOnce(timeline(full())).mockResolvedValueOnce(timeline(full(2)));
    await act(async () => { render(<App />); });
    await visit('/encounter/3183');
    expect(api.encounterCooldowns).toHaveBeenCalledWith(CODE, expect.anything(), expect.objectContaining({
      fresh: false, includeReport: true, onPreview: expect.any(Function),
    }));
    await act(async () => { fireEvent.click(screen.getByTitle(/Re-fetch this encounter/)); });
    expect(api.encounterCooldowns).toHaveBeenCalledTimes(2);
    await visit('');
    expect(screen.getByTestId('pull-count').textContent).toBe('2');
    await visit('/player/7');
    expect(screen.getByTitle('Switch player').querySelector('img')?.src).toContain('spell_nature_starfall');
    expect(reportMock).toHaveBeenCalledTimes(1);
  });

  it('loads a direct player link with full spec data and keeps legacy polls on the full route', async () => {
    window.history.replaceState(null, '', '/' + CODE + '/player/7');
    reportMock.mockResolvedValue(full());
    await act(async () => { render(<App />); });
    expect(reportMock).toHaveBeenCalledWith(CODE, expect.objectContaining({ overview: false }));
    expect(screen.getByTitle('Switch player').querySelector('img')?.src).toContain('spell_nature_starfall');
    expect(api.encounterCooldowns).not.toHaveBeenCalled();
    await act(async () => { await vi.advanceTimersByTimeAsync(60_000); });
    expect(reportMock).toHaveBeenNthCalledWith(2, CODE, { overview: undefined, signal: expect.any(AbortSignal) });
    expect(pollMock).not.toHaveBeenCalled();
  });

  it('opens a player summary from the preview without waiting for the timeline', async () => {
    const early: EncounterCooldownPreview = { ...timeline(full()), readyPullIds: [1] };
    early.pulls[0]!.players = [{ actorId: 7, name: 'Seven', class: 'Druid', role: 'healer', uses: [] }];
    reportMock.mockResolvedValueOnce({ ...report(1, NOW), playersDeferred: true }).mockResolvedValue(full());
    vi.mocked(api.encounterCooldowns).mockImplementationOnce(async (_code, _enc, opts) => {
      opts?.onPreview?.(early);
      return new Promise(() => {});
    });
    window.history.replaceState(null, '', '/' + CODE + '/encounter/3183');
    await act(async () => { render(<App />); });
    const before = window.history.length;
    await act(async () => { fireEvent.click(screen.getByTitle(/Seven — player summary/)); });
    expect(window.history.length).toBe(before + 1);
    expect(window.location.pathname).toBe('/' + CODE + '/player/7');
    expect(reportMock).toHaveBeenLastCalledWith(CODE, expect.objectContaining({ overview: false }));
    expect(screen.getByTitle('Switch player').querySelector('img')?.src).toContain('spell_nature_starfall');
    expect(vi.mocked(api.encounterCooldowns).mock.calls[0]?.[2]?.signal?.aborted).toBe(true);
  });

  it('discards a late Overview poll after the encounter has supplied players', async () => {
    let release!: (r: ReportMeta) => void;
    reportMock.mockResolvedValueOnce({ ...report(1, NOW - 4000), playersDeferred: true, snapshot: 'upload-1' });
    overviewPoll.mockImplementationOnce(() => new Promise((resolve) => { release = resolve; }));
    vi.mocked(api.encounterCooldowns).mockResolvedValue(timeline({ ...full(), snapshot: 'upload-1' }));
    await act(async () => { render(<App />); });
    await act(async () => { await vi.advanceTimersByTimeAsync(60_000); });
    expect(overviewPoll).toHaveBeenCalledWith(CODE, 'upload-1', expect.any(AbortSignal), false);
    await visit('/encounter/3183');
    await act(async () => { release({ ...report(2, NOW), playersDeferred: true, snapshot: 'upload-2' }); });
    await visit('/player/7');
    expect(screen.getByTitle('Switch player').querySelector('img')?.src).toContain('spell_nature_starfall');
    pollMock.mockResolvedValueOnce(null);
    await act(async () => { await vi.advanceTimersByTimeAsync(60_000); });
    expect(pollMock).toHaveBeenCalledWith(CODE, 'upload-1', expect.any(AbortSignal), false);
    expect(overviewPoll).toHaveBeenCalledTimes(1);
    expect(reportMock).toHaveBeenCalledTimes(1);
    expect(api.encounterCooldowns).toHaveBeenCalledTimes(1);
  });

  it('keeps a newer manual refresh when the initial timeline returns late', async () => {
    let release!: (result: ReturnType<typeof timeline>) => void;
    reportMock.mockResolvedValue({ ...report(1, NOW - 4000), playersDeferred: true });
    vi.mocked(api.encounterCooldowns)
      .mockImplementationOnce(() => new Promise((resolve) => { release = resolve; }))
      .mockResolvedValueOnce(timeline(full(2)));
    window.history.replaceState(null, '', '/' + CODE + '/encounter/3183');
    await act(async () => { render(<App />); });
    await act(async () => { fireEvent.click(screen.getByTitle(/Re-fetch this encounter/)); });
    await act(async () => { release(timeline(full())); });
    expect(screen.getByText('2 pulls')).toBeTruthy();
    await visit('');
    expect(screen.getByTestId('pull-count').textContent).toBe('2');
    expect(api.encounterCooldowns).toHaveBeenCalledTimes(2);
  });
});

afterEach(() => {
  cleanup();
  window.history.replaceState(null, '', '/');
  vi.useRealTimers();
});

describe('live report polling', () => {
  it('keeps the overview on a 204 and follows a corrected upload at the same end time', async () => {
    const first = { ...report(1, NOW), playersDeferred: true, snapshot: 'upload-1' };
    const corrected = { ...report(2, NOW), playersDeferred: true, snapshot: 'upload-2' };
    reportMock.mockResolvedValueOnce(first);
    overviewPoll.mockResolvedValueOnce(null).mockResolvedValueOnce(corrected).mockResolvedValueOnce(null);
    await act(async () => { render(<App />); });
    await act(async () => { await vi.advanceTimersByTimeAsync(60_000); });
    expect(screen.getByTestId('pull-count').textContent).toBe('1');
    await act(async () => { await vi.advanceTimersByTimeAsync(60_000); });
    expect(screen.getByTestId('pull-count').textContent).toBe('2');
    await act(async () => { await vi.advanceTimersByTimeAsync(60_000); });
    expect(overviewPoll.mock.calls.map(([, snapshot]) => snapshot)).toEqual(['upload-1', 'upload-1', 'upload-2']);
    expect(reportMock).toHaveBeenCalledTimes(1);
    expect(pollMock).not.toHaveBeenCalled();
  });

  it('discards a late full report poll after a manual timeline refresh', async () => {
    const first = { ...full(), snapshot: 'upload-1' };
    let release!: (meta: ReportMeta) => void;
    reportMock.mockResolvedValueOnce({ ...first, playersDeferred: true });
    pollMock.mockImplementationOnce(() => new Promise((resolve) => { release = resolve; }));
    vi.mocked(api.encounterCooldowns).mockResolvedValueOnce(timeline(first))
      .mockResolvedValueOnce(timeline({ ...full(3), snapshot: 'upload-3' }));
    window.history.replaceState(null, '', '/' + CODE + '/encounter/3183');
    await act(async () => { render(<App />); });
    await act(async () => { await vi.advanceTimersByTimeAsync(60_000); });
    await act(async () => { fireEvent.click(screen.getByTitle(/Re-fetch this encounter/)); });
    await act(async () => { release({ ...full(2), snapshot: 'upload-2' }); });
    await visit('');
    expect(screen.getByTestId('pull-count').textContent).toBe('3');
    expect(api.encounterCooldowns).toHaveBeenCalledTimes(2);
  });

  it('reloads a corrected upload at the same end time and keeps it on a 204 or identical JSON', async () => {
    const first = { ...full(), snapshot: 'upload-1' };
    const corrected = { ...full(), snapshot: 'upload-2' };
    reportMock.mockResolvedValueOnce({ ...first, playersDeferred: true });
    pollMock.mockResolvedValueOnce(corrected).mockResolvedValueOnce(null).mockResolvedValueOnce(corrected);
    vi.mocked(api.encounterCooldowns).mockResolvedValueOnce(timeline(first)).mockResolvedValue(timeline(corrected));
    window.history.replaceState(null, '', '/' + CODE + '/encounter/3183');
    await act(async () => { render(<App />); });
    await act(async () => { await vi.advanceTimersByTimeAsync(60_000); });
    expect(pollMock).toHaveBeenCalledWith(CODE, first.snapshot, expect.any(AbortSignal), false);
    expect(api.encounterCooldowns).toHaveBeenCalledTimes(2);
    await act(async () => { await vi.advanceTimersByTimeAsync(120_000); });
    const nextPoll = [CODE, corrected.snapshot, expect.any(AbortSignal), false];
    expect(pollMock.mock.calls.slice(1)).toEqual([nextPoll, nextPoll]);
    expect(api.encounterCooldowns).toHaveBeenCalledTimes(2);
    expect(reportMock).toHaveBeenCalledTimes(1);
  });

  it('revalidates an ordinary open and updates its pull list after one minute', async () => {
    reportMock.mockResolvedValueOnce({ ...report(1, NOW - 1_000), playersDeferred: true })
      .mockResolvedValueOnce({ ...report(2, NOW), playersDeferred: true });

    render(<App />);
    await act(async () => {
      await Promise.resolve();
      await Promise.resolve();
    });

    expect(reportMock).toHaveBeenNthCalledWith(1, CODE, {
      fresh: undefined,
      overview: true,
    });
    expect(screen.getByTestId('pull-count').textContent).toBe('1');

    await act(async () => {
      await vi.advanceTimersByTimeAsync(60_000);
    });

    expect(reportMock).toHaveBeenNthCalledWith(2, CODE, { overview: true, signal: expect.any(AbortSignal) });
    expect(screen.getByTestId('pull-count').textContent).toBe('2');
  });

  it('does not poll a completed session older than 24 hours', async () => {
    reportMock.mockResolvedValue(report(1, NOW - 2 * 24 * 60 * 60 * 1000, NOW - 2 * 24 * 60 * 60 * 1000));

    render(<App />);
    await act(async () => {
      await Promise.resolve();
      await Promise.resolve();
      await vi.advanceTimersByTimeAsync(2 * 60_000);
    });

    expect(reportMock).toHaveBeenCalledTimes(1);
  });
});
