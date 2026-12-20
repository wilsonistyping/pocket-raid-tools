import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import {
  buildDamageMechanics, buildDeathList, buildEncounterCooldownTimeline, buildEncounterDamageTimeline,
  deathRecord, normalizeDamageTaken, type EncounterDamageTimeline, type EncounterDeaths, type ReportMeta,
} from '@raid/core';
import capture from '../../server/test/fixtures/raid/damage-cache.json';
import { api } from '../src/api.js';
import { EncounterView } from '../src/components/EncounterView.js';

vi.mock('../src/api.js', () => ({
  api: {
    abilities: vi.fn(), encounterCooldowns: vi.fn(), encounterDeaths: vi.fn(), deathDetail: vi.fn(),
    damageMechanics: vi.fn(), damageTimeline: vi.fn(), spellTooltip: vi.fn(async () => null),
  },
}));

// The second Midnight Falls pull adds a substitute, who dies twice.
const { code, encounterID, report: { title, startTime, endTime, fights, masterData } } = capture;
const encounter = { encounterID, difficulty: 5 };
const actors = masterData.actors;
const group = { ...encounter, kind: 'raid' as const, name: 'Midnight Falls', pulls: fights };
const report: ReportMeta = {
  code, title, startTime, endTime, actors, abilities: masterData.abilities, encounters: [group],
};
const firstPull = { ...group, pulls: fights.slice(0, 1) };
const earlier = { ...report, endTime: startTime + fights[0]!.endTime, encounters: [firstPull] };
const deathsByPull = new Map(fights.map((fight) => [
  fight.id, capture.deaths.filter((event) => event.fight === fight.id).map((event) => deathRecord(event, fight.startTime)!),
]));
const resolve = (id: number) => report.abilities.find((ability) => ability.gameID === id);
const deaths = (snapshot: typeof group) => buildDeathList({
  encounter: snapshot, actors, markersByFight: deathsByPull, resolveAbility: resolve,
  entriesByFight: new Map(), castsByFight: new Map(), kit: [],
});
const props = { report: earlier, encounter, onSelectEncounter: vi.fn() };
const latestRow = /Pull 2, death 2.*Cosmic Fracture/;
const refresh = () => screen.getByRole('button', { name: /Refresh/ });
const fracture = 1251789;
const mechanics = buildDamageMechanics({ entries: capture.tables.scoped, resolve })
  .filter((m) => m.abilityId === fracture);
function damage(snapshot: typeof group) {
  const marksByPull = new Map(snapshot.pulls.map((fight) => [
    fight.id, normalizeDamageTaken(capture.damageEvents.filter((e) =>
      e.fight === fight.id && e.abilityGameID === fracture), {
      pullId: fight.id, pullStart: fight.startTime, deaths: deathsByPull.get(fight.id),
      isPlayer: (id) => fight.friendlyPlayers.includes(id), resolve,
    }),
  ]));
  return buildEncounterDamageTimeline({ encounter: snapshot, actors, mechanics, marksByPull, deathsByPull });
}

beforeEach(() => {
  vi.resetAllMocks();
  vi.mocked(api.abilities).mockResolvedValue([]);
  vi.mocked(api.encounterCooldowns)
    .mockResolvedValueOnce(buildEncounterCooldownTimeline(firstPull, actors, new Map(), () => undefined))
    .mockResolvedValue(buildEncounterCooldownTimeline(group, actors, new Map(), () => undefined));
  vi.mocked(api.encounterDeaths).mockResolvedValueOnce(deaths(firstPull)).mockResolvedValue(deaths(group));
  vi.mocked(api.damageMechanics).mockResolvedValue({ encounterID, encounterName: group.name, mechanics });
});
afterEach(cleanup);

it('offers a cached cooldown retry with a useful rate-limit message', async () => {
  vi.mocked(api.encounterCooldowns).mockReset()
    .mockRejectedValueOnce(new Error('Warcraft Logs rate limit reached'))
    .mockResolvedValueOnce(buildEncounterCooldownTimeline(firstPull, actors, new Map(), () => undefined));
  render(<EncounterView {...props} initialSection="byPull" />);
  const alert = await screen.findByRole('alert');
  expect(alert.textContent).toContain('Warcraft Logs hit its hourly limit.');
  await act(async () => fireEvent.click(screen.getByRole('button', { name: 'Retry' })));
  expect(api.encounterCooldowns).toHaveBeenLastCalledWith(code, encounter, expect.objectContaining({ fresh: false }));
  expect(screen.queryByRole('alert')).toBeNull();
});

it('keeps Refresh busy and uncached when a live poll replaces a manual cooldown read', async () => {
  let release!: () => void;
  const full = buildEncounterCooldownTimeline(group, actors, new Map(), () => undefined);
  const view = render(<EncounterView {...props} initialSection="byPull" />);
  await act(async () => {});
  vi.mocked(api.encounterCooldowns)
    .mockImplementationOnce((_, __, options) => new Promise((_, reject) => {
      options!.signal!.addEventListener('abort', () => reject(new DOMException('Aborted', 'AbortError')));
    }))
    .mockReturnValueOnce(new Promise((resolve) => { release = () => resolve(full); }));
  await act(async () => { fireEvent.click(refresh()); });
  await act(async () => view.rerender(<EncounterView {...props} report={report} initialSection="byPull" />));
  expect(refresh().hasAttribute('disabled')).toBe(true);
  expect(api.encounterCooldowns).toHaveBeenLastCalledWith(code, encounter, expect.objectContaining({ fresh: true }));
  await act(async () => release());
  expect(refresh().hasAttribute('disabled')).toBe(false);
  expect(screen.queryByRole('alert')).toBeNull();
  view.rerender(<EncounterView {...props} report={{ ...report, endTime: endTime + 1 }} initialSection="byPull" />);
  await act(async () => {});
  expect(api.encounterCooldowns).toHaveBeenLastCalledWith(code, encounter, expect.objectContaining({ fresh: false }));
});

it('can retry just the related deaths from a skull without closing the loaded detail', async () => {
  const list = deaths(group);
  vi.mocked(api.encounterCooldowns).mockReset().mockResolvedValue(
    buildEncounterCooldownTimeline(group, actors, new Map(), () => undefined, { deathsByPull }),
  );
  vi.mocked(api.encounterDeaths).mockReset().mockRejectedValueOnce(new Error('503')).mockResolvedValue(list);
  vi.mocked(api.deathDetail).mockImplementation(async (_, __, key) => list.deaths.find((d) => d.key === key)!);
  const view = render(<EncounterView {...props} report={report} initialActorId={15} initialSection="byPlayer" />);
  await act(async () => {});
  const skulls = view.container.querySelectorAll('button.tl-death');
  fireEvent.click(skulls[skulls.length - 1]!);
  await screen.findByRole('link', { name: 'Cosmic Fracture' });
  expect(screen.getByRole('alert').textContent).toContain('related deaths');
  await act(async () => fireEvent.click(screen.getByRole('button', { name: 'Retry' })));
  expect(screen.queryByRole('alert')).toBeNull();
  expect(screen.getByRole('link', { name: 'Cosmic Fracture' })).toBeTruthy();
  expect(api.encounterDeaths).toHaveBeenCalledTimes(2);
  expect(api.encounterDeaths).toHaveBeenLastCalledWith(code, encounter, expect.objectContaining({ fresh: false }));
  expect(api.deathDetail).toHaveBeenCalledOnce();
});

it('uses the refreshed death list’s latest pull before the next report poll', async () => {
  render(<EncounterView {...props} initialSection="deaths" />);
  fireEvent.click(await screen.findByRole('button', { name: /Latest pull/ }));
  expect(screen.queryByRole('button', { name: latestRow })).toBeNull();
  fireEvent.click(refresh());
  expect(await screen.findByRole('button', { name: latestRow })).toBeTruthy();
});

it('does not show an earlier death when the last refreshed pull was deathless', async () => {
  const result = buildDeathList({
    encounter: group, actors, markersByFight: new Map([[4, deathsByPull.get(4)!]]),
    entriesByFight: new Map(), castsByFight: new Map(), kit: [],
  });
  expect(result.deaths.length).toBeGreaterThan(0);
  expect(result.latestPullId).toBe(5);
  vi.mocked(api.encounterDeaths).mockReset().mockResolvedValue(result);
  render(<EncounterView {...props} initialSection="deaths" />);
  fireEvent.click(await screen.findByRole('button', { name: /Latest pull/ }));
  expect(screen.getByText('No matching deaths on the latest pull.')).toBeTruthy();
});

it('does not unlock Refresh when cooldowns finish ahead of the new list', async () => {
  let resolveList!: (list: EncounterDeaths) => void;
  vi.mocked(api.encounterDeaths).mockReturnValueOnce(new Promise((resolve) => { resolveList = resolve; }));
  render(<EncounterView {...props} initialSection="deaths" />);
  await screen.findByRole('button', { name: /Latest pull/ });
  await act(async () => { fireEvent.click(refresh()); });
  expect(refresh().hasAttribute('disabled')).toBe(true);
  await act(async () => resolveList(deaths(group)));
  expect(refresh().hasAttribute('disabled')).toBe(false);
});

it.each(['poll', 'refresh'])('keeps complete damage counts in place during a %s', async (action) => {
  let resolveDamage!: (value: EncounterDamageTimeline) => void;
  vi.mocked(api.damageTimeline).mockResolvedValueOnce(damage(firstPull))
    .mockReturnValueOnce(new Promise((resolve) => { resolveDamage = resolve; }));
  const view = render(<EncounterView {...props} initialSection="damage" />);
  const counts = await screen.findByText(/players hit/);
  const prior = counts.textContent;
  await act(async () => {
    if (action === 'poll') view.rerender(<EncounterView {...props} initialSection="damage" report={report} />);
    else fireEvent.click(refresh());
  });
  expect(api.damageTimeline).toHaveBeenCalledTimes(2);
  expect(screen.queryByText('Loading damage…')).toBeNull();
  expect(screen.getByText(/players hit/).textContent).toBe(prior);
  if (action === 'refresh') expect(refresh().hasAttribute('disabled')).toBe(true);
  await act(async () => resolveDamage(damage(group)));
  expect(refresh().hasAttribute('disabled')).toBe(false);
});

it('keeps a substitute selected when Compare opens over the previous pull’s cached roster', async () => {
  let resolveDamage!: (value: EncounterDamageTimeline) => void;
  vi.mocked(api.damageTimeline).mockResolvedValueOnce(damage(firstPull))
    .mockReturnValueOnce(new Promise((resolve) => { resolveDamage = resolve; }));
  const victim = deaths(group).deaths.find((d) => d.key === '5:15:89589')!;
  expect(firstPull.pulls[0]!.friendlyPlayers).not.toContain(victim.actorId);
  vi.mocked(api.deathDetail).mockResolvedValue({ ...victim, detailed: true });
  const view = render(<EncounterView {...props} initialSection="damage" />);
  await screen.findByText(/players hit/);
  fireEvent.click(screen.getByRole('button', { name: 'Deaths' }));
  await screen.findByRole('button', { name: /Latest pull/ });
  view.rerender(<EncounterView {...props} initialSection="damage" report={report} />);
  fireEvent.click(await screen.findByRole('button', { name: latestRow }));
  fireEvent.click(await screen.findByRole('button', { name: 'Compare damage' }));
  const player = () => view.container.querySelector('.dmg-playerhead')?.getAttribute('data-actor-id');
  expect(player()).toBe('15');
  await act(async () => resolveDamage(damage(group)));
  expect(player()).toBe('15');
  const comparedHit = () => screen.getByRole('button', { name: /Cosmic Fracture, 1:29.520.*lethal/ });
  expect(comparedHit().getAttribute('aria-current')).toBe('true');
  fireEvent.click(screen.getByRole('button', { name: 'Deaths' }));
  fireEvent.click(screen.getByRole('button', { name: 'Damage taken' }));
  expect(comparedHit().hasAttribute('aria-current')).toBe(false);
});
