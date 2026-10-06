import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';
import type { ReportMeta } from '@raid/core';
import { Overview } from '../src/components/Overview.js';

afterEach(cleanup);

it('keeps exact HP in the tooltip, colors displayed HP, and preserves pull actions', () => {
  const report: ReportMeta = {
    code: 'TESTREPORT00', title: 'Test report', startTime: 0, endTime: 500_000,
    actors: [], abilities: [], zoneName: 'Test raid',
    encounters: [{
      encounterID: 3420, name: 'Test boss', kind: 'raid',
      pulls: [60, 10.75].map((pct, i) => ({
        id: i + 1, encounterID: 3420, name: 'Test boss', kill: false,
        bossPercentage: pct, fightPercentage: pct,
        startTime: i * 200_000, endTime: i * 200_000 + (i + 1) * 60_000,
        difficulty: 5, friendlyPlayers: [],
      })),
    }],
  };
  const onOpenEncounter = vi.fn();
  render(<Overview report={report} onOpenEncounter={onOpenEncounter} onRefresh={vi.fn()} refreshing={false} />);

  const pull = screen.getByTitle('Pull 2 — Wipe (10.75%)');
  expect(pull.querySelector('.ov-card-pct')?.textContent).toBe('10%');
  expect(pull.querySelector('.ov-card-pct')?.getAttribute('style')).toContain('var(--pct-purple)');
  fireEvent.click(pull);
  expect(onOpenEncounter).toHaveBeenCalledWith(3420, 'byPull', 2);

  fireEvent.click(screen.getByRole('button', { name: 'Duration' }));
  expect(document.querySelector('.ov-card')?.getAttribute('title')).toBe('Pull 2 — Wipe (10.75%)');
  expect(screen.getByText('Last pull').parentElement?.textContent).toContain('Wipe 2');

  fireEvent.click(screen.getByRole('button', { name: 'Collapse Test boss' }));
  expect(screen.queryByTitle('Pull 2 — Wipe (10.75%)')).toBeNull();
  fireEvent.click(screen.getByRole('button', { name: 'Expand Test boss' }));
  expect(screen.getByTitle('Pull 2 — Wipe (10.75%)')).toBeTruthy();
});
