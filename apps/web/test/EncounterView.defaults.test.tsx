import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import {
  buildDamageMechanics, buildEncounterCooldownTimeline, buildEncounterDamageTimeline,
  type AbilityDef, type EncounterCooldownTimeline, type EncounterDamageTimeline, type ReportMeta, type Role,
} from '@raid/core';
import capture from '../../server/test/fixtures/raid/damage-cache.json';
import { api } from '../src/api.js';
import { EncounterView, type EncounterViewProps } from '../src/components/EncounterView.js';

vi.mock('../src/api.js', () => ({
  api: {
    abilities: vi.fn(), encounterCooldowns: vi.fn(), encounterDeaths: vi.fn(), deathDetail: vi.fn(),
    damageMechanics: vi.fn(), damageTimeline: vi.fn(),
  },
}));

const { code, encounterID, report: { title, startTime, endTime, fights, masterData } } = capture;
const { actors, abilities } = masterData;
const encounter = { encounterID, difficulty: 5 };
// The Paladin leads the actor list, the Priest casts most. Both heal.
const [paladin, priest, hunter] = [3, 4, 6];
const pulls = fights.map((fight) => ({ ...fight, friendlyPlayers: [paladin, priest, hunter] }));
const group = { ...encounter, kind: 'raid' as const, name: 'Midnight Falls', pulls };
const report: ReportMeta = { code, title, startTime, endTime, actors, abilities, encounters: [group] };
const roleMap = new Map<number, Role>([[paladin, 'healer'], [priest, 'healer'], [hunter, 'dps']]);

const shared = [
  { id: 1, name: 'Shield', category: 'defensive_personal' },
  { id: 2, name: 'Potion', category: 'consumable' },
] satisfies AbilityDef[];
const kit = [
  ...shared,
  { id: 41, name: 'Priest hymn', category: 'healer_cd', class: 'Priest' },
  { id: 31, name: 'Paladin wings', category: 'healer_cd', class: 'Paladin' },
  { id: 32, name: 'Paladin kick', category: 'interrupt', class: 'Paladin' },
  { id: 61, name: 'Hunter meta', category: 'major_dps', class: 'DemonHunter' },
  { id: 62, name: 'Hunter kick', category: 'interrupt', class: 'DemonHunter' },
] satisfies AbilityDef[];
const own: Record<number, number[]> = { [paladin]: [31, 32], [priest]: [41], [hunter]: [61, 62] };

/** Every player presses each of their buttons `count` times in every pull. */
function cooldowns(count: Record<number, number> = { [paladin]: 1, [priest]: 3, [hunter]: 5 }) {
  const events = new Map(pulls.map((fight) => [fight.id, Object.entries(count).flatMap(([actor, n]) =>
    [1, 2, ...own[+actor]!].flatMap((spell) => Array.from({ length: n }, (_, i) => ({
      type: 'cast', sourceID: +actor, abilityGameID: spell, timestamp: fight.startTime + spell * 100 + i * 9000,
    }))))]));
  return buildEncounterCooldownTimeline(group, actors, events, (id) => kit.find((a) => a.id === id), { roleMap });
}
const mechanics = buildDamageMechanics({
  entries: capture.tables.scoped, resolve: (id) => abilities.find((a) => a.gameID === id),
}).filter((m) => m.abilityId === 1251789);
const damage = () => buildEncounterDamageTimeline({
  encounter: group, actors, mechanics, marksByPull: new Map(), deathsByPull: new Map(), roleMap,
});

function deferred<T>() {
  let resolve!: (value: T) => void, reject!: (reason: Error) => void;
  const promise = new Promise<T>((res, rej) => { resolve = res; reject = rej; });
  return { promise, resolve: (v: T) => act(async () => resolve(v)), reject: (e: Error) => act(async () => reject(e)) };
}

/** Spells whose marks entered or left the page since the last call, so a draw that was cut back still shows. */
function drawnSpells() {
  const seen = new Set<number>();
  const read = (records: MutationRecord[]) => {
    for (const node of records.flatMap((r) => [...r.addedNodes, ...r.removedNodes]))
      if (node instanceof Element)
        for (const el of [node, ...node.querySelectorAll('.tl-cast')])
          if (el.matches('.tl-cast')) seen.add(Number(el.getAttribute('data-ability-id')));
  };
  const observer = new MutationObserver(read);
  observer.observe(document.body, { subtree: true, childList: true });
  return () => {
    read(observer.takeRecords());
    const spells = [...seen].sort((a, b) => a - b);
    seen.clear();
    return spells;
  };
}
const shown = (view: { container: HTMLElement }) =>
  [...new Set([...view.container.querySelectorAll('.tl-cast')].map((el) => Number(el.getAttribute('data-ability-id'))))]
    .sort((a, b) => a - b);
const player = () => document.querySelector('.roster-row.is-active .roster-name')?.textContent;
const pick = (id: number) => fireEvent.click(screen.getByRole('button', { name: new RegExp(`Player ${id}$`) }));
const props: EncounterViewProps = { report, encounter, initialSection: 'byPlayer', onSelectEncounter: vi.fn() };

beforeEach(() => {
  vi.resetAllMocks();
  vi.mocked(api.abilities).mockResolvedValue(kit);
  vi.mocked(api.encounterCooldowns).mockResolvedValue(cooldowns());
  vi.mocked(api.damageMechanics).mockResolvedValue({ encounterID, encounterName: group.name, mechanics });
  vi.mocked(api.damageTimeline).mockResolvedValue(damage());
});
afterEach(cleanup);

/** Open with the ability list already here, as its small response is in practice. */
async function open(opts: Partial<EncounterViewProps> = {}) {
  const casts = deferred<EncounterCooldownTimeline>();
  vi.mocked(api.encounterCooldowns).mockReturnValueOnce(casts.promise);
  const view = render(<EncounterView {...props} {...opts} />);
  await act(async () => {});
  await casts.resolve(cooldowns());
  return view;
}

it('draws only the default player’s cooldowns, from the first draw on', async () => {
  const drawn = drawnSpells();
  const sync = vi.fn();
  await open({ onRouteSync: sync });
  expect(player()).toBe('Player 4');
  expect(drawn()).toEqual([41]);
  expect(new Set(sync.mock.calls.map(([route]) => route.actorId).filter(Boolean))).toEqual(new Set([priest]));
});

it('opens a pull on its Defensives without drawing the other categories', async () => {
  const drawn = drawnSpells();
  await open({ initialSection: 'byPull', initialPullId: 5 });
  expect(drawn()).toEqual([1]);
});

it('never draws a new player through the previous player’s filter', async () => {
  const view = await open();
  const drawn = drawnSpells();
  pick(hunter);
  expect(player()).toBe('Player 6');
  expect(shown(view)).toEqual([61]);
  // The Priest's marks leave, the Demon Hunter's arrive.
  expect(drawn()).toEqual([41, 61]);
});

it('draws a player reached with Back through that player’s own filter', async () => {
  const view = await open({ initialActorId: hunter });
  expect(player()).toBe('Player 6');
  const drawn = drawnSpells();
  view.rerender(<EncounterView {...props} initialActorId={hunter}
    routeNav={{ seq: 1, section: 'byPlayer', actorId: paladin }} />);
  await act(async () => {});
  expect(player()).toBe('Player 3');
  expect(drawn()).toEqual([31, 61]);
});

it('keeps the default player and an edited filter when a live update changes who casts most', async () => {
  const view = await open();
  fireEvent.click(view.container.querySelector('.ph-ability')!);
  const edited = shown(view);
  expect(edited).not.toEqual([41]);
  vi.mocked(api.encounterCooldowns).mockResolvedValue(cooldowns({ [paladin]: 9, [priest]: 3, [hunter]: 5 }));
  view.rerender(<EncounterView {...props} report={{ ...report, endTime: endTime + 1 }} />);
  await act(async () => {});
  expect(api.encounterCooldowns).toHaveBeenCalledTimes(2);
  expect(player()).toBe('Player 4');
  expect(shown(view)).toEqual(edited);
});

it.each(['late', 'failed'])('settles the filter once a %s ability list is known', async (outcome) => {
  const list = deferred<AbilityDef[]>();
  vi.mocked(api.abilities).mockReturnValue(list.promise);
  const view = render(<EncounterView {...props} />);
  await act(async () => {});
  expect(player()).toBe('Player 4');
  expect(shown(view)).toEqual([1, 2, 41]);
  await (outcome === 'late' ? list.resolve(kit) : list.reject(new Error('503')));
  expect(shown(view)).toEqual([41]);
});

const toPlayer = () => fireEvent.click(document.querySelectorAll('.dmg-modeseg button')[1]!);
const damagePlayer = () => document.querySelector('.dmg-playerhead')?.getAttribute('data-actor-id');

it.each(['cooldowns', 'damage'])('picks the same Damage taken player when %s arrive first', async (first) => {
  const casts = deferred<EncounterCooldownTimeline>();
  const hits = deferred<EncounterDamageTimeline>();
  vi.mocked(api.encounterCooldowns).mockReturnValue(casts.promise);
  vi.mocked(api.damageTimeline).mockReturnValue(hits.promise);
  render(<EncounterView {...props} initialSection="damage" />);
  await act(async () => {});
  if (first === 'cooldowns') await casts.resolve(cooldowns());
  await hits.resolve(damage());
  if (first === 'damage') await casts.resolve(cooldowns());
  toPlayer();
  expect(damagePlayer()).toBe(String(priest));
});

it.each(['pending', 'failed'])('still offers a Damage taken player while cooldowns are %s, and keeps them', async (state) => {
  const casts = deferred<EncounterCooldownTimeline>();
  vi.mocked(api.encounterCooldowns).mockReturnValue(casts.promise);
  render(<EncounterView {...props} initialSection="damage" />);
  await act(async () => {});
  if (state === 'failed') await casts.reject(new Error('503'));
  toPlayer();
  const opened = damagePlayer();
  expect(opened).toBeTruthy();
  if (state === 'pending') await casts.resolve(cooldowns());
  expect(damagePlayer()).toBe(opened);
});
