import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import {
  buildDamageMechanics, buildDeathDetail, buildDeathList, buildEncounterCooldownTimeline,
  buildEncounterDamageTimeline, deathRecord, normalizeDamageTaken,
  type DeathReport, type EncounterDamageTimeline, type EncounterDeaths, type ReportMeta,
} from '@raid/core';
import bossRows from '../../server/test/fixtures/raid/boss-row.json';
import fatalHits from '../../server/test/fixtures/raid/fatal-hits.json';
import capture from '../../server/test/fixtures/raid/damage-cache.json';
import { api } from '../src/api.js';
import { App } from '../src/App.js';
import { EncounterView, type EncounterViewProps } from '../src/components/EncounterView.js';

vi.mock('../src/api.js', () => ({
  UNAUTHORIZED_EVENT: 'prt:unauthorized',
  api: {
    report: vi.fn(), abilities: vi.fn(), encounterCooldowns: vi.fn(), encounterDeaths: vi.fn(), deathDetail: vi.fn(),
    damageMechanics: vi.fn(), damageTimeline: vi.fn(),
  },
}));

// Midnight Falls, two lives on the same pull. Each impact precedes its death marker.
const { code, encounterID, report: { title, startTime, endTime, fights, masterData } } = capture;
const encounter = { encounterID, difficulty: 5 };
const boss = { encounterID, encounterName: 'Midnight Falls' };
const report: ReportMeta = {
  code, title, startTime, endTime, actors: masterData.actors, abilities: masterData.abilities,
  encounters: [{ ...encounter, kind: 'raid', name: boss.encounterName, pulls: fights }],
};
const group = report.encounters[0]!;
const { actors } = report;
const resolve = (id: number) => report.abilities.find((a) => a.gameID === id);
const actorName = (id: number) => actors.find((a) => a.id === id)?.name;
const deathsByPull = new Map(fights.map((fight) => [
  fight.id, capture.deaths.filter((d) => d.fight === fight.id).map((d) => deathRecord(d, fight.startTime)!),
]));
const cooldowns = buildEncounterCooldownTimeline(group, actors, new Map(), () => undefined, { deathsByPull });
const list = buildDeathList({
  encounter: group, actors, markersByFight: deathsByPull, resolveAbility: resolve,
  entriesByFight: new Map(), castsByFight: new Map(), kit: [],
});
const firstKey = '5:15:56643';
const secondKey = '5:15:89589';
function detail(key: string) {
  const death = list.deaths.find((d) => d.key === key)!;
  const fightStart = fights.find((fight) => fight.id === death.pullId)!.startTime;
  return buildDeathDetail({
    death, fightStart, deathTs: fightStart + death.offsetMs, encounterName: group.name,
    damageEvents: capture.damageEvents, resolveAbility: resolve, actorName,
    buffEvents: [], victimCasts: [], externalsOnVictim: [], kit: [],
  });
}

const fracture = 1251789;
const mechanics = buildDamageMechanics({ entries: capture.tables.scoped, resolve })
  .filter((m) => [1249797, 1254076, fracture].includes(m.abilityId));
function damage(ids: number[]) {
  const marksByPull = new Map(fights.map((fight) => {
    const events = capture.damageEvents.filter((e) => e.fight === fight.id && ids.includes(e.abilityGameID));
    return [fight.id, normalizeDamageTaken(events, {
      pullId: fight.id, pullStart: fight.startTime, deaths: deathsByPull.get(fight.id),
      isPlayer: (id) => fight.friendlyPlayers.includes(id), resolve, actorName,
    })];
  }));
  return buildEncounterDamageTimeline({ encounter: group, actors, mechanics, marksByPull, deathsByPull });
}

// Obsolete requests can still resolve even when the client aborted them.
function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((done) => { resolve = done; });
  return { promise, resolve: (value: T) => act(async () => resolve(value)) };
}

const firstRow = /Pull 2, death 1.*Heaven's Glaives/;
const secondRow = /Pull 2, death 2.*Cosmic Fracture/;
const lethalHit = 'Cosmic Fracture, 1:29.520, 89619 taken, lethal';
const click = (name: string | RegExp) => fireEvent.click(screen.getByRole('button', { name }));
const drawer = () => within(screen.getByRole('dialog', { name: 'Death detail' }));
const props: EncounterViewProps = { report, encounter, initialSection: 'deaths', onSelectEncounter: vi.fn() };

beforeEach(() => {
  vi.resetAllMocks();
  vi.mocked(api.abilities).mockResolvedValue([]);
  vi.mocked(api.encounterCooldowns).mockResolvedValue(cooldowns);
  vi.mocked(api.encounterDeaths).mockResolvedValue(list);
  vi.mocked(api.deathDetail).mockImplementation(async (_, __, key) => detail(key));
  vi.mocked(api.damageMechanics).mockResolvedValue({ ...boss, mechanics });
  vi.mocked(api.damageTimeline).mockImplementation(async (_, __, ids) => damage(ids));
});
afterEach(() => {
  cleanup();
  window.history.replaceState(null, '', '/');
});

it.each([
  ['/deaths/player/9999', 'All deaths', 'deaths'],
  ['/deaths/player/15/death/4:15:56643', 'All deaths', 'deaths'],
  ['/damage/pull/9999/abilities/1254076', 'First pull', 'damage/pull/4/abilities/1254076'],
  ['/damage/player/9999/abilities/1254076', 'First pull', 'damage/pull/4/abilities/1254076'],
])('keeps a stale link %s out of another player’s results until recovery', async (tail, action, expected) => {
  vi.mocked(api.report).mockResolvedValue(report);
  const path = `/${code}/encounter/${encounterID}/mythic`;
  window.history.replaceState(null, '', path + tail);
  render(<App />);
  await screen.findByRole('alert');
  expect(window.location.pathname).toBe(path + tail);
  expect(api.encounterDeaths).not.toHaveBeenCalled();
  expect(api.deathDetail).not.toHaveBeenCalled();
  expect(api.damageTimeline).not.toHaveBeenCalled();
  expect(screen.queryByText('No deaths.')).toBeNull();
  click(action);
  if (action === 'All deaths') await screen.findByRole('button', { name: firstRow });
  else {
    await screen.findByText(/players hit/);
    expect(document.querySelector('.dmg-pullhead')?.getAttribute('data-pull-id')).toBe('4');
  }
  expect(window.location.pathname).toBe(`${path}/${expected}`);
});

it('waits for Retry on a failed list and keeps the selected summary through a detail retry', async () => {
  vi.mocked(api.encounterDeaths).mockRejectedValueOnce(new Error('Too many requests from this connection.'));
  vi.mocked(api.deathDetail).mockRejectedValueOnce(new Error('Detail unavailable'));
  render(<EncounterView {...props} />);
  expect((await screen.findByRole('alert')).textContent).toContain('Try again in a minute.');
  expect(api.encounterDeaths).toHaveBeenCalledOnce();
  click('Retry');
  fireEvent.click(await screen.findByRole('button', { name: firstRow }));
  await drawer().findByRole('alert');
  expect(drawer().getByRole('link', { name: "Heaven's Glaives" })).toBeTruthy();
  expect(api.deathDetail).toHaveBeenCalledOnce();
  click('Retry');
  await drawer().findByRole('row', { name: /Killing blow, 17 ms before death.*108,013/ });
  expect(vi.mocked(api.deathDetail).mock.calls.map((call) => call[2])).toEqual([firstKey, firstKey]);
  expect(api.encounterDeaths).toHaveBeenCalledTimes(2);
  expect(screen.queryByRole('alert')).toBeNull();
});

it('keeps the second life selected when the first finishes late, then compares just its fatal effect', async () => {
  const late = deferred<DeathReport>();
  vi.mocked(api.deathDetail).mockReturnValueOnce(late.promise);
  const sync = vi.fn();
  render(<EncounterView {...props} onRouteSync={sync} />);
  fireEvent.click(await screen.findByRole('button', { name: firstRow }));
  click(secondRow);
  await drawer().findByRole('row', { name: /Killing blow, 69 ms before death.*89,619/ });
  await late.resolve(detail(firstKey));
  expect(drawer().getByRole('link', { name: 'Cosmic Fracture' })).toBeTruthy();
  expect(api.damageMechanics).not.toHaveBeenCalled();
  click('Compare damage');
  const hit = await screen.findByRole('button', { name: lethalHit });
  expect(screen.queryByRole('dialog')).toBeNull();
  expect(vi.mocked(api.damageTimeline).mock.calls.map((call) => call[2])).toEqual([[fracture]]);
  expect(screen.getByRole('button', { name: 'Cosmic Fracture', pressed: true })).toBeTruthy();
  expect(screen.getByRole('button', { name: 'Shattered Sky', pressed: false })).toBeTruthy();
  fireEvent.click(hit);
  click('Death details');
  expect(drawer().getByRole('row', { name: /Killing blow, 69 ms before death/ })).toBeTruthy();
  expect(api.deathDetail).toHaveBeenCalledTimes(2);
  expect(sync).toHaveBeenCalledWith(expect.objectContaining({ section: 'deaths', deathKey: firstKey }), 'push');
  expect(sync).toHaveBeenCalledWith(expect.objectContaining({ section: 'deaths', deathKey: secondKey }), 'replace');
  expect(sync).toHaveBeenCalledWith({ section: 'damage', actorId: 15, abilityIds: [fracture] }, 'push');
});

it('counts one attended pull for a four-hit volley, and only the linked death', async () => {
  const route = { seq: 1, section: 'damage' as const, actorId: 15, abilityIds: [1254076] };
  render(<EncounterView {...props} initialSection="damage" initialActorId={15} routeNav={route} />);
  await screen.findByText('Hit on 1/1 pull');
  expect(screen.getAllByRole('button', { name: /Heaven's Glaives, 0:56/ })).toHaveLength(4);
  expect(screen.getByText('1 death')).toBeTruthy();
  click('None');
  expect(screen.queryByText('1 death')).toBeNull();
  expect(screen.queryByText(/Hit on/)).toBeNull();
});

it.each([[37, 'P2'], [38, 'Pull']] as const)('keeps the originating pull %i in view after a player jump', async (id, anchor) => {
  // The Altar priest attended all four fights. Only the second ended before P2.
  const meta = bossRows.cases.find((entry) => entry.meta.encounters[0]?.encounterID === 3429)!.meta;
  const priest = fatalHits[0]!.actors.find((a) => a.id === 138)!;
  const group = meta.encounters[0]!;
  const altar = { ...group, pulls: group.pulls.map((f) => ({ ...f, friendlyPlayers: [priest.id] })) };
  const actors = [priest, ...meta.actors];
  const report = { ...meta, actors, encounters: [altar] } as ReportMeta;
  const encounter = { encounterID: altar.encounterID, difficulty: altar.difficulty };
  vi.mocked(api.encounterCooldowns).mockResolvedValue(buildEncounterCooldownTimeline(altar, actors, new Map(), () => undefined));
  vi.mocked(api.damageMechanics).mockResolvedValue({ ...encounter, encounterName: altar.name, mechanics: [] });
  vi.mocked(api.damageTimeline).mockResolvedValue(buildEncounterDamageTimeline({
    encounter: altar, actors, mechanics: [], marksByPull: new Map(), deathsByPull: new Map(),
  }));
  const routeNav = { seq: 1, section: 'damage' as const, actorId: priest.id, abilityIds: [] };
  const { container } = render(<EncounterView {...props} report={report} encounter={encounter} initialSection="damage"
    initialActorId={priest.id} initialPullId={id} routeNav={routeNav} />);
  fireEvent.click(await screen.findByRole('button', { name: 'P2' }));
  expect(container.querySelector('[data-jump-id="38"]')).toBeNull();
  fireEvent.click(within(container.querySelector('.dmg-modeseg')!).getByRole('button', { name: 'Pull' }));
  fireEvent.click(container.querySelector('[data-jump-id="138"]')!);
  expect(within(container.querySelector('.align-bar')!).getByRole('button', { pressed: true }).textContent).toBe(anchor);
  expect(document.activeElement?.getAttribute('data-jump-id')).toBe(String(id));
});

it('counts only listed damage effects when a link includes a same-name cast ID', async () => {
  const routeNav = { seq: 1, section: 'damage' as const, actorId: 15, abilityIds: [1253915, 1254076, 1249797] };
  render(<EncounterView {...props} initialSection="damage" initialActorId={15} routeNav={routeNav} />);
  expect(await screen.findByText(/Heaven's Glaives #1253915/)).toBeTruthy();
  expect(screen.getByRole('button', { name: 'Mechanics 2 of 3 selected' })).toBeTruthy();
  expect(screen.getByText('Hit on 1/1 pull')).toBeTruthy();
  expect(screen.getByRole('button', { name: 'All' }).hasAttribute('disabled')).toBe(false);
  click('All');
  await screen.findByRole('button', { name: 'Mechanics All selected' });
  expect(screen.queryByText(/Heaven's Glaives #1253915/)).toBeNull();
});

it('keeps raid names and attendance when cooldowns and player roles are unavailable', async () => {
  vi.mocked(api.encounterCooldowns).mockRejectedValue(new Error('Cooldowns unavailable'));
  const route = { seq: 1, section: 'damage' as const, pullId: 5, abilityIds: [1254076] };
  const { container } = render(<EncounterView {...props} initialSection="damage" initialPullId={5} routeNav={route} />);
  await screen.findByText(/players hit/);
  const toggle = container.querySelector('.dmg-modeseg') as HTMLElement;
  fireEvent.click(within(toggle).getByRole('button', { name: 'Player' }));
  const roster = container.querySelector('.roster') as HTMLElement;
  fireEvent.click(within(roster).getByRole('button', { name: 'Player 15' }));
  expect(screen.getByText('Hit on 1/1 pull')).toBeTruthy();
  expect(container.querySelector('.dmg-playerhead')?.textContent).toContain('Player 15');
  expect(within(roster).getByText('Role unknown')).toBeTruthy();
  expect(screen.getByRole('alert').textContent).toContain('cooldown timeline');
});

it('drops a delayed list after the report grows and refreshes the open death without closing it', async () => {
  const lateList = deferred<EncounterDeaths>();
  const lateDetail = deferred<DeathReport>();
  vi.mocked(api.encounterDeaths).mockReturnValueOnce(lateList.promise);
  vi.mocked(api.deathDetail).mockReturnValueOnce(lateDetail.promise);
  const earlier = { ...report, endTime: startTime + fights[0]!.endTime, encounters: [{ ...group, pulls: fights.slice(0, 1) }] };
  const { rerender } = render(<EncounterView {...props} report={earlier} />);
  rerender(<EncounterView {...props} />);
  await screen.findByRole('button', { name: secondRow });
  const oldDeaths = list.deaths.filter((d) => d.pullNumber === 1);
  await lateList.resolve({ ...boss, deaths: oldDeaths, totalDeaths: oldDeaths.length });
  click(secondRow);
  expect(drawer().getByRole('status')).toBeTruthy();
  click(/Refresh/);
  await drawer().findByRole('table');
  await lateDetail.resolve({ ...detail(secondKey), recentDamage: [] });
  expect(api.encounterDeaths).toHaveBeenLastCalledWith(code, encounter, expect.objectContaining({ fresh: true }));
  expect(api.deathDetail).toHaveBeenLastCalledWith(code, encounter, secondKey, expect.objectContaining({ fresh: true }));
  expect(drawer().getByRole('row', { name: /Killing blow, 69 ms before death.*89,619/ })).toBeTruthy();
});

it('retries only failed damage marks and keeps a deep-linked pull and mechanic through Refresh', async () => {
  const route = { seq: 1, section: 'damage' as const, pullId: 5, abilityIds: [fracture] };
  vi.mocked(api.damageTimeline).mockRejectedValueOnce(new Error('Warcraft Logs rate limit reached.'));
  const late = deferred<EncounterDamageTimeline>();
  vi.mocked(api.damageTimeline).mockReturnValueOnce(late.promise);
  render(<EncounterView {...props} initialSection="damage" initialPullId={5} routeNav={route} />);
  expect((await screen.findByRole('alert')).textContent).toContain('hourly limit');
  expect(api.damageTimeline).toHaveBeenCalledOnce();
  click('Retry');
  expect(api.damageMechanics).toHaveBeenCalledOnce();
  expect(api.damageTimeline).toHaveBeenCalledTimes(2);
  click(/Refresh/);
  await screen.findByRole('button', { name: lethalHit });
  const old = damage([fracture]);
  await late.resolve({ ...old, pulls: old.pulls.slice(0, 1) });
  expect(screen.getByRole('button', { name: lethalHit })).toBeTruthy();
  expect(screen.queryByRole('alert')).toBeNull();
  expect(vi.mocked(api.damageTimeline).mock.calls.map((call) => call[2])).toEqual([[fracture], [fracture], [fracture]]);
  expect(api.damageTimeline).toHaveBeenLastCalledWith(code, encounter, [fracture], expect.objectContaining({ fresh: true }));
});

async function traverse(delta: number) {
  await act(async () => {
    const popped = new Promise<void>((done) => window.addEventListener('popstate', () => done(), { once: true }));
    window.history.go(delta);
    await popped;
  });
}

it('restores an empty mechanic selection on Back and the same life on Forward after a late detail', async () => {
  const pending = deferred<DeathReport>();
  vi.mocked(api.report).mockResolvedValue(report);
  vi.mocked(api.deathDetail).mockReturnValueOnce(pending.promise);
  const base = `/${code}/encounter/${encounterID}/mythic`;
  const empty = `${base}/damage/player/15/abilities/none`;
  const death = `${base}/deaths/player/15/death/${secondKey}`;
  window.history.replaceState(null, '', empty);
  window.history.pushState(null, '', death);
  render(<App />);
  await screen.findByRole('link', { name: 'Cosmic Fracture' });
  expect(api.deathDetail).toHaveBeenCalledWith(code, encounter, secondKey, expect.anything());
  await traverse(-1);
  await screen.findByRole('button', { name: 'Shattered Sky', pressed: false });
  await pending.resolve(detail(secondKey));
  expect(window.location.pathname).toBe(empty);
  expect(screen.queryByRole('dialog')).toBeNull();
  expect(vi.mocked(api.damageTimeline).mock.calls.map((call) => call[2])).toEqual([[]]);
  await traverse(1);
  expect(window.location.pathname).toBe(death);
  expect(drawer().getByRole('row', { name: /Killing blow, 69 ms before death/ })).toBeTruthy();
  expect(api.deathDetail).toHaveBeenCalledOnce();
  expect(api.report).toHaveBeenCalledOnce();
});

it.each(['pull', 'death'] as const)('opens a missing %s when its pull arrives on the next poll', async (kind) => {
  const earlier = { ...report, endTime: startTime + fights[0]!.endTime, encounters: [{ ...group, pulls: fights.slice(0, 1) }] };
  const target = kind === 'pull'
    ? { section: 'damage' as const, pullId: 5, abilityIds: [fracture] }
    : { section: 'deaths' as const, actorId: 15, deathKey: secondKey };
  const nav = { ...target, seq: 1 };
  const sync = vi.fn();
  const linked = { ...props, initialSection: target.section, routeNav: nav, onRouteSync: sync };
  const view = render(<EncounterView {...linked} report={earlier} />);
  await screen.findByRole('alert');
  expect(sync).not.toHaveBeenCalled();
  expect(api.damageTimeline).not.toHaveBeenCalled();
  expect(api.deathDetail).not.toHaveBeenCalled();

  view.rerender(<EncounterView {...linked} report={report} />);
  if (kind === 'pull') {
    await screen.findByRole('button', { name: lethalHit });
    expect(view.container.querySelector('.dmg-pullhead')?.getAttribute('data-pull-id')).toBe('5');
    expect(api.damageTimeline).toHaveBeenCalledOnce();
  } else {
    await drawer().findByRole('row', { name: /Killing blow, 69 ms before death/ });
    expect(api.deathDetail).toHaveBeenCalledWith(code, encounter, secondKey, expect.anything());
  }
  expect(screen.queryByRole('alert')).toBeNull();
  for (const [route] of sync.mock.calls) expect(route).toEqual(target);
  expect(sync).toHaveBeenCalled();
});

it('never substitutes the first cached pull while the linked live pull is still loading', async () => {
  const earlier = { ...report, endTime: startTime + fights[0]!.endTime, encounters: [{ ...group, pulls: fights.slice(0, 1) }] };
  const result = damage([fracture]);
  const pending = deferred<EncounterDamageTimeline>();
  vi.mocked(api.damageTimeline).mockResolvedValueOnce({ ...result, pulls: result.pulls.slice(0, 1) })
    .mockReturnValueOnce(pending.promise);
  const nav = { section: 'damage' as const, pullId: 4, abilityIds: [fracture], seq: 1 };
  const view = render(<EncounterView {...props} initialSection="damage" report={earlier} routeNav={nav} />);
  await screen.findByText(/players hit/);
  const shownPull = () => view.container.querySelector('.dmg-pullhead')?.getAttribute('data-pull-id');
  expect(shownPull()).toBe('4');
  const next = { ...nav, seq: 2, pullId: 5 };
  await act(async () => view.rerender(<EncounterView {...props} initialSection="damage" routeNav={next} />));
  expect(shownPull()).toBeUndefined();
  expect(screen.getByText('Loading damage…')).toBeTruthy();
  expect(screen.queryByText(/players hit/)).toBeNull();
  await pending.resolve(result);
  expect(shownPull()).toBe('5');
  expect(screen.getByRole('button', { name: lethalHit })).toBeTruthy();
});

it.each([
  ['deaths/player/15/death/5:25:89589', 'All deaths'],
  ['damage/abilities/', 'First pull'],
])('recovers an invalid target within its encounter for %s', async (tail, action) => {
  vi.mocked(api.report).mockResolvedValue(report);
  const path = `/${code}/encounter/${encounterID}/mythic/${tail}`;
  window.history.replaceState(null, '', path);
  render(<App />);
  await act(async () => {});
  expect(window.location.pathname).toBe(path);
  expect(screen.getByRole('alert').textContent).toContain('This link is incomplete or invalid.');
  expect(api.deathDetail).not.toHaveBeenCalled();
  expect(api.damageTimeline).not.toHaveBeenCalled();
  expect(api.encounterDeaths).not.toHaveBeenCalled();
  await act(async () => click(action));
  expect(screen.queryByRole('alert')).toBeNull();
  expect(window.location.pathname).not.toBe(path);
  expect(api.report).toHaveBeenCalledOnce();
  expect(api.deathDetail).not.toHaveBeenCalled();
  if (action === 'All deaths') expect(screen.getByRole('button', { name: firstRow })).toBeTruthy();
  else expect(screen.getByText(/players hit/)).toBeTruthy();
});

it.each(['empty', 'missing', 'malformed'])('keeps a player link intact when attendance is %s', async (state) => {
  const first = { ...fights[0]!, friendlyPlayers: [] };
  if (state === 'missing') Reflect.deleteProperty(first, 'friendlyPlayers');
  if (state === 'malformed') Object.assign(first, { friendlyPlayers: '9999' });
  const incomplete = { ...group, pulls: [first, fights[1]!] };
  vi.mocked(api.report).mockResolvedValue({ ...report, encounters: [incomplete] });
  const path = `/${code}/encounter/${encounterID}/mythic/damage/player/9999/abilities/1254076`;
  window.history.replaceState(null, '', path);
  render(<App />);
  await act(async () => {});
  expect(window.location.pathname).toBe(path);
  expect(screen.getByRole('alert').textContent).toContain('The log hasn’t confirmed this player’s attendance.');
  expect(api.damageTimeline).not.toHaveBeenCalled();
  click('First pull');
  await screen.findByText(/players hit/);
  expect(window.location.pathname).toBe(path.replace('player/9999', 'pull/4'));
});

it('keeps a confirmed actor ID even when player metadata has not arrived', async () => {
  const partial = { ...report, actors: actors.filter((a) => a.id !== 15) };
  const nav = { seq: 1, section: 'damage' as const, actorId: 15, abilityIds: [fracture] };
  const pending = deferred<EncounterDamageTimeline>();
  vi.mocked(api.damageTimeline).mockReturnValueOnce(pending.promise);
  vi.mocked(api.encounterCooldowns).mockReturnValueOnce(new Promise(() => {}));
  const sync = vi.fn();
  render(<EncounterView {...props} initialSection="damage" initialActorId={15} report={partial}
    routeNav={nav} onRouteSync={sync} />);
  await act(async () => {});
  await pending.resolve(damage([fracture]));
  expect(screen.getByRole('button', { name: lethalHit })).toBeTruthy();
  for (const [route] of sync.mock.calls) expect(route.actorId).toBe(15);
});

it('preserves an explicit empty filter before either cold damage request finishes', async () => {
  const path = `/${code}/encounter/${encounterID}/mythic/damage/player/15/abilities/none`;
  window.history.replaceState(null, '', path);
  vi.mocked(api.report).mockResolvedValue(report);
  vi.mocked(api.damageMechanics).mockReturnValueOnce(new Promise(() => {}));
  vi.mocked(api.damageTimeline).mockReturnValueOnce(new Promise(() => {}));
  render(<App />);
  await screen.findByText('Loading damage…');
  expect(api.damageTimeline).toHaveBeenCalledWith(code, encounter, [], expect.anything());
  expect(window.location.pathname).toBe(path);
});

it('closes the lethal hit inspector when Back restores the pull view', async () => {
  vi.mocked(api.report).mockResolvedValue(report);
  const base = `/${code}/encounter/${encounterID}/mythic/damage`;
  window.history.replaceState(null, '', `${base}/pull/5/abilities/${fracture}`);
  window.history.pushState(null, '', `${base}/player/15/abilities/${fracture}`);
  render(<App />);
  fireEvent.click(await screen.findByRole('button', { name: lethalHit }));
  await screen.findByText('Death details');
  await traverse(-1);
  expect(document.querySelector('.dmg-pullhead')?.getAttribute('data-pull-id')).toBe('5');
  expect(screen.queryByRole('dialog')).toBeNull();
  expect(api.deathDetail).not.toHaveBeenCalled();
});

it('closes repeated drawer visits without adding duplicate Back steps', async () => {
  vi.mocked(api.report).mockResolvedValue(report);
  const base = `/${code}/encounter/${encounterID}/mythic`;
  const before = base + '/damage/player/15/abilities/none';
  const listPath = base + '/deaths';
  window.history.replaceState(null, '', before);
  window.history.pushState(null, '', listPath);
  render(<App />);
  await screen.findByRole('button', { name: firstRow });
  for (const row of [firstRow, secondRow]) {
    click(row);
    await drawer().findByRole('table');
    fireEvent.click(drawer().getByRole('button', { name: 'Close' }));
    await waitFor(() => expect(window.location.pathname).toBe(listPath));
    expect(screen.queryByRole('dialog')).toBeNull();
  }
  await traverse(-1);
  expect(window.location.pathname).toBe(before);
  await traverse(1);
  expect(window.location.pathname).toBe(listPath);
  await traverse(1);
  expect(window.location.pathname).toBe(`${listPath}/death/${secondKey}`);
  expect(drawer().getByRole('link', { name: 'Cosmic Fracture' })).toBeTruthy();
});

it('keeps one history entry while switching deaths and closes a direct link in place', async () => {
  vi.mocked(api.report).mockResolvedValue(report);
  const listPath = `/${code}/encounter/${encounterID}/mythic/deaths`;
  window.history.replaceState(null, '', listPath + '/death/' + secondKey);
  const length = window.history.length;
  render(<App />);
  await screen.findByRole('dialog');
  fireEvent.click(drawer().getByRole('button', { name: 'Close' }));
  expect(window.location.pathname).toBe(listPath);
  expect(window.history.length).toBe(length);
  click(firstRow);
  const afterOpen = window.history.length;
  click(secondRow);
  expect(window.location.pathname).toBe(listPath + '/death/' + secondKey);
  expect(window.history.length).toBe(afterOpen);
  await traverse(-1);
  expect(window.location.pathname).toBe(listPath);
  expect(screen.queryByRole('dialog')).toBeNull();
});

it('requires a visible raid group before offering damage comparison on a legacy player link', async () => {
  // A gated encounter is absent from visible metadata. Its legacy link can still have a timeline.
  const filtered = { ...report, encounters: [] };
  render(<EncounterView {...props} report={filtered} initialSection="byPlayer" initialActorId={15} />);
  const skulls = await screen.findAllByRole('button', { name: /Death details at/ });
  fireEvent.click(skulls.at(-1)!);
  await drawer().findByRole('table');
  expect(drawer().queryByRole('button', { name: 'Compare damage' })).toBeNull();
  expect(screen.queryByRole('button', { name: 'Damage taken' })).toBeNull();
  expect(api.damageMechanics).not.toHaveBeenCalled();
});

const raidPath = `/${code}/encounter/${encounterID}/mythic`;
const previousGroup = { ...group, pulls: fights.slice(0, 1) };
const previousReport = { ...report, endTime: startTime + fights[0]!.endTime, encounters: [previousGroup] };
const previousCooldowns = buildEncounterCooldownTimeline(previousGroup, actors, new Map(), () => undefined, { deathsByPull });

async function compareAfterPullArrives() {
  // A new death can be available from the encounter before the report itself catches up.
  vi.mocked(api.report).mockResolvedValue(previousReport);
  vi.mocked(api.encounterCooldowns).mockResolvedValueOnce(previousCooldowns);
  vi.mocked(api.encounterDeaths).mockResolvedValueOnce(buildDeathList({
    encounter: previousGroup, actors, markersByFight: deathsByPull, resolveAbility: resolve,
    entriesByFight: new Map(), castsByFight: new Map(), kit: [],
  }));
  window.history.replaceState(null, '', raidPath + '/deaths');
  render(<App />);
  await screen.findByRole('button', { name: /Latest pull/ });
  expect(screen.queryByRole('button', { name: secondRow })).toBeNull();
  click(/Refresh/);
  fireEvent.click(await screen.findByRole('button', { name: secondRow }));
  await drawer().findByRole('table');
  click('Compare damage');
  const hit = await screen.findByRole('button', { name: lethalHit });
  expect(hit.getAttribute('aria-current')).toBe('true');
  return hit;
}

it.each(['mode', 'label'])('keeps the new death’s fight when switching to its pull by %s', async (action) => {
  const hit = await compareAfterPullArrives();
  if (action === 'mode') {
    fireEvent.click(within(document.querySelector<HTMLElement>('.dmg-modeseg')!).getByRole('button', { name: 'Pull' }));
  } else {
    fireEvent.click(hit.closest('.tl-row')!.querySelector('.tl-label')!);
  }
  expect(document.querySelector('.dmg-pullhead')?.getAttribute('data-pull-id')).toBe('5');
  expect(window.location.pathname).toBe(raidPath + '/damage/pull/5/abilities/' + fracture);
});

it('shares the selected damage pull and restores it on Back while cooldowns and metadata lag', async () => {
  vi.mocked(api.report).mockResolvedValue(previousReport);
  vi.mocked(api.encounterCooldowns).mockResolvedValue(previousCooldowns);
  const full = damage([fracture]);
  vi.mocked(api.damageTimeline).mockResolvedValueOnce({ ...full, pulls: full.pulls.slice(0, 1) });
  window.history.replaceState(null, '', raidPath + '/damage/pull/4/abilities/' + fracture);
  const view = render(<App />);
  await screen.findByText(/players hit/);
  click(/Refresh/);
  await waitFor(() => expect(view.container.querySelectorAll('.pull-row')).toHaveLength(2));
  fireEvent.click(view.container.querySelectorAll('.pull-row')[1]!);
  expect(window.location.pathname).toBe(raidPath + '/damage/pull/5/abilities/' + fracture);
  const hit = await screen.findByRole('button', { name: lethalHit });
  fireEvent.click(hit.closest('.tl-row')!.querySelector('.tl-label')!);
  expect(window.location.pathname).toBe(raidPath + '/damage/player/15/abilities/' + fracture);
  await traverse(-1);
  expect(window.location.pathname).toBe(raidPath + '/damage/pull/5/abilities/' + fracture);
  expect(screen.queryByRole('alert')).toBeNull();
  expect(api.damageTimeline).toHaveBeenCalledTimes(2);
  expect(view.container.querySelector('.dmg-pullhead')?.getAttribute('data-pull-id')).toBe('5');
});

it('does not validate a removed pull against damage retained from the previous report', async () => {
  const nav = { section: 'damage' as const, pullId: 5, abilityIds: [fracture], seq: 1 };
  const opts = { ...props, initialSection: nav.section, routeNav: nav };
  const view = render(<EncounterView {...opts} />);
  await screen.findByRole('button', { name: lethalHit });

  view.rerender(<EncounterView {...opts} report={previousReport} routeNav={{ ...nav, seq: 2 }} />);
  expect(screen.getByRole('alert').textContent).toContain('linked pull');
  expect(screen.queryByRole('button', { name: lethalHit })).toBeNull();
  expect(api.damageTimeline).toHaveBeenCalledOnce();
});

it('keeps a damage selection by fight ID while an earlier cooldown preview is on screen', async () => {
  const pending = deferred<typeof cooldowns>();
  vi.mocked(api.encounterCooldowns).mockImplementationOnce(async (_, __, opts) => {
    opts?.onPreview?.({ ...previousCooldowns, readyPullIds: [4] });
    return pending.promise;
  });
  const route = { section: 'damage' as const, pullId: 5, abilityIds: [fracture], seq: 1 };
  const view = render(<EncounterView {...props} initialSection="damage" routeNav={route} />);
  await screen.findByRole('button', { name: lethalHit });
  fireEvent.click(screen.getAllByRole('button', { name: 'Player' })[0]!);
  fireEvent.click(screen.getAllByRole('button', { name: 'Pull' })[0]!);
  expect(view.container.querySelectorAll('.tl-row')).toHaveLength(0);
  expect(screen.getByRole('status').textContent).toContain('Loading pull');
  const updated = { ...report, snapshot: 'upload-2' };
  await act(async () => view.rerender(<EncounterView {...props} initialSection="damage" routeNav={route} report={updated} />));
  expect(vi.mocked(api.encounterCooldowns).mock.calls[0]![2]?.signal?.aborted).toBe(true);
  await pending.resolve(previousCooldowns);
  expect(view.container.querySelector('.bypull-head')?.textContent).toContain(cooldowns.pulls[1]!.label);
  expect(view.container.querySelectorAll('.tl-row').length).toBeGreaterThan(0);
});

it('shows the pull result once when moving between damage and cooldowns', async () => {
  const route = { section: 'damage' as const, pullId: 5, abilityIds: [fracture], seq: 1 };
  const view = render(<EncounterView {...props} initialSection="damage" routeNav={route} />);
  await screen.findByRole('button', { name: lethalHit });
  const expectSingleResult = () => {
    const head = view.container.querySelector('.bypull-head')!;
    expect(head.textContent).toContain(cooldowns.pulls[1]!.label);
    expect(head.textContent?.match(/%/g)).toHaveLength(1);
  };
  expectSingleResult();
  fireEvent.click(screen.getAllByRole('button', { name: 'Pull' })[0]!);
  expect(view.container.querySelector('.dmg-pullhead')).toBeNull();
  expectSingleResult();
});

it('keeps old cooldown rows offscreen while waiting for the selected fight', async () => {
  const pending = deferred<typeof cooldowns>();
  vi.mocked(api.encounterCooldowns).mockResolvedValueOnce(previousCooldowns).mockReturnValueOnce(pending.promise);
  const route = { section: 'damage' as const, pullId: 4, abilityIds: [fracture], seq: 1 };
  const view = render(<EncounterView {...props} initialSection="damage" routeNav={route} report={previousReport} />);
  await screen.findByText(/players hit/);
  view.rerender(<EncounterView {...props} initialSection="damage" routeNav={{ ...route, seq: 2, pullId: 5 }} />);
  await screen.findByRole('button', { name: lethalHit });
  fireEvent.click(screen.getAllByRole('button', { name: 'Pull' })[0]!);
  expect(view.container.querySelectorAll('.tl-row')).toHaveLength(0);
  expect(screen.getByRole('status').textContent).toContain('Loading pull');
  await pending.resolve(cooldowns);
  expect(view.container.querySelector('.bypull-head')?.textContent).toContain(cooldowns.pulls[1]!.label);
  expect(view.container.querySelectorAll('.tl-row').length).toBeGreaterThan(0);
});

it('reopens the confirmed death on Back before the next metadata poll', async () => {
  vi.mocked(api.encounterCooldowns).mockResolvedValue(previousCooldowns);
  await compareAfterPullArrives();
  await traverse(-1);
  expect(screen.queryByRole('alert')).toBeNull();
  expect(drawer().getByRole('link', { name: 'Cosmic Fracture' })).toBeTruthy();
  expect(window.location.pathname).toBe(raidPath + '/deaths/death/' + secondKey);
  expect(api.report).toHaveBeenCalledOnce();
});

it.each(['damage', 'deaths'])('resolves a waiting %s link from refreshed pulls without waiting for a poll', async (section) => {
  vi.mocked(api.report).mockResolvedValue(previousReport);
  vi.mocked(api.encounterCooldowns).mockResolvedValueOnce(previousCooldowns);
  const path = raidPath + (section === 'damage' ? '/damage/pull/5/abilities/' + fracture : '/deaths/death/' + secondKey);
  window.history.replaceState(null, '', path);
  render(<App />);
  await screen.findByRole('alert');
  expect(api.damageTimeline).not.toHaveBeenCalled();
  expect(api.deathDetail).not.toHaveBeenCalled();
  click(/Refresh/);
  if (section === 'damage') {
    await screen.findByRole('button', { name: lethalHit });
    expect(document.querySelector('.dmg-pullhead')?.getAttribute('data-pull-id')).toBe('5');
  } else {
    await screen.findByRole('link', { name: 'Cosmic Fracture' });
  }
  expect(screen.queryByRole('alert')).toBeNull();
  expect(window.location.pathname).toBe(path);
  expect(api.encounterCooldowns).toHaveBeenCalledTimes(2);
  expect(api.report).toHaveBeenCalledOnce();
});

it('keeps a missing link recoverable if the refreshed fight still lacks its victim', async () => {
  vi.mocked(api.report).mockResolvedValue(previousReport);
  window.history.replaceState(null, '', raidPath + '/deaths/death/5:9999:89589');
  render(<App />);
  await screen.findByRole('alert');
  await act(async () => click(/Refresh/));
  expect(screen.getByRole('alert')).toBeTruthy();
  expect(api.deathDetail).not.toHaveBeenCalled();
});

it('keeps an unconfirmed legacy player out of an empty death report while cooldowns load', async () => {
  const pending = deferred<typeof cooldowns>();
  vi.mocked(api.report).mockResolvedValue(report);
  vi.mocked(api.encounterCooldowns).mockReturnValueOnce(pending.promise);
  window.history.replaceState(null, '', raidPath + '/player/9999');
  render(<App />);
  fireEvent.click(await screen.findByRole('button', { name: 'Deaths' }));
  await pending.resolve(cooldowns);
  expect(window.location.pathname).toBe(raidPath + '/deaths/player/9999');
  expect(screen.queryByText('No deaths.')).toBeNull();
  expect(screen.getByRole('alert').textContent).toContain('linked player');
  click('All deaths');
  await screen.findByRole('button', { name: secondRow });
  expect(window.location.pathname).toBe(raidPath + '/deaths');
});

it('restores omitted mechanic defaults on Back while an explicit empty filter is still loading', async () => {
  const pending = deferred<{ encounterID: number; encounterName: string; mechanics: typeof mechanics }>();
  vi.mocked(api.report).mockResolvedValue(report);
  vi.mocked(api.damageMechanics).mockReturnValueOnce(pending.promise);
  vi.mocked(api.damageTimeline).mockReturnValueOnce(new Promise(() => {}));
  const defaults = raidPath + '/damage/pull/4';
  const none = raidPath + '/damage/player/15/abilities/none';
  window.history.replaceState(null, '', defaults);
  window.history.pushState(null, '', none);
  render(<App />);
  await waitFor(() => expect(api.damageTimeline).toHaveBeenCalledTimes(1));
  expect(vi.mocked(api.damageTimeline).mock.calls[0]![2]).toEqual([]);
  await traverse(-1);
  expect(window.location.pathname).toBe(defaults);
  await pending.resolve({ ...boss, mechanics });
  await screen.findByRole('button', { name: 'Shattered Sky', pressed: true });
  expect(window.location.pathname).toBe(defaults + '/abilities/' +
    mechanics.filter((m) => m.marquee).map((m) => m.abilityId).sort((a, b) => a - b).join(','));
  await traverse(1);
  expect(window.location.pathname).toBe(none);
  expect(screen.getByRole('button', { name: 'Shattered Sky', pressed: false })).toBeTruthy();
});

it('shows an unread pull as unread, never as a pull without hits', async () => {
  const full = damage([fracture]);
  // No one attended both recorded pulls. Give the second pull's victim a first pull without hits.
  const victim = full.pulls[1]!.players.find((p) => p.actorId === 15)!;
  full.pulls[0]!.players.push({ ...victim, marks: [], deaths: undefined });
  const only = (id: number): EncounterDamageTimeline => ({
    ...full, readyPullIds: [id],
    pulls: full.pulls.map((p) => p.pullId === id ? p : { ...p, players: p.players.map((x) => ({ ...x, marks: [] })) }),
  });
  const second = deferred<EncounterDamageTimeline>();
  const all = deferred<EncounterDamageTimeline>();
  vi.mocked(api.damageTimeline).mockImplementation(async (_, __, ___, opts) =>
    opts?.forPull === 4 ? only(4) : opts?.forPull === 5 ? second.promise : all.promise);
  const nav = { section: 'damage' as const, pullId: 4, abilityIds: [fracture], seq: 1 };
  const view = render(<EncounterView {...props} initialSection="damage" routeNav={nav} />);
  await screen.findByText(/players hit/);
  const rows = () => [...view.container.querySelectorAll('[data-timeline-row]:not([data-timeline-row="boss"])')];
  const unread = () => rows().map((row) => row.getAttribute('aria-busy') === 'true');
  expect(unread()).not.toContain(true);

  fireEvent.click(view.container.querySelectorAll('.pull-row')[1]!);
  expect(new Set(unread())).toEqual(new Set([true]));
  expect(screen.queryByText(/players hit/)).toBeNull();
  expect(screen.getByText('Loading damage…')).toBeTruthy();

  fireEvent.click(view.container.querySelector('[data-timeline-row="15"] .tl-label')!);
  expect(unread()).toEqual([false, true]);
  expect(screen.queryByText(/Hit on/)).toBeNull();
  await all.resolve(full);
  expect(unread()).toEqual([false, false]);
  expect(screen.getByText(/Hit on/)).toBeTruthy();
});
