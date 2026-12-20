import { act, cleanup, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import type { ReportMeta } from '@raid/core';
import { App } from '../src/App.js';
import { api } from '../src/api.js';
import { EncounterView, type EncounterViewProps } from '../src/components/EncounterView.js';

vi.mock('../src/api.js', () => ({ api: { report: vi.fn() }, UNAUTHORIZED_EVENT: 'prt:unauthorized' }));
vi.mock('../src/components/Landing.js', () => ({ Landing: () => null }));
vi.mock('../src/components/Overview.js', () => ({ Overview: () => <div>Overview</div> }));
vi.mock('../src/components/EncounterView.js', () => ({
  EncounterView: vi.fn(() => <div>Encounter</div>),
}));

const code = 'hM1HVF4qdAZcjaBk';
const base = '/' + code + '/encounter/3429/mythic';
const death = base + '/deaths/player/12/death/7:12:0';
const damage = base + '/damage/pull/7/abilities/none';
const encounter = { encounterID: 3429, difficulty: 5 };
const report: ReportMeta = {
  code, title: 'Raid', startTime: 0, endTime: 100, actors: [], abilities: [],
  encounters: [
    { ...encounter, kind: 'raid', name: 'Boss', pulls: [] },
    { ...encounter, difficulty: 4, kind: 'raid', name: 'Boss', pulls: [] },
    { encounterID: 123, difficulty: 1, kind: 'dungeon', name: 'Run', pulls: [] },
  ],
};

function current(): EncounterViewProps {
  return vi.mocked(EncounterView).mock.calls.at(-1)![0];
}

async function traverse(delta: number) {
  await act(async () => {
    const popped = new Promise<void>((resolve) => window.addEventListener('popstate', () => resolve(), { once: true }));
    window.history.go(delta);
    await popped;
  });
}

beforeEach(() => {
  vi.clearAllMocks();
  vi.mocked(api.report).mockResolvedValue(report);
});

afterEach(() => {
  cleanup();
  window.history.replaceState(null, '', '/');
});

it('restores a selected death, navigates to damage, and replays both without reloading the report', async () => {
  window.history.replaceState(null, '', death);
  render(<App />);
  await screen.findByText('Encounter');
  expect(current()).toMatchObject({
    initialSection: 'deaths', initialActorId: 12,
    routeNav: { section: 'deaths', actorId: 12, deathKey: '7:12:0' },
  });
  const first = current().routeNav!.seq;
  current().onRouteSync!({ section: 'damage', pullId: 7 }, 'push');
  current().onRouteSync!({ section: 'damage', pullId: 7, abilityIds: [] }, 'replace');
  expect(window.location.pathname).toBe(damage);
  await traverse(-1);
  expect(window.location.pathname).toBe(death);
  expect(current().routeNav!.seq).toBeGreaterThan(first);
  expect(current().routeNav!.deathKey).toBe('7:12:0');
  await traverse(1);
  expect(current().routeNav).toMatchObject({ section: 'damage', pullId: 7, abilityIds: [] });
  expect(current().routeNav!.deathKey).toBeUndefined();
  expect(api.report).toHaveBeenCalledTimes(1);
});

it('canonicalizes a damage link in place and clears history state on ordinary encounter selection', async () => {
  window.history.replaceState(null, '', base + '/damage/player/12/abilities/10,2,10');
  const length = window.history.length;
  render(<App />);
  await screen.findByText('Encounter');
  expect(current().routeNav).toMatchObject({ section: 'damage', actorId: 12, abilityIds: [2, 10] });
  expect(window.location.pathname).toBe(base + '/damage/player/12/abilities/2,10');
  expect(window.history.length).toBe(length);
  const replay = current().routeNav;
  act(() => current().onSelectEncounter(encounter));
  expect(current().routeNav).toBe(replay);
  expect(window.history.length).toBe(length);
  expect(window.location.pathname).toBe(base + '/damage/player/12/abilities/2,10');
  act(() => current().onSelectEncounter({ ...encounter, difficulty: 4 }));
  expect(current().routeNav).toBeNull();
  expect(window.location.pathname).toBe(base.replace('mythic', 'heroic'));
});

it.each(['123/1/deaths', '999/mythic/damage'])('keeps analysis out of non-raid links (%s)', async (tail) => {
  window.history.replaceState(null, '', '/' + code + '/encounter/' + tail);
  render(<App />);
  await screen.findByText('Overview');
  expect(EncounterView).not.toHaveBeenCalled();
  expect(window.location.pathname).toBe('/' + code);
});

it.each([
  ['Try again', death, { section: 'deaths', actorId: 12, deathKey: '7:12:0' }, false],
  [/Refresh from WCL/, damage, { section: 'damage', pullId: 7, abilityIds: [] }, true],
] as const)('keeps the shared destination when a failed report load is retried with %s', async (action, path, target, fresh) => {
  vi.mocked(api.report).mockRejectedValueOnce(new Error('Report unavailable'));
  window.history.replaceState(null, '', path);
  const length = window.history.length;
  render(<App />);
  const retry = await screen.findByRole('button', { name: action });
  await act(async () => retry.click());
  expect(screen.queryByText('Encounter')).toBeTruthy();
  expect(current().routeNav).toMatchObject(target);
  expect(window.location.pathname).toBe(path);
  expect(window.history.length).toBe(length);
  expect(api.report).toHaveBeenLastCalledWith(code, { fresh, revalidate: !fresh, overview: true });
});

it.each([
  ['/pull/7', 4],
  ['/damage/pull/7/abilities/none', 4],
  ['/deaths/death/7:12:0', 4],
  ['/mythic/damage/pull/7', 5],
  ['/damage', 5],
])('uses the fight to recover the difficulty of a legacy raid link %s', async (suffix, difficulty) => {
  const encounters = report.encounters.map((g) => g.kind === 'raid'
    ? { ...g, pulls: [{ id: g.difficulty === 4 ? 7 : 9, startTime: 0, endTime: 100, friendlyPlayers: [12] }] }
    : g);
  vi.mocked(api.report).mockResolvedValue({ ...report, encounters });
  window.history.replaceState(null, '', base.replace('/mythic', '') + suffix);
  render(<App />);
  await screen.findByText('Encounter');
  expect(current().encounter).toEqual({ ...encounter, difficulty });
});

it('canonicalizes a numeric raid path without adding an extra Back step', async () => {
  window.history.replaceState(null, '', base.replace('/mythic', '/5') + '/pull/7');
  const length = window.history.length;
  render(<App />);
  await screen.findByText('Encounter');
  expect(window.location.pathname).toBe(base + '/pull/7');
  expect(window.history.length).toBe(length);
});
