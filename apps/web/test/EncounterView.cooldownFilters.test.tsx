import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import {
  buildEncounterCooldownTimeline, SEED_ABILITIES, SEED_ABILITY_MAP, type ReportMeta,
} from '@raid/core';
import { api } from '../src/api.js';
import { EncounterView } from '../src/components/EncounterView.js';
import * as responsive from '../src/responsive.js';

vi.mock('../src/api.js', () => ({ api: { abilities: vi.fn(), encounterCooldowns: vi.fn() } }));

const encounter = { encounterID: 3183, difficulty: 5 };
const report: ReportMeta = {
  code: 'FILTERTEST00', title: 'Raid', startTime: 0, endTime: 200_000,
  actors: [{ id: 7, name: 'Player 7', type: 'Player', subType: 'Paladin', spec: 'Protection' }],
  abilities: [],
  encounters: [{ ...encounter, name: 'Boss', kind: 'raid', pulls: [1, 2].map((id) => ({
    ...encounter, id, name: 'Boss', startTime: (id - 1) * 100_000, endTime: id * 100_000,
    kill: false, fightPercentage: 20, friendlyPlayers: [7],
  })) }],
};
const props = { encounter, report, onSelectEncounter: vi.fn() };

// Keep the full taxonomy, including uncast defensives and trinkets, on every snapshot.
function timeline(first: number[], second: number[] = []) {
  const group = report.encounters[0]!;
  const events = new Map(group.pulls.map(({ id, startTime }, i) => [
    id, (i === 0 ? first : second).map((abilityGameID, j) => ({
      type: 'cast', sourceID: 7, abilityGameID, timestamp: startTime + (j + 1) * 10_000,
    })),
  ]));
  return buildEncounterCooldownTimeline(group, report.actors, events, (id) => SEED_ABILITY_MAP.get(id),
    { roleMap: new Map([[7, 'tank']]) });
}

const casts = () => Array.from(document.querySelectorAll<HTMLElement>('.tl-cast'), (el) => Number(el.dataset.abilityId));
const activeTab = () => screen.getByRole('tab', { selected: true }).textContent;
const clickSpell = (name: string) => fireEvent.click(screen.getByRole('button', { name }));

beforeEach(() => {
  vi.resetAllMocks();
  vi.mocked(api.abilities).mockResolvedValue(SEED_ABILITIES);
});
afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

it.each(['byPull', 'byPlayer'] as const)('opens %s on actual casts when the tank never used a defensive', async (section) => {
  vi.mocked(api.encounterCooldowns).mockResolvedValue(timeline([375576]));
  render(<EncounterView {...props} initialSection={section} />);
  await screen.findByRole('button', { name: 'Divine Toll' });
  if (section === 'byPull') expect(activeTab()).toBe('Cooldowns');
  expect(casts()).toEqual([375576]);
  expect(screen.queryByRole('button', { name: /Voracious Heart/ })).toBeNull();
});

it('matches the phone tab and hidden count when the next pull has only a consumable', async () => {
  vi.spyOn(responsive, 'useBreakpoint').mockReturnValue('phone');
  vi.mocked(api.encounterCooldowns).mockResolvedValue(timeline([642, 6262], [6262]));
  render(<EncounterView {...props} initialSection="byPull" />);
  await screen.findByRole('tab', { name: 'Defensive', selected: true });
  expect(casts()).toEqual([642]);
  fireEvent.click(screen.getByTitle('Pick a pull'));
  fireEvent.click(screen.getByTitle(/Pull 2 — Wipe/));
  expect(activeTab()).toBe('Consumables');
  expect(casts()).toEqual([6262]);
  fireEvent.click(screen.getByTitle('Ability filters'));
  clickSpell('Healthstone');
  expect(casts()).toEqual([]);
  expect(screen.getByTitle('Ability filters · 1 hidden')).toBeTruthy();
});

it('keeps later trinkets in Cooldowns across pull and category switches', async () => {
  vi.mocked(api.encounterCooldowns).mockResolvedValue(timeline([642, 375576], [642, 375576, 1297761]));
  render(<EncounterView {...props} initialSection="byPull" />);
  await screen.findByRole('tab', { name: 'Defensive', selected: true });
  expect(casts()).toEqual([642]);
  fireEvent.click(screen.getByTitle(/Pull 2 — Wipe/));
  expect(activeTab()).toBe('Defensive');
  expect(casts()).toEqual([642]);
  fireEvent.click(screen.getByRole('tab', { name: 'Cooldowns' }));
  expect(casts()).toEqual([375576, 1297761]);
  fireEvent.click(screen.getByRole('tab', { name: 'Defensive' }));
  expect(casts()).toEqual([642]);
});

it('restores the selected category and its individual hides after a pull without that category', async () => {
  vi.mocked(api.encounterCooldowns).mockResolvedValue(timeline([642, 375576, 31884], [642]));
  render(<EncounterView {...props} initialSection="byPull" />);
  fireEvent.click(await screen.findByRole('tab', { name: 'Cooldowns' }));
  clickSpell('Divine Toll');
  fireEvent.click(screen.getByTitle(/Pull 2 — Wipe/));
  expect(activeTab()).toBe('Defensive');
  expect(casts()).toEqual([642]);
  fireEvent.click(screen.getByTitle(/Pull 1 — Wipe/));
  expect(activeTab()).toBe('Cooldowns');
  expect(casts()).toEqual([31884]);
});

it('keeps individual choices across a live update and applies the selected tab to new casts', async () => {
  vi.mocked(api.encounterCooldowns).mockResolvedValueOnce(timeline([642, 375576, 31884]))
    .mockResolvedValueOnce(timeline([642, 375576, 31884, 1297761, 498]));
  const view = render(<EncounterView {...props} initialSection="byPull" />);
  fireEvent.click(await screen.findByRole('tab', { name: 'Cooldowns' }));
  clickSpell('Divine Toll');
  expect(casts()).toEqual([31884]);
  await act(async () => view.rerender(
    <EncounterView {...props} initialSection="byPull" report={{ ...report, endTime: report.endTime + 1 }} />,
  ));
  expect(activeTab()).toBe('Cooldowns');
  expect(casts()).toEqual([31884, 1297761]);
});

it('keeps an intentionally empty Defensive tab on refresh when a trinket appears', async () => {
  vi.mocked(api.encounterCooldowns).mockResolvedValueOnce(timeline([642, 375576]))
    .mockResolvedValueOnce(timeline([642, 375576, 1297761]));
  render(<EncounterView {...props} initialSection="byPull" />);
  fireEvent.click(await screen.findByRole('tab', { name: 'Cooldowns' }));
  fireEvent.click(screen.getByRole('tab', { name: 'Defensive' }));
  clickSpell('Divine Shield');
  expect(casts()).toEqual([]);
  await act(async () => { fireEvent.click(screen.getByTitle(/Re-fetch this encounter/)); });
  expect(activeTab()).toBe('Defensive');
  expect(casts()).toEqual([]);
  fireEvent.click(screen.getByRole('tab', { name: 'Cooldowns' }));
  expect(casts()).toEqual([375576, 1297761]);
});

async function playerPreview(ready: number[], pending: number[]) {
  let finish!: () => void;
  vi.mocked(api.encounterCooldowns).mockImplementationOnce(async (_, __, options) => {
    options!.onPreview!({ ...timeline([], ready), readyPullIds: [2] });
    await new Promise<void>((resolve) => { finish = resolve; });
    return timeline(pending, ready);
  });
  render(<EncounterView {...props} initialSection="byPlayer" initialActorId={7} />);
  await act(async () => {});
  expect(screen.getByRole('status', { name: '1 of 2 pulls loaded' })).toBeTruthy();
  return () => act(async () => finish());
}

it('waits for player casts before choosing a default from an empty preview', async () => {
  const finish = await playerPreview([], [375576]);
  expect(casts()).toEqual([]);
  await finish();
  expect(casts()).toEqual([375576]);
});

it('keeps manual player choices while classifying new spell IDs from the rest of the stream', async () => {
  const finish = await playerPreview([642, 498, 375576], [642, 1297761]);
  expect(casts()).toEqual([642, 498]);
  clickSpell('Divine Shield');
  clickSpell('Divine Toll');
  expect(casts()).toEqual([498, 375576]);
  await finish();
  expect(screen.getByRole('button', { name: "Voracious Heart of Ula'tek" })).toBeTruthy();
  expect(casts()).toEqual([498, 375576]);
});

it('applies a player category switch to new defensive and cooldown casts', async () => {
  const finish = await playerPreview([642, 375576], [498, 1297761]);
  clickSpell('Defensive');
  clickSpell('Cooldowns');
  expect(casts()).toEqual([375576]);
  await finish();
  expect(casts()).toEqual([1297761, 375576]);
});

it('keeps the player timeline empty after hiding the whole group, including later casts', async () => {
  const finish = await playerPreview([375576], [1297761, 642]);
  clickSpell('Cooldowns');
  expect(casts()).toEqual([]);
  await finish();
  expect(casts()).toEqual([]);
  clickSpell('Cooldowns');
  expect(casts()).toEqual([1297761, 375576]);
});

it('keeps Show only restricted to the chosen spell when the rest of its category arrives', async () => {
  const finish = await playerPreview([642, 375576], [498, 1297761]);
  fireEvent.contextMenu(screen.getByRole('button', { name: 'Divine Toll' }));
  clickSpell('Show only this');
  expect(casts()).toEqual([375576]);
  await finish();
  expect(casts()).toEqual([375576]);
});

it.each(['byPull', 'byPlayer'] as const)('opens %s on a visible category once a rotational-only preview fills in', async (section) => {
  let finish!: () => void;
  vi.mocked(api.encounterCooldowns).mockImplementationOnce(async (_, __, options) => {
    options!.onPreview!({ ...timeline([255937], [255937]), readyPullIds: [1, 2] });
    await new Promise<void>((resolve) => { finish = resolve; });
    return timeline([255937, 375576], [255937]);
  });
  render(<EncounterView {...props} initialSection={section} initialActorId={7} />);
  await act(async () => {});
  expect(casts()).toEqual([]);
  await act(async () => finish());
  expect(casts()).toEqual([375576]);
});

it('returns to the first player’s category after someone who never used it', async () => {
  const actors = [...report.actors, { id: 8, name: 'Player 8', type: 'Player', subType: 'Paladin', spec: 'Retribution' }];
  const group = { ...report.encounters[0]!, pulls: report.encounters[0]!.pulls.map((p) => ({ ...p, friendlyPlayers: [7, 8] })) };
  const cast = (sourceID: number, abilityGameID: number) => ({ type: 'cast', sourceID, abilityGameID, timestamp: 10_000 });
  vi.mocked(api.encounterCooldowns).mockResolvedValue(buildEncounterCooldownTimeline(group, actors,
    new Map([[1, [cast(7, 642), cast(7, 375576), cast(8, 375576)]], [2, []]]), (id) => SEED_ABILITY_MAP.get(id),
    { roleMap: new Map([[7, 'tank'], [8, 'dps']]) }));
  render(<EncounterView {...props} report={{ ...report, actors, encounters: [group] }} initialSection="byPlayer" initialActorId={7} />);
  await screen.findByRole('button', { name: 'Divine Shield' });
  expect(casts()).toEqual([642]);
  const pick = (name: string) => fireEvent.click(screen.getAllByText(name)[0]!);
  pick('Player 8');
  expect(casts()).toEqual([375576]);
  clickSpell('Divine Toll');
  expect(casts()).toEqual([]);
  pick('Player 7');
  expect(casts()).toEqual([642]);
});

it('still draws a cast the spec’s filter leaves out', async () => {
  const holy = timeline([642, 96231]);
  for (const pull of holy.pulls) for (const player of pull.players) player.spec = 'Holy';
  vi.mocked(api.encounterCooldowns).mockResolvedValue(holy);
  render(<EncounterView {...props} initialSection="byPlayer" initialActorId={7} />);
  await screen.findByRole('button', { name: 'Divine Shield' });
  expect(casts()).toContain(96231);
});
