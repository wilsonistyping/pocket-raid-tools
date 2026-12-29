import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { groupFightsByEncounter, type ReportMeta } from '@raid/core';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import raid from '../../server/test/fixtures/wcl/ulatek/report.json';
import { App } from '../src/App.js';
import { listRecents } from '../src/history.js';

// Replay the captured Ula'tek raid from just after pull 1. Each completed fight
// becomes available at its recorded end time, even when no poll runs then.
const openedAt = raid.startTime + 270_000;
function snapshot(now = Date.now()): ReportMeta {
  const { code, title, startTime } = raid;
  const fights = raid.fights.filter((f) => startTime + f.endTime <= now);
  return {
    code, title, startTime, endTime: startTime + fights.at(-1)!.endTime,
    snapshot: 'upload-' + fights.length,
    actors: [], abilities: [], playersDeferred: true, encounters: groupFightsByEncounter(fights),
  };
}

function reportJson(report: ReportMeta, overview: boolean) {
  return Response.json(overview ? report : { ...report, ...raid.masterData, playersDeferred: undefined });
}

const fetchReport = vi.fn(async (url: string, _init?: RequestInit) => {
  const params = new URL(url, location.href).searchParams;
  const overview = params.get('overview') === '1';
  const report = snapshot();
  if (params.get(overview ? 'pollOverviewSnapshot' : 'pollSnapshot') === report.snapshot) {
    return new Response(null, { status: 204 });
  }
  return reportJson(report, overview);
});

beforeEach(() => {
  vi.useFakeTimers({ now: openedAt });
  vi.stubGlobal('fetch', fetchReport.mockReset());
  window.history.replaceState(null, '', '/' + raid.code);
});

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  vi.useRealTimers();
  localStorage.clear();
  window.history.replaceState(null, '', '/');
});

async function openReport() {
  await act(async () => { render(<App />); });
  expect(screen.getByText('1 pull')).toBeTruthy();
}

async function openLegacyReport() {
  fetchReport.mockResolvedValueOnce(Response.json({ ...snapshot(), snapshot: undefined }));
  await openReport();
}

async function openHydratedReport() {
  const { id, name, subType } = raid.masterData.actors.find((a) => a.type === 'Player')!;
  window.history.replaceState(null, '', `/${raid.code}/player/${id}`);
  fetchReport.mockResolvedValueOnce(reportJson(snapshot(), false))
    .mockResolvedValueOnce(Response.json({ actorId: id, name, class: subType }));
  await act(async () => { render(<App />); });
  expect(fetchReport.mock.calls[0]![0].endsWith('/api/reports/' + raid.code)).toBe(true);
  fireEvent.click(screen.getByRole('button', { name: /Overview/ }));
  expect(screen.getByText('1 pull')).toBeTruthy();
}

const views = [
  { name: 'overview', open: openReport, query: '?overview=1&pollOverviewSnapshot=' },
  { name: 'full report', open: openHydratedReport, query: '?pollSnapshot=' },
];

async function advance(ms: number) {
  await act(async () => { await vi.advanceTimersByTimeAsync(ms); });
}

async function hidden(value: boolean) {
  vi.spyOn(document, 'hidden', 'get').mockReturnValue(value);
  await act(async () => { document.dispatchEvent(new Event('visibilitychange')); });
}

// Let a late response through even if the underlying request was cancelled.
function delayNextPoll() {
  let release!: (now: number) => void;
  const pending = new Promise<number>((resolve) => { release = resolve; });
  fetchReport.mockImplementationOnce(async (url) =>
    reportJson(snapshot(await pending), new URL(url, location.href).searchParams.has('overview')));
  return (now = Date.now()) => act(async () => { release(now); });
}

it.each(views)('skips ten hidden $name ticks and catches up once with new pulls', async ({ open, query }) => {
  await open();
  fetchReport.mockClear();
  await advance(60_000);
  expect(fetchReport).toHaveBeenCalledTimes(1);
  await hidden(true);
  await advance(615_000);
  expect(fetchReport).toHaveBeenCalledTimes(1);
  await hidden(false);
  expect(fetchReport).toHaveBeenCalledTimes(2);
  expect((await fetchReport.mock.results[1]!.value).status).toBe(200);
  expect(screen.getByText('3 pulls')).toBeTruthy();
  await advance(59_999);
  expect(fetchReport).toHaveBeenCalledTimes(2);
  await advance(1);
  expect(screen.getByText('4 pulls')).toBeTruthy();
  await advance(60_000);
  expect(fetchReport.mock.calls.map(([url]) => new URL(url, location.href).search)).toEqual([
    query + 'upload-1', query + 'upload-1&catchUp=1', query + 'upload-3', query + 'upload-4',
  ]);
});

it.each(views)('keeps the $name on a 204 catch-up and follows the next upload', async ({ open, query }) => {
  await open();
  fetchReport.mockClear();
  await hidden(true);
  await advance(180_000);
  expect(fetchReport).not.toHaveBeenCalled();
  await hidden(false);
  expect(fetchReport).toHaveBeenCalledTimes(1);
  expect((await fetchReport.mock.results[0]!.value).status).toBe(204);
  expect(screen.getByText('1 pull')).toBeTruthy();
  await advance(60_000);
  expect(screen.getByText('2 pulls')).toBeTruthy();
  await advance(60_000);
  expect(fetchReport.mock.calls.map(([url]) => new URL(url, location.href).search)).toEqual([
    query + 'upload-1&catchUp=1', query + 'upload-1', query + 'upload-2',
  ]);
});

it('checks at most every 20 seconds however often the phone is locked and unlocked', async () => {
  await openReport();
  fetchReport.mockClear();
  for (let second = 0; second < 120; second++) {
    await hidden(true);
    await hidden(false);
    await advance(1_000);
  }
  expect(fetchReport).toHaveBeenCalledTimes(6);
});

it('checks at once after a 25-second lock and never overlaps a pending poll', async () => {
  await openReport();
  const finish = delayNextPoll();
  await hidden(true);
  await advance(25_000);
  expect(fetchReport).toHaveBeenCalledTimes(1);
  await hidden(false);
  expect(fetchReport).toHaveBeenCalledTimes(2);
  await hidden(true);
  await advance(65_000);
  await hidden(false);
  await advance(60_000);
  expect(fetchReport).toHaveBeenCalledTimes(2);
  await finish();
  expect(fetchReport).toHaveBeenCalledTimes(3);
});

it.each(views)('applies the catch-up after a frozen tab resumes a pending $name poll', async ({ open, query }) => {
  const second = raid.startTime + raid.fights[1]!.endTime;
  vi.setSystemTime(second - 60_000);
  await open();
  fetchReport.mockClear();
  const finishPoll = delayNextPoll();
  const finishCatchUp = delayNextPoll();
  await advance(60_000);
  await hidden(true);
  vi.setSystemTime(raid.startTime + raid.fights[2]!.endTime);
  await hidden(false);
  expect(fetchReport).toHaveBeenCalledTimes(1);

  await finishPoll(second);
  expect(screen.getByText('2 pulls')).toBeTruthy();
  expect(fetchReport).toHaveBeenCalledTimes(2);
  await finishCatchUp();
  expect(screen.getByText(/^\d+ pulls$/).textContent).toBe('3 pulls');
  expect(fetchReport).toHaveBeenCalledTimes(2);
  expect(new URL(fetchReport.mock.calls[1]![0], location.href).search).toBe(query + 'upload-2');
});

it('keeps the last good report on a failed catch-up and retries after five seconds', async () => {
  await openReport();
  await hidden(true);
  await advance(300_000);
  fetchReport.mockRejectedValueOnce(new Error('Offline'));
  await hidden(false);
  expect(screen.getByText('1 pull')).toBeTruthy();
  await hidden(true);
  await hidden(false);
  await advance(4_999);
  expect(fetchReport).toHaveBeenCalledTimes(2);
  await advance(1);
  expect(screen.getByText('2 pulls')).toBeTruthy();
});

it('gets the final upload once when a frozen tab returns after the 24-hour cutoff', async () => {
  await hidden(true);
  await openReport();
  vi.setSystemTime(raid.startTime + 24 * 60 * 60_000);
  await hidden(false);
  expect(screen.getByTitle('Pull 8 — Kill')).toBeTruthy();
  await advance(120_000);
  await hidden(true);
  await hidden(false);
  expect(fetchReport).toHaveBeenCalledTimes(2);
});

it('keeps the usual cutoff if a short switch ended before the report aged out', async () => {
  vi.setSystemTime(raid.startTime + 24 * 60 * 60_000 - 30_000);
  await act(async () => { render(<App />); });
  await hidden(true);
  await advance(10_000);
  await hidden(false);
  await advance(120_000);
  expect(fetchReport).toHaveBeenCalledTimes(2);
});

it.each([
  ...views, { name: 'legacy overview', open: openLegacyReport },
])('lets Refresh supersede a pending $name catch-up', async ({ open }) => {
  await open();
  fetchReport.mockClear();
  await hidden(true);
  await advance(615_000);
  const finish = delayNextPoll();
  await hidden(false);
  const signal = fetchReport.mock.calls[0]![1]!.signal!;
  await act(async () => { fireEvent.click(screen.getByTitle(/Re-fetch this report/)); });
  expect(signal.aborted).toBe(true);
  expect(new URL(fetchReport.mock.calls[1]![0], location.href).search).toBe('?fresh=1&overview=1');
  await finish(openedAt);
  expect(screen.getByText('3 pulls')).toBeTruthy();
  await advance(120_000);
  expect(screen.getByText('4 pulls')).toBeTruthy();
  expect(fetchReport).toHaveBeenCalledTimes(4);
});

it('starts a new deadline when a different report opens in the hidden tab', async () => {
  await openReport();
  await hidden(true);
  await advance(300_000);
  const other = { ...snapshot(), code: 'OTHERREPORT1' };
  fetchReport.mockImplementation(async () => Response.json(other));
  await act(async () => {
    window.history.pushState(null, '', '/' + other.code);
    window.dispatchEvent(new PopStateEvent('popstate'));
  });
  await hidden(false);
  await advance(19_999);
  expect(fetchReport).toHaveBeenCalledTimes(2);
  await advance(1);
  expect(fetchReport).toHaveBeenCalledTimes(3);
  expect(fetchReport.mock.calls[2]![0]).toContain('/api/reports/' + other.code);
});

it.each(['home', 'unmount'])('drops pending work and stops polling on %s', async (destination) => {
  await openReport();
  const finish = delayNextPoll();
  await advance(60_000);
  const signal = fetchReport.mock.calls[1]![1]!.signal!;
  await hidden(true);
  if (destination === 'home') fireEvent.click(screen.getByRole('button', { name: 'Home' }));
  else cleanup();
  expect(signal.aborted).toBe(true);
  await finish(raid.endTime);
  await advance(180_000);
  await hidden(false);
  await advance(60_000);
  expect(fetchReport).toHaveBeenCalledTimes(2);
  expect(listRecents()[0]?.pullCount).toBe(1);
});
