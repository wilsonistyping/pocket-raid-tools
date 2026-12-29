import { act, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import type { Guild, GuildReportsPage } from '@raid/core';
import { api } from '../src/api.js';
import { GuildBrowser } from '../src/components/GuildBrowser.js';
import { upsertGuild } from '../src/history.js';

vi.mock('../src/api.js', () => ({ api: { guildReports: vi.fn(), lookupGuild: vi.fn() } }));

function pending<T>() {
  let resolve!: (value: T) => void;
  let reject!: (error: Error) => void;
  const promise = new Promise<T>((yes, no) => { resolve = yes; reject = no; });
  return { promise, resolve, reject };
}

function page(code: string, more = false): GuildReportsPage {
  return {
    page: 1, hasMorePages: more, total: more ? 2 : 1,
    reports: [{ code, title: code, startTime: 0, endTime: 100 }],
  };
}

const onPick = vi.fn();
const click = (text: string) => fireEvent.click(screen.getByText(text));
const back = () => fireEvent.click(screen.getByTitle('Back to guilds'));

beforeEach(() => {
  upsertGuild({ id: 1, name: 'Guild 1' });
  upsertGuild({ id: 2, name: 'Guild 2' });
  render(<GuildBrowser onPick={onPick} />);
  fireEvent.click(screen.getByRole('button', { name: /Guilds/ }));
});

afterEach(() => {
  localStorage.clear();
  vi.resetAllMocks();
});

it('opens the selected guild’s report when the previous guild finishes last', async () => {
  const first = pending<GuildReportsPage>();
  vi.mocked(api.guildReports).mockReturnValueOnce(first.promise).mockResolvedValueOnce(page('REPORT2'));
  click('Guild 1');
  back();
  click('Guild 2');
  await screen.findByText('REPORT2');
  await act(async () => first.resolve(page('REPORT1')));
  expect(screen.queryByText('REPORT1')).toBeNull();
  click('REPORT2');
  expect(onPick).toHaveBeenCalledWith('REPORT2');
});

it('keeps the new guild loading when an old page fails', async () => {
  const more = pending<GuildReportsPage>();
  const second = pending<GuildReportsPage>();
  vi.mocked(api.guildReports).mockResolvedValueOnce(page('REPORT1', true))
    .mockReturnValueOnce(more.promise).mockReturnValueOnce(second.promise);
  click('Guild 1');
  fireEvent.click(await screen.findByText('Load more'));
  back();
  click('Guild 2');
  await act(async () => more.reject(new Error('Old page failed')));
  expect(screen.queryByText('Old page failed')).toBeNull();
  expect(screen.getByText('Loading…')).toBeTruthy();
  await act(async () => second.resolve(page('REPORT2')));
  expect(screen.getByText('REPORT2')).toBeTruthy();
});

it('ignores a late lookup after choosing a saved guild', async () => {
  const lookup = pending<Guild>();
  vi.mocked(api.lookupGuild).mockReturnValueOnce(lookup.promise);
  vi.mocked(api.guildReports).mockResolvedValueOnce(page('REPORT2')).mockResolvedValueOnce(page('REPORT1'));
  fireEvent.change(screen.getByPlaceholderText('Guild name'), { target: { value: 'Guild 1' } });
  fireEvent.change(screen.getByPlaceholderText('Realm'), { target: { value: 'realm' } });
  click('Find');
  click('Guild 2');
  await screen.findByText('REPORT2');
  await act(async () => lookup.resolve({ id: 1, name: 'Guild 1', lastSeenAt: 0 }));
  expect(screen.getByText('Guild 2')).toBeTruthy();
  click('REPORT2');
  expect(onPick).toHaveBeenCalledWith('REPORT2');
});

it('retains earlier pages and clears a failed-page message on retry', async () => {
  vi.mocked(api.guildReports).mockResolvedValueOnce(page('REPORT1', true))
    .mockRejectedValueOnce(new Error('Page failed'))
    .mockResolvedValueOnce({ ...page('REPORT2'), page: 2, total: 2 });
  click('Guild 1');
  fireEvent.click(await screen.findByText('Load more'));
  await screen.findByText('Page failed');
  click('Load more');
  await screen.findByText('REPORT2');
  expect(screen.getByText('REPORT1')).toBeTruthy();
  expect(screen.queryByText('Page failed')).toBeNull();
  expect(screen.queryByText('Load more')).toBeNull();
});
