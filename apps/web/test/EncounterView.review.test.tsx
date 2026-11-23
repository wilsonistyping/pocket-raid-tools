import { act, cleanup, fireEvent, render, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { EncounterCooldownTimeline, ReportMeta, ReviewIndex, ReviewMark, ReviewWindow } from '@raid/core';
import { ULATEK_REVIEW } from '@raid/core';

// The review flag is read at render time, so a getter over this state flips it per test.
const flags = vi.hoisted(() => ({ review: true }));
vi.mock('../src/flags.js', () => ({
  SHOW_MPLUS: true,
  get SHOW_REVIEW() {
    return flags.review;
  },
}));

vi.mock('../src/api.js', () => ({
  api: {
    encounterCooldowns: vi.fn(),
    abilities: vi.fn(),
    reviewIndex: vi.fn(),
    reviewWindow: vi.fn(),
  },
  UNAUTHORIZED_EVENT: 'prt:unauthorized',
}));

import { api } from '../src/api.js';
import { EncounterView } from '../src/components/EncounterView.js';

// SYNTHETIC fixture: one Mythic Ula'tek pull with no players. Only the section list is under test.
const REPORT: ReportMeta = {
  code: 'SYNTHREVIEW0',
  title: 'Synthetic',
  startTime: 0,
  endTime: 300_000,
  actors: [],
  abilities: [],
  encounters: [
    {
      encounterID: 3492,
      difficulty: 5,
      name: "Ula'tek",
      kind: 'raid',
      pulls: [
        {
          id: 1, encounterID: 3492, name: "Ula'tek", kill: false, fightPercentage: 80,
          startTime: 0, endTime: 200_000, difficulty: 5, friendlyPlayers: [],
        },
      ],
    },
  ],
};
const TIMELINE: EncounterCooldownTimeline = {
  encounterID: 3492,
  encounterName: "Ula'tek",
  pulls: [
    {
      pullId: 1, pullNumber: 1, label: 'Pull 1', kill: false, fightPercentage: 80, durationMs: 200_000,
      phases: [], players: [], bossUses: [],
    },
  ],
};
const INDEX: ReviewIndex = { encounterID: 3492, tools: ['waves'], pulls: [] };

const notFound = () => Promise.reject(new Error('not found'));

async function renderEncounter(encounter = { encounterID: 3492, difficulty: 5 }) {
  render(<EncounterView report={REPORT} encounter={encounter} onSelectEncounter={vi.fn()} />);
  await act(async () => {
    for (let i = 0; i < 5; i++) await Promise.resolve();
  });
}
const tabs = () => [...document.querySelectorAll('.ctx-tabs button')].map((b) => b.textContent);

beforeEach(() => {
  flags.review = true;
  vi.mocked(api.encounterCooldowns).mockResolvedValue(TIMELINE);
  vi.mocked(api.abilities).mockResolvedValue([]);
  vi.mocked(api.reviewIndex).mockReset();
  vi.mocked(api.reviewWindow).mockReset();
});
afterEach(cleanup);

describe('Review section listing', () => {
  it('is listed once the review index loads', async () => {
    vi.mocked(api.reviewIndex).mockResolvedValue(INDEX);
    await renderEncounter();
    expect(api.reviewIndex).toHaveBeenCalledTimes(1);
    expect(tabs()).toContain('Review');
  });

  it('is hidden, with no error text, when the index 404s', async () => {
    vi.mocked(api.reviewIndex).mockImplementation(notFound);
    await renderEncounter();
    expect(api.reviewIndex).toHaveBeenCalledTimes(1);
    expect(tabs()).not.toContain('Review');
    expect(document.body.textContent).not.toContain('not found');
  });

  it('is hidden, and never asks the server, with the flag off', async () => {
    flags.review = false;
    vi.mocked(api.reviewIndex).mockResolvedValue(INDEX);
    await renderEncounter();
    expect(api.reviewIndex).not.toHaveBeenCalled();
    expect(tabs()).not.toContain('Review');
  });

  it('never asks the server for an encounter or difficulty without review tools', async () => {
    vi.mocked(api.reviewIndex).mockResolvedValue(INDEX);
    await renderEncounter({ encounterID: 3492, difficulty: 4 });
    expect(api.reviewIndex).not.toHaveBeenCalled();
    expect(tabs()).not.toContain('Review');
  });
});

describe('Review window fetch', () => {
  // SYNTHETIC: one pull that reaches the window (four wave casts, then bursts 4 to 6).
  const [BOSS_WAVE, TAIL_WAVE] = ULATEK_REVIEW.anchors.waveCasts as [number, number];
  const emitter = (t: number, x: number): ReviewMark => ({
    kind: 'emitterCast', t, abilityId: ULATEK_REVIEW.anchors.emitterCast, x, y: 1550, heading: Math.PI,
  });
  const bursts = [4, 5, 6].map((index, i) => ({
    index, t: 115_000 + i * 8_000, layout: 'B', casts: [emitter(115_000 + i * 8_000, 50)],
  }));
  const index: ReviewIndex = {
    encounterID: 3492,
    tools: ['waves'],
    pulls: [
      {
        pullId: 1, kill: false, durationMs: 200_000, complete: true, phases: [], eggLosses: [],
        anchors: [56_000, 56_000, 113_000, 113_000].map((t, i) => ({
          kind: i % 2 ? 'tailCast' : 'bossCast', t, abilityId: i % 2 ? TAIL_WAVE : BOSS_WAVE, x: -45, y: 1550,
        })),
        waveBursts: bursts,
        wavesWindow: { startMs: 106_000, endMs: 138_000, burstIndexes: [4, 5, 6] },
      },
    ],
  };
  const win: ReviewWindow = {
    tool: 'waves', pullId: 1, startMs: 106_000, endMs: 138_000, complete: true,
    bounds: { minX: -50, maxX: 50, minY: 1500, maxY: 1600 }, tracks: [],
    marks: bursts.flatMap((b) => b.casts),
  };

  it('retries a failed window fetch once on its own before any error shows', async () => {
    vi.mocked(api.reviewIndex).mockResolvedValue(index);
    vi.mocked(api.reviewWindow).mockRejectedValueOnce(new Error('Too many requests')).mockResolvedValue(win);
    await renderEncounter();
    const tab = [...document.querySelectorAll('.ctx-tabs button')].find((b) => b.textContent === 'Review')!;
    fireEvent.click(tab);
    await waitFor(() => expect(document.querySelector('.review-main .pm-svg')).not.toBeNull(), { timeout: 4000 });
    expect(api.reviewWindow).toHaveBeenCalledTimes(2);
    expect(document.querySelector('.banner.error')).toBeNull();
  });
});
