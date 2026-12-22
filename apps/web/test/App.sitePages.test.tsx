import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';

vi.mock('../src/api.js', () => ({
  UNAUTHORIZED_EVENT: 'prt-unauthorized',
  api: { report: vi.fn(), guildReports: vi.fn() },
}));

const { api } = await import('../src/api.js');
const { App } = await import('../src/App.js');

const pageTitle = () => screen.getByRole('heading', { level: 1 }).textContent;

beforeEach(() => {
  localStorage.clear();
  window.history.replaceState(null, '', '/');
});
afterEach(cleanup);

it.each([
  ['/privacy', 'Privacy'],
  ['/patch-notes', 'Patch notes'],
  ['/legal', 'Legal'],
])('opens %s from a shared link instead of reading it as a report code', (path, title) => {
  window.history.replaceState(null, '', path);
  render(<App />);
  expect(pageTitle()).toBe(title);
  expect(api.report).not.toHaveBeenCalled();
});

it('moves between the footer pages and back home', () => {
  render(<App />);
  fireEvent.click(screen.getByRole('link', { name: 'Privacy' }));
  expect(window.location.pathname).toBe('/privacy');
  expect(pageTitle()).toBe('Privacy');
  // No link to the page you are on.
  expect(screen.queryByRole('link', { name: 'Privacy' })).toBeNull();

  fireEvent.click(screen.getByRole('link', { name: 'Patch notes' }));
  expect(window.location.pathname).toBe('/patch-notes');
  expect(pageTitle()).toBe('Patch notes');

  fireEvent.click(screen.getByRole('button', { name: /Back/ }));
  expect(window.location.pathname).toBe('/');
  expect(screen.getByRole('link', { name: 'Privacy' })).toBeTruthy();
});
