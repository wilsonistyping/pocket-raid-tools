import { act, cleanup, render } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { EncounterCooldownTimeline, ReportMeta, ReviewIndex } from '@raid/core';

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
