import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import type { ReportMeta } from '@raid/core';
import { App } from '../src/App.js';
import { api } from '../src/api.js';
import { setGuildLinked, upsertGuild } from '../src/history.js';

vi.mock('../src/api.js', () => ({
  UNAUTHORIZED_EVENT: 'prt:unauthorized',
  api: { report: vi.fn(), guildReports: vi.fn() },
}));

const code = 'FIXTURECODE10';
const report: ReportMeta = {
  code, title: 'Fixture report', startTime: 0, endTime: 100, actors: [], abilities: [],
  encounters: [{ encounterID: 3492, difficulty: 5, kind: 'raid', name: "Ula'tek", pulls: [] }],
};
const splash = () => document.querySelector<HTMLElement>('.landing')!.style.getPropertyValue('--landing-splash');
const input = () => screen.getByPlaceholderText<HTMLInputElement>('WCL report code or URL');

beforeEach(() => {
  vi.resetAllMocks();
  window.history.replaceState(null, '', '/');
  localStorage.clear();
  upsertGuild({ id: 1, name: 'Fixture guild' });
  setGuildLinked(1, true);
  vi.mocked(api.guildReports).mockResolvedValue({
    page: 1, total: 1, hasMorePages: false,
    reports: [{ code, title: 'Latest log', startTime: 0, endTime: 100 }],
  });
  vi.mocked(api.report).mockImplementation(async (id) => ({ ...report, code: id, title: id }));
});

afterEach(cleanup);

it.each(['', '/player/1', '/encounter/3492/mythic'])(
  'waits for Home before fetching linked logs on a pending report link %s',
  async (tail) => {
    vi.mocked(api.report).mockReturnValue(new Promise(() => {}));
    window.history.replaceState(null, '', '/' + code + tail);
    render(<App />);
    expect(api.report).toHaveBeenCalledTimes(1);
    expect(input().value).toBe(code);
    expect(screen.getByRole<HTMLButtonElement>('button', { name: 'Loading…' }).disabled).toBe(true);
    expect(api.guildReports).not.toHaveBeenCalled();

    fireEvent.click(screen.getByRole('button', { name: 'Home' }));
    await screen.findByText('Latest log');
    expect(input().value).toBe(code);
    expect(api.guildReports).toHaveBeenCalledTimes(1);
  },
);

it.each(['/privacy', '/legal', '/patch-notes'])('skips linked logs until leaving %s for Home', async (path) => {
  window.history.replaceState(null, '', path);
  render(<App />);
  expect(api.guildReports).not.toHaveBeenCalled();
  fireEvent.click(screen.getByRole('button', { name: /Back/ }));
  await screen.findByText('Latest log');
  expect(api.guildReports).toHaveBeenCalledTimes(1);
});

it('skips linked logs during report refresh and history switches, then loads them on Back to home', async () => {
  window.history.replaceState(null, '', '/' + code);
  render(<App />);
  await screen.findByText(code);
  await act(async () => { fireEvent.click(screen.getByTitle(/Re-fetch this report/)); });
  expect(api.report).toHaveBeenLastCalledWith(code, expect.objectContaining({ fresh: true }));
  function visit(path: string) {
    window.history.replaceState(null, '', path);
    fireEvent.popState(window);
  }
  visit('/FIXTURECODE11');
  await screen.findByText('FIXTURECODE11');
  expect(api.guildReports).not.toHaveBeenCalled();
  visit('/');
  await screen.findByText('Latest log');
  expect(api.guildReports).toHaveBeenCalledTimes(1);
});

it('loads linked logs after a rejected deep link even while the URL still names the report', async () => {
  vi.mocked(api.report).mockRejectedValueOnce(new Error('Report unavailable'));
  window.history.replaceState(null, '', '/' + code);
  render(<App />);
  expect(api.guildReports).not.toHaveBeenCalled();
  await screen.findByText('Report unavailable');
  await screen.findByText('Latest log');
  expect(window.location.pathname).toBe('/' + code);
  fireEvent.click(screen.getByRole('button', { name: 'Try again' }));
  await screen.findByText(code);
  expect(api.guildReports).toHaveBeenCalledTimes(1);
});

it('keeps Home logs across a failed submission and updates them when the linked set changes', async () => {
  vi.mocked(api.report).mockRejectedValueOnce(new Error('Report unavailable'));
  render(<App />);
  await screen.findByText('Latest log');
  expect(api.guildReports).toHaveBeenCalledWith(1, 1);
  fireEvent.change(input(), { target: { value: 'https://www.warcraftlogs.com/reports/' + code } });
  fireEvent.click(screen.getByRole('button', { name: 'Load' }));
  await screen.findByText('Report unavailable');
  expect(input().value).toBe(code);
  expect(screen.getByText('Latest log')).toBeTruthy();
  expect(api.guildReports).toHaveBeenCalledTimes(1);

  fireEvent.click(screen.getByRole('button', { name: /Guilds/ }));
  fireEvent.click(screen.getByRole('button', { name: 'Linked' }));
  expect(screen.queryByText('Latest log')).toBeNull();
  fireEvent.click(screen.getByRole('button', { name: 'Link' }));
  fireEvent.click(await screen.findByText('Latest log'));
  await screen.findByText(code);
  expect(api.guildReports).toHaveBeenCalledTimes(2);
});

it('leaves the landing art out of a pending report link until Home', async () => {
  vi.mocked(api.report).mockReturnValue(new Promise(() => {}));
  window.history.replaceState(null, '', '/' + code + '/encounter/3492/mythic');
  render(<App />);
  expect(splash()).toBe('');
  fireEvent.click(screen.getByRole('button', { name: 'Home' }));
  await screen.findByText('Latest log');
  expect(splash()).toContain('.jpg');
});

it('shows the landing art after a rejected report link and keeps it through a retry', async () => {
  vi.mocked(api.report).mockRejectedValueOnce(new Error('Report unavailable'));
  window.history.replaceState(null, '', '/' + code);
  render(<App />);
  await screen.findByText('Report unavailable');
  expect(splash()).toContain('.jpg');
  vi.mocked(api.report).mockReturnValue(new Promise(() => {}));
  fireEvent.click(screen.getByRole('button', { name: 'Try again' }));
  expect(screen.getByRole<HTMLButtonElement>('button', { name: 'Loading…' }).disabled).toBe(true);
  expect(splash()).toContain('.jpg');
});
