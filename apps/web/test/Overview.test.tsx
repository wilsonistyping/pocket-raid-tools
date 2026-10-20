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
      encounterID: 3420, difficulty: 5, name: 'Test boss', kind: 'raid',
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
  expect(onOpenEncounter).toHaveBeenCalledWith({ encounterID: 3420, difficulty: 5 }, 'byPull', 2);

  fireEvent.click(screen.getByRole('button', { name: 'Duration' }));
  expect(document.querySelector('.ov-card')?.getAttribute('title')).toBe('Pull 2 — Wipe (10.75%)');
  expect(screen.getByText('Last pull').parentElement?.textContent).toContain('Wipe 2');

  fireEvent.click(screen.getByRole('button', { name: 'Collapse Test boss' }));
  expect(screen.queryByTitle('Pull 2 — Wipe (10.75%)')).toBeNull();
  fireEvent.click(screen.getByRole('button', { name: 'Expand Test boss' }));
  expect(screen.getByTitle('Pull 2 — Wipe (10.75%)')).toBeTruthy();
});

/**
 * Report hM1HVF4qdAZcjaBk: one Heroic kill of The Coiled Altar (fight 3), then Mythic prog on the
 * same boss (fights 7-19). WCL gives both difficulties encounterID 3429; they must be two panels,
 * each numbering its own pulls and opening its own difficulty.
 */
it('splits a boss pulled on two difficulties into separate panels', () => {
  const fight = (id: number, difficulty: number, kill: boolean) => ({
    id, encounterID: 3429, name: 'The Coiled Altar', kill,
    bossPercentage: kill ? 0 : 50, fightPercentage: kill ? 0 : 50,
    startTime: id * 100_000, endTime: id * 100_000 + 60_000,
    difficulty, friendlyPlayers: [],
  });
  const report: ReportMeta = {
    code: 'hM1HVF4qdAZcjaBk', title: 'Mixed difficulty', startTime: 0, endTime: 2_000_000,
    actors: [], abilities: [], zoneName: 'The Venomous Abyss',
    encounters: [
      { encounterID: 3429, difficulty: 4, name: 'The Coiled Altar', kind: 'raid', pulls: [fight(3, 4, true)] },
      { encounterID: 3429, difficulty: 5, name: 'The Coiled Altar', kind: 'raid', pulls: [7, 8, 9].map((id) => fight(id, 5, false)) },
    ],
  };
  const onOpenEncounter = vi.fn();
  render(<Overview report={report} onOpenEncounter={onOpenEncounter} onRefresh={vi.fn()} refreshing={false} onPatchNotes={vi.fn()} />);

  const panels = document.querySelectorAll('.ov-panel');
  expect(panels).toHaveLength(2);
  expect(panels[0]?.querySelector('.ov-diff')?.textContent).toBe('Heroic');
  expect(panels[1]?.querySelector('.ov-diff')?.textContent).toBe('Mythic');
  // One boss, not two, in the report totals.
  expect(document.querySelector('.ov-summary-top')?.textContent).toContain('1 boss');

  // Mythic pull numbering starts at 1: the Heroic kill is not "Pull 1" of the Mythic panel.
  fireEvent.click(screen.getByTitle('Pull 1 — Wipe (50%)'));
  expect(onOpenEncounter).toHaveBeenCalledWith({ encounterID: 3429, difficulty: 5 }, 'byPull', 7);
  fireEvent.click(panels[0]!.querySelector('.ov-panel-open')!);
  expect(onOpenEncounter).toHaveBeenLastCalledWith({ encounterID: 3429, difficulty: 4 }, 'byPlayer');
});
