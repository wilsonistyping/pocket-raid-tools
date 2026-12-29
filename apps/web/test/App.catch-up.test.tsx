import { act, cleanup, render, screen } from '@testing-library/react';
import { groupFightsByEncounter, type ReportMeta } from '@raid/core';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import raid from '../../server/test/fixtures/wcl/ulatek/report.json';
import { App } from '../src/App.js';

// Ula'tek with the network under the test's control: `down` drops every request, `drop` only those
// whose path contains it. Requests are recorded whether or not they get through.
const enc = raid.fights[0]!;
const PAGE = `/${raid.code}/encounter/${enc.encounterID}/mythic`;
let pulls = 1;
let down = false;
let drop: string | null = null;
let status = 200;
let sent: { at: number; url: string }[] = [];

function upload(): ReportMeta {
  const { code, title, startTime } = raid;
  const fights = raid.fights.slice(0, pulls);
  return {
    code, title, startTime, endTime: startTime + fights.at(-1)!.endTime, snapshot: 'upload-' + pulls,
    actors: [], abilities: [], encounters: groupFightsByEncounter(fights),
  };
}
const timelinePulls = () => raid.fights.slice(0, pulls).map((f, i) => ({
  pullId: f.id, pullNumber: i + 1, label: 'Pull ' + (i + 1), durationMs: f.endTime - f.startTime,
  fightPercentage: 50, kill: false, phases: [], players: [], bossUses: [],
}));

const network = vi.fn(async (input: string) => {
  const { pathname, search, searchParams } = new URL(input, location.href);
  sent.push({ at: Date.now(), url: pathname + search });
  if (down || (drop && pathname.includes(drop))) throw new TypeError('Failed to fetch');
  if (pathname.endsWith('/abilities')) return Response.json([]);
  if (pathname.endsWith('/review')) return new Response(null, { status: 404 });
  if (status !== 200 && pathname.includes('/encounters/')) return Response.json({ error: 'WCL is down' }, { status });
  const encounter = { encounterID: enc.encounterID, encounterName: enc.name };
  if (pathname.endsWith('/cooldowns')) return Response.json({ ...encounter, pulls: timelinePulls(), report: upload() });
  if (pathname.endsWith('/deaths')) return Response.json({ ...encounter, totalDeaths: 0, deaths: [], pulls: [] });
  if (pathname.endsWith('/mechanics')) return Response.json({ ...encounter, mechanics: [] });
  if (pathname.endsWith('/damage-taken')) return Response.json({ ...encounter, mechanics: [], pulls: [] });
  const known = searchParams.get('pollSnapshot') ?? searchParams.get('pollOverviewSnapshot');
  return known === 'upload-' + pulls ? new Response(null, { status: 204 }) : Response.json(upload());
});

/** In steps, because React holds back effects, and so the retries they ask for, until each act ends. */
async function advance(ms: number) {
  for (let left = ms; left >= 0; left -= 5_000) {
    await act(async () => { await vi.advanceTimersByTimeAsync(Math.min(left, 5_000)); });
  }
}
const count = (part: string) => sent.filter((r) => r.url.includes(part)).length;
const checks = () => sent.filter((r) => /napshot=/.test(r.url));
async function fire(target: EventTarget, event: Event) {
  await act(async () => { target.dispatchEvent(event); });
}
async function online(value: boolean) {
  vi.spyOn(navigator, 'onLine', 'get').mockReturnValue(value);
  await fire(window, new Event(value ? 'online' : 'offline'));
}
async function hidden(value: boolean) {
  vi.spyOn(document, 'hidden', 'get').mockReturnValue(value);
  await fire(document, new Event('visibilitychange'));
}
async function open(section = '') {
  window.history.replaceState(null, '', PAGE + section);
  await act(async () => { render(<App />); });
  await advance(0);
  sent = [];
}

beforeEach(() => {
  pulls = 1;
  down = false;
  drop = null;
  status = 200;
  vi.useFakeTimers({ now: raid.startTime + 5 * 60_000 });
  vi.stubGlobal('fetch', network);
});
afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  vi.useRealTimers();
  localStorage.clear();
  window.history.replaceState(null, '', '/');
});

it('sends nothing while offline and shows the new pull as soon as the connection returns', async () => {
  await open();
  await online(false);
  down = true;
  pulls = 2;
  await advance(5 * 60_000);
  expect(sent).toEqual([]);
  down = false;
  await online(true);
  expect(checks()).toHaveLength(1);
  expect(checks()[0]!.url).toContain('catchUp=1');
  expect(screen.getByText('2 pulls')).toBeTruthy();
});

it('does not turn a flapping connection into a burst', async () => {
  await open();
  for (let second = 0; second < 120; second++) {
    await online(false);
    await online(true);
    await advance(1_000);
  }
  expect(checks()).toHaveLength(6);
});

it('replaces a check still waiting on the old connection', async () => {
  await open();
  network.mockImplementationOnce((_url: string, init?: RequestInit) => new Promise((_, reject) => {
    init!.signal!.addEventListener('abort', () => reject(init!.signal!.reason));
  }) as never);
  await advance(60_000);
  pulls = 2;
  await advance(25_000);
  await online(true);
  expect(screen.getByText('2 pulls')).toBeTruthy();
});

it('checks when Safari restores the page without a visibilitychange, but not on an ordinary load', async () => {
  await open();
  await advance(30_000);
  await fire(window, Object.assign(new Event('pageshow'), { persisted: false }));
  expect(sent).toEqual([]);
  await fire(window, Object.assign(new Event('pageshow'), { persisted: true }));
  expect(checks()).toHaveLength(1);
});

it.each([
  ['timeline', '', '/cooldowns'],
  ['deaths', '/deaths', '/deaths'],
  ['damage', '/damage', '/damage-taken'],
])('brings back a %s read lost while a new pull arrived', async (_name, section, path) => {
  await open(section);
  drop = path;
  pulls = 2;
  await advance(60_000);
  expect(screen.getAllByRole('alert').length).toBeGreaterThan(0);
  drop = null;
  await advance(5_000);
  expect(screen.queryByRole('alert')).toBeNull();
  const settled = sent.length;
  await advance(30_000);
  expect(sent.length).toBe(settled);
});

it('backs off while a read keeps failing, then retries with the ordinary poll', async () => {
  await open();
  drop = '/cooldowns';
  pulls = 2;
  await advance(60_000);
  const start = sent.find((r) => r.url.includes('/cooldowns'))!.at;
  await advance(3 * 60_000);
  expect(sent.filter((r) => r.url.includes('/cooldowns')).map((r) => (r.at - start) / 1000))
    .toEqual([0, 5, 20, 50, 110, 170]);
  expect(count('/cooldowns')).toBe(checks().length);
});

it('stops retrying while hidden or offline, and once the page is quiet', async () => {
  await open();
  drop = '/cooldowns';
  pulls = 2;
  await advance(60_000);
  await hidden(true);
  sent = [];
  await advance(10 * 60_000);
  expect(sent).toEqual([]);
  await hidden(false);
  await online(false);
  sent = [];
  await advance(10 * 60_000);
  expect(sent).toEqual([]);
  await online(true);
  await advance(31 * 60_000);
  sent = [];
  await advance(10 * 60 * 60_000);
  expect(sent).toEqual([]);
});

it('leaves an error the server answered with to its Retry button', async () => {
  await open();
  status = 500;
  pulls = 2;
  await advance(60_000);
  expect(count('/cooldowns')).toBe(1);
  await advance(10 * 60_000);
  expect(count('/cooldowns')).toBe(1);
  expect(screen.getByRole('alert')).toBeTruthy();
});
