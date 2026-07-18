import { act, cleanup, render, screen } from '@testing-library/react';
import type { Fight, ReportMeta } from '@raid/core';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('../src/api.js', () => ({
  api: {
    report: vi.fn(),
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
  window.history.replaceState(null, '', `/${CODE}`);
});

afterEach(() => {
  cleanup();
  window.history.replaceState(null, '', '/');
  vi.useRealTimers();
});

describe('live report polling', () => {
  it('revalidates an ordinary open and updates its pull list after one minute', async () => {
    reportMock.mockResolvedValueOnce(report(1, NOW - 1_000)).mockResolvedValueOnce(report(2, NOW));

    render(<App />);
    await act(async () => {
      await Promise.resolve();
      await Promise.resolve();
    });

    expect(reportMock).toHaveBeenNthCalledWith(1, CODE, {
      fresh: undefined,
      revalidate: true,
    });
    expect(screen.getByTestId('pull-count').textContent).toBe('1');

    await act(async () => {
      await vi.advanceTimersByTimeAsync(60_000);
    });

    expect(reportMock).toHaveBeenNthCalledWith(2, CODE, { revalidate: true });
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
