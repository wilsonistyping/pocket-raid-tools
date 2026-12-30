import { act, cleanup, render, renderHook } from '@testing-library/react';
import { groupFightsByEncounter, type ReportMeta } from '@raid/core';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import raid from '../../server/test/fixtures/wcl/ulatek/report.json';
import { setAccessKey } from '../src/accessKey.js';
import { api } from '../src/api.js';
import { App } from '../src/App.js';
import { useEncounterDamage } from '../src/hooks/useEncounterDamage.js';
import { forgetReport, MEMORY_LIMIT, REPORT_CHECK_EVENT } from '../src/reportMemory.js';

const CODE = raid.code;
const MINUTE = 60_000;
const CATCH_UP = 20_000;
const NIGHT_AFTER = raid.startTime + 48 * 60 * MINUTE;
const [boss] = groupFightsByEncounter(raid.fights);
const ENC = { encounterID: boss!.encounterID, difficulty: boss!.difficulty };
const PRIVATE = 'This report is private on Warcraft Logs.';

/** What the server would answer. Tests change it between reads. */
let upload: string;
let reportAnswer: (() => Response | Promise<Response>) | undefined;
let padding: string;
/** What an answer says it is final for, when that isn't the newest upload. */
let finalFor: { snapshot?: string } | undefined;
let requests: string[];

function meta(): ReportMeta {
  return {
    code: CODE, title: raid.title, startTime: raid.startTime, endTime: raid.endTime, snapshot: upload,
    actors: raid.masterData.actors as ReportMeta['actors'], abilities: [], encounters: groupFightsByEncounter(raid.fights),
  };
}
const pulls = () => boss!.pulls.map((p, i) => ({
  pullId: p.id, pullNumber: i + 1, label: `Pull ${i + 1}`, durationMs: p.endTime - p.startTime,
  fightPercentage: 50, kill: false, phases: [], players: [], bossUses: [],
}));

const fetchMock = vi.fn(async (url: string, init?: RequestInit): Promise<Response> => {
  init?.signal?.throwIfAborted();
  const { pathname, searchParams } = new URL(url, location.href);
  const tail = pathname.split(`/api/reports/${CODE}`)[1]?.replace(/^\/encounters\/\d+\//, '');
  // The review tools are off in production.
  if (tail === 'review') return Response.json({ error: 'not found' }, { status: 404 });
  requests.push(tail === '' ? (/pollSnapshot|pollOverviewSnapshot/i.test(url) ? 'check' : 'report') : tail ?? 'abilities');
  if (tail === '') {
    if (reportAnswer) return reportAnswer();
    const known = searchParams.get('pollSnapshot') ?? searchParams.get('pollOverviewSnapshot');
    return known === upload ? new Response(null, { status: 204 }) : Response.json(meta());
  }
  if (tail === undefined) return Response.json([]);
  const base = { encounterID: ENC.encounterID, encounterName: boss!.name, upload, padding, snapshot: upload, ...finalFor };
  if (tail === 'cooldowns') {
    const report = searchParams.has('fresh') && searchParams.has('includeReport') ? meta() : undefined;
    return Response.json({ ...base, pulls: pulls(), report });
  }
  if (tail === 'deaths') return Response.json({ ...base, deaths: [], totalDeaths: 0 });
  const ids = searchParams.get('abilities')?.split(',').map(Number) ?? [];
  const mechanics = [1, 2, 3].map((abilityId) => ({ abilityId, name: `Hit ${abilityId}`, total: 10 - abilityId }));
  return Response.json({ ...base, mechanics, pulls: pulls(), ids });
});

const denied = () => Response.json({ error: PRIVATE }, { status: 403 });
const offline = () => Promise.reject(new TypeError('Failed to fetch'));
const reads = () => requests.filter((r) => r !== 'check');
const flush = () => act(async () => { await vi.advanceTimersByTimeAsync(0); });

beforeEach(() => {
  vi.useFakeTimers({ now: NIGHT_AFTER, toFake: ['Date', 'setTimeout', 'clearTimeout'] });
  upload = 'first';
  reportAnswer = undefined;
  padding = '';
  finalFor = undefined;
  requests = [];
  vi.stubGlobal('fetch', fetchMock);
});
afterEach(() => {
  cleanup();
  forgetReport(CODE);
  vi.unstubAllGlobals();
  vi.useRealTimers();
  localStorage.clear();
  window.history.replaceState(null, '', '/');
});

const openBoss = () => Promise.all([
  api.encounterCooldowns(CODE, ENC), api.encounterDeaths(CODE, ENC),
  api.damageMechanics(CODE, ENC), api.damageTimeline(CODE, ENC, [1, 2]), api.abilities(),
]);

async function primed() {
  await api.report(CODE);
  const first = await openBoss();
  await flush();
  vi.setSystemTime(NIGHT_AFTER + 2 * MINUTE);
  requests = [];
  return first;
}

describe('answers held for the open report', () => {
  it('returns every view of an opened boss with at most one report check a minute', async () => {
    const first = await primed();
    expect(await openBoss()).toEqual(first);
    expect(requests).toEqual(['check']);
    await flush();
    await api.encounterDeaths(CODE, ENC);
    expect(requests).toEqual(['check']);
    vi.setSystemTime(NIGHT_AFTER + 4 * MINUTE);
    await api.encounterDeaths(CODE, ENC);
    expect(requests).toEqual(['check', 'check']);
  });

  it('keeps difficulties, ability sets and bosses apart', async () => {
    await primed();
    await api.encounterDeaths(CODE, { ...ENC, difficulty: 3 });
    await api.encounterDeaths(CODE, { ...ENC, encounterID: 1 });
    await api.damageTimeline(CODE, ENC, [1]);
    expect(requests).toEqual(['deaths', 'deaths', 'damage-taken']);
  });

  it.each([
    ['a newer upload was seen', async () => { upload = 'second'; await api.pollReport(CODE, 'first'); }],
    ['the access key changed', async () => setAccessKey('another')],
    ['the timeline was refreshed', async () => { await api.encounterCooldowns(CODE, ENC, { fresh: true }); }],
    ['the report was refreshed', async () => { await api.report(CODE, { fresh: true }); }],
    ['the report was refused', async () => {
      reportAnswer = denied;
      await expect(api.pollReport(CODE, 'first')).rejects.toThrow(PRIVATE);
    }],
  ])('reads again after %s', async (_, change) => {
    await primed();
    await change();
    requests = [];
    await api.encounterDeaths(CODE, ENC);
    await api.abilities();
    expect(requests).toEqual(['deaths', 'abilities']);
  });

  it.each([
    ['is not final, as during a pull', { snapshot: undefined }],
    ['is newer than the report this tab knows', { snapshot: 'second' }],
  ])('does not hold an answer that %s', async (_, given) => {
    finalFor = given;
    await primed();
    await openBoss();
    expect(reads()).toEqual(['cooldowns', 'deaths', 'damage-taken/mechanics', 'damage-taken']);
  });

  it('does not hold an answer that a newer upload or a Refresh overtook', async () => {
    await api.report(CODE);
    const late = api.encounterDeaths(CODE, ENC);
    upload = 'second';
    await api.pollReport(CODE, 'first');
    await late;
    const old = api.damageMechanics(CODE, ENC);
    await api.encounterCooldowns(CODE, ENC, { fresh: true });
    await old;
    requests = [];
    await api.encounterDeaths(CODE, ENC);
    await api.damageMechanics(CODE, ENC);
    expect(requests).toEqual(['deaths', 'damage-taken/mechanics']);
  });

  it('keeps the minute and the confirmation when a Refresh brings a newer upload', async () => {
    await api.report(CODE);
    upload = 'second';
    await api.encounterCooldowns(CODE, ENC, { fresh: true, includeReport: true });
    await api.encounterDeaths(CODE, ENC);
    requests = [];
    await api.encounterDeaths(CODE, ENC);
    expect(requests).toEqual([]);
  });

  it('drops the least recently used answers once their size passes the limit', async () => {
    await api.report(CODE);
    padding = 'x'.repeat(MEMORY_LIMIT * 0.4);
    const at = (encounterID: number) => api.encounterDeaths(CODE, { ...ENC, encounterID });
    await at(1);
    await at(2);
    await at(1);
    await at(3);
    requests = [];
    await at(1);
    await at(3);
    expect(reads()).toEqual([]);
    await at(2);
    expect(reads()).toEqual(['deaths']);
    padding = 'x'.repeat(MEMORY_LIMIT);
    await at(4);
    requests = [];
    await at(4);
    expect(reads()).toEqual(['deaths']);
  });
});

describe('a report that changed or closed', () => {
  const heard = () => {
    const seen: unknown[] = [];
    const listen = (e: Event) => seen.push((e as CustomEvent).detail);
    window.addEventListener(REPORT_CHECK_EVENT, listen);
    return { seen, stop: () => window.removeEventListener(REPORT_CHECK_EVENT, listen) };
  };

  it('announces the refusal and shows nothing held again', async () => {
    await primed();
    const { seen, stop } = heard();
    reportAnswer = denied;
    await api.encounterDeaths(CODE, ENC);
    await flush();
    stop();
    expect(seen).toEqual([{ code: CODE, refused: PRIVATE }]);
    requests = [];
    await api.encounterDeaths(CODE, ENC);
    expect(requests).toEqual(['deaths']);
  });

  it('withholds an answer until the check when it was last confirmed over 8 minutes ago', async () => {
    await primed();
    vi.setSystemTime(NIGHT_AFTER + 8 * MINUTE + 1);
    reportAnswer = denied;
    await expect(api.encounterDeaths(CODE, ENC)).rejects.toThrow(PRIVATE);
    expect(requests).toEqual(['check']);
  });

  it('counts a check, but not other reads, as confirmation', async () => {
    await primed();
    vi.setSystemTime(NIGHT_AFTER + 7 * MINUTE);
    await api.encounterDeaths(CODE, ENC);
    await flush();
    vi.setSystemTime(NIGHT_AFTER + 14 * MINUTE);
    let answer!: (r: Response) => void;
    reportAnswer = () => new Promise((resolve) => { answer = resolve; });
    await api.encounterDeaths(CODE, ENC);
    vi.setSystemTime(NIGHT_AFTER + 16 * MINUTE);
    const waiting = vi.fn();
    const read = api.encounterDeaths(CODE, ENC).then(waiting);
    await flush();
    expect(waiting).not.toHaveBeenCalled();
    answer(new Response(null, { status: 204 }));
    await read;
    expect(waiting).toHaveBeenCalledOnce();
    expect(reads()).toEqual([]);
  });

  it.each([
    ['the phone is offline', offline],
    ['Warcraft Logs is down', () => Response.json({ error: 'fetch failed' }, { status: 502 })],
    ['the check hangs', () => new Promise<Response>(() => {})],
  ])('keeps showing what is held when %s', async (_, answer) => {
    const first = await primed();
    reportAnswer = answer;
    vi.setSystemTime(NIGHT_AFTER + 60 * MINUTE);
    const back = openBoss();
    await vi.advanceTimersByTimeAsync(5_000);
    expect(await back).toEqual(first);
    expect(requests).toEqual(['check']);
  });

  it('sends one check a minute even when they fail', async () => {
    await primed();
    reportAnswer = offline;
    for (let i = 0; i < 3; i++) {
      await api.encounterDeaths(CODE, ENC);
      await flush();
    }
    expect(requests).toEqual(['check']);
  });
});

it('reopens a damage selection that was built up one mechanic at a time', async () => {
  await api.report(CODE);
  const visit = async (picks: number[][]) => {
    const { result, unmount } = renderHook(() => useEncounterDamage(CODE, ENC, true, 'first'));
    for (const ids of picks) {
      act(() => result.current.setSelectedDmg(new Set(ids)));
      await flush();
      expect(result.current.hasSelectionData).toBe(true);
    }
    unmount();
  };
  await visit([[1, 2], [1, 2, 3]]);
  requests = [];
  await visit([[1, 2, 3]]);
  expect(reads()).toEqual([]);
  await visit([[2]]);
  expect(reads()).toEqual([]);
});

const rows = () => document.querySelectorAll('[data-timeline-row], .roster').length;
async function go(path: string) {
  await act(async () => {
    window.history.pushState(null, '', `/${CODE}${path}`);
    window.dispatchEvent(new PopStateEvent('popstate'));
    await vi.advanceTimersByTimeAsync(0);
  });
}
async function openApp() {
  window.history.replaceState(null, '', `/${CODE}`);
  await act(async () => { render(<App />); await vi.advanceTimersByTimeAsync(0); });
}
const BOSS = `/encounter/${ENC.encounterID}`;

describe('going back to a boss', () => {
  async function leaveBoss() {
    await openApp();
    await go(BOSS);
    expect(rows()).toBeGreaterThan(0);
    await go('');
    vi.setSystemTime(NIGHT_AFTER + 2 * MINUTE);
    requests = [];
  }

  it('draws while the check is still out', async () => {
    await leaveBoss();
    reportAnswer = () => new Promise(() => {});
    await go(BOSS);
    expect(rows()).toBeGreaterThan(0);
    expect(requests).toEqual(['check']);
  });

  it('takes a refused report off the screen', async () => {
    await leaveBoss();
    reportAnswer = denied;
    await go(BOSS);
    expect(rows()).toBe(0);
    expect(document.querySelector('.banner.error')?.textContent).toContain(PRIVATE);
  });

  it('reloads the boss when the check finds a newer upload', async () => {
    await leaveBoss();
    upload = 'second';
    await go(BOSS);
    await flush();
    expect(requests).toEqual(['check', 'cooldowns']);
    expect(rows()).toBeGreaterThan(0);
  });
});

describe('a report that is still uploading', () => {
  const pass = (ms: number) => act(async () => { await vi.advanceTimersByTimeAsync(ms); });
  beforeEach(() => { vi.setSystemTime(raid.startTime + 60 * MINUTE); });

  it('draws an opened boss from memory between pulls, and its deaths', async () => {
    await openApp();
    await go(BOSS);
    await go(`${BOSS}/deaths`);
    await go('');
    await pass(3 * MINUTE);
    requests = [];
    await go(BOSS);
    expect(rows()).toBeGreaterThan(0);
    await go(`${BOSS}/deaths`);
    expect(requests).toEqual([]);
  });

  it('reads the boss again once the page polls a new pull', async () => {
    await openApp();
    await go(BOSS);
    await go('');
    upload = 'second';
    await pass(MINUTE);
    requests = [];
    await go(BOSS);
    expect(requests).toEqual(['abilities', 'cooldowns']);
    requests = [];
    await go('');
    await go(BOSS);
    expect(requests).toEqual([]);
  });

  it('sends one check a minute between its own polls and any number of taps', async () => {
    await openApp();
    await go(BOSS);
    requests = [];
    for (let second = 0; second < 600; second += 7) {
      await go(second % 2 ? BOSS : '');
      await pass(7_000);
    }
    expect(requests.length).toBeLessThanOrEqual(10);
    expect(new Set(requests)).toEqual(new Set(['check']));
  });

  it('lets a tap in a returning tab use the poll already on its way', async () => {
    await openApp();
    await go(BOSS);
    await go('');
    const hidden = vi.spyOn(document, 'hidden', 'get').mockReturnValue(true);
    await pass(20 * MINUTE);
    requests = [];
    let answer!: (r: Response) => void;
    reportAnswer = () => new Promise((resolve) => { answer = resolve; });
    hidden.mockReturnValue(false);
    await act(async () => { document.dispatchEvent(new Event('visibilitychange')); });
    await go(BOSS);
    expect(document.querySelector('[data-timeline-row]')).toBeNull();
    await act(async () => { answer(denied()); await vi.advanceTimersByTimeAsync(0); });
    expect(rows()).toBe(0);
    expect(document.querySelector('.banner.error')?.textContent).toContain(PRIVATE);
    expect(requests).toEqual(['check']);
    hidden.mockRestore();
  });

  it('counts a tap that already checked, then catches up from it after a wake', async () => {
    await openApp();
    await go(BOSS);
    await go('');
    const hidden = vi.spyOn(document, 'hidden', 'get').mockReturnValue(true);
    await pass(5 * MINUTE);
    requests = [];
    await go(BOSS);
    expect(requests).toEqual(['check']);
    hidden.mockReturnValue(false);
    await act(async () => { document.dispatchEvent(new Event('visibilitychange')); });
    await pass(CATCH_UP - 1);
    expect(requests).toEqual(['check']);
    await pass(1);
    expect(requests).toEqual(['check', 'check']);
    await pass(MINUTE - 1);
    expect(requests).toEqual(['check', 'check']);
    hidden.mockRestore();
  });
});
