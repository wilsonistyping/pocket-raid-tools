import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { groupFightsByEncounter, type ReportMeta } from '@raid/core';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import raid from '../../server/test/fixtures/wcl/ulatek/report.json';
import { App } from '../src/App.js';

// Every answered request keeps the site awake, so these count requests from a page left open.
const MINUTE = 60_000;
const HOUR = 60 * MINUTE;
let pulls = 1;

function upload(): ReportMeta {
  const { code, title, startTime } = raid;
  const fights = raid.fights.slice(0, pulls);
  return {
    code, title, startTime, endTime: startTime + fights.at(-1)!.endTime, snapshot: 'upload-' + pulls,
    actors: [], abilities: [], playersDeferred: true, encounters: groupFightsByEncounter(fights),
  };
}

const server = vi.fn(async (url: string) =>
  new URL(url, location.href).searchParams.get('pollOverviewSnapshot') === 'upload-' + pulls
    ? new Response(null, { status: 204 })
    : Response.json(upload()));

beforeEach(async () => {
  pulls = 1;
  vi.useFakeTimers({ now: raid.startTime + 5 * MINUTE });
  vi.stubGlobal('fetch', server);
  window.history.replaceState(null, '', '/' + raid.code);
  await act(async () => { render(<App />); });
  server.mockClear();
});

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  vi.useRealTimers();
  localStorage.clear();
  window.history.replaceState(null, '', '/');
});

const advance = (ms: number) => act(async () => { await vi.advanceTimersByTimeAsync(ms); });
const fire = (target: EventTarget, type: string) => act(async () => { target.dispatchEvent(new Event(type)); });

/** Requests sent over the next `ms`. */
async function sent(ms: number) {
  server.mockClear();
  await advance(ms);
  return server.mock.calls.length;
}

it('stops within 30 minutes on a visible page nobody touches', async () => {
  expect(await sent(30 * MINUTE)).toBe(29);
  expect(await sent(20 * HOUR)).toBe(0);
});

it('follows a raid that pulls again after a 29-minute break, then waits another 30 minutes', async () => {
  await advance(28.5 * MINUTE);
  pulls = 2;
  await advance(MINUTE);
  expect(screen.getByText('2 pulls')).toBeTruthy();
  expect(await sent(29 * MINUTE)).toBe(29);
  expect(await sent(HOUR)).toBeLessThanOrEqual(1);
});

it.each([
  ['touch', () => fireEvent.pointerDown(document.body)],
  ['key', () => fireEvent.keyDown(document.body)],
  ['wheel', () => fireEvent.wheel(document.body)],
  ['wake', () => fireEvent(document, new Event('visibilitychange'))],
])('checks once at once on a %s, then keeps up for 30 minutes', async (_name, act1) => {
  await advance(2 * HOUR);
  server.mockClear();
  pulls = 2;
  await act(async () => { act1(); act1(); act1(); });
  expect(server).toHaveBeenCalledTimes(1);
  expect(screen.getByText('2 pulls')).toBeTruthy();
  await advance(5 * MINUTE);
  pulls = 3;
  await advance(MINUTE);
  expect(screen.getByText('3 pulls')).toBeTruthy();
  expect(await sent(20 * HOUR)).toBeLessThanOrEqual(30);
});

it('does not add requests for touches while it is already checking', async () => {
  server.mockClear();
  for (let i = 0; i < 100; i++) {
    fireEvent.pointerDown(document.body);
    await advance(3_000);
  }
  expect(server).toHaveBeenCalledTimes(5);
});

it('checks a quiet page once however often its connection returns', async () => {
  await advance(2 * HOUR);
  server.mockClear();
  pulls = 2;
  await fire(window, 'online');
  expect(screen.getByText('2 pulls')).toBeTruthy();
  // The new pull starts another 30 minutes. After those, only one reconnect counts again.
  await advance(2 * HOUR);
  server.mockClear();
  for (let i = 0; i < 40; i++) {
    await fire(window, 'online');
    await advance(10 * MINUTE);
  }
  expect(server).toHaveBeenCalledTimes(1);
});
