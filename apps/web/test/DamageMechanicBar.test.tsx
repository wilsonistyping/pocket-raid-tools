import { useState } from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { act, fireEvent, render, screen, within } from '@testing-library/react';
import type { DamageMechanic } from '@raid/core';
import { DamageMechanicBar, defaultDamageIds } from '../src/components/DamageMechanicBar.js';
import { FilterSlot } from '../src/components/FilterSlot.js';
import { useBreakpoint, usePointerKind } from '../src/responsive.js';

vi.mock('../src/responsive.js', () => ({
  useBreakpoint: vi.fn(() => 'desktop'),
  usePointerKind: vi.fn(() => 'fine'),
}));
vi.mock('../src/api.js', () => ({ api: { spellTooltip: vi.fn(async () => null) } }));

// Ranked subset of the Midnight Falls DamageTaken table. The two Starsplinter effects
// have identical names and icons but distinct report IDs and damage totals.
const mechanics: DamageMechanic[] = [
  { abilityId: 1249797, name: 'Shattered Sky', total: 2959571211, marquee: true, victimCount: 22 },
  { abilityId: 1281473, name: 'Starsplinter', total: 111574559 },
  { abilityId: 1254076, name: "Heaven's Glaives", total: 80946066 },
  { abilityId: 1279581, name: 'Starsplinter', total: 9660544 },
];

function Picker() {
  const [ids, select] = useState(defaultDamageIds(mechanics));
  return (
    <FilterSlot label="Mechanics">
      <DamageMechanicBar
        mechanics={mechanics}
        selected={new Set(ids)}
        onToggle={(id) => select(ids.includes(id) ? ids.filter((n) => n !== id) : [...ids, id])}
        onSelectOnly={select}
      />
    </FilterSlot>
  );
}

const button = (name: string) => screen.getByRole('button', { name });
const active = () => screen.queryAllByRole('button', { pressed: true }).map((b) => b.getAttribute('aria-label'));

afterEach(() => {
  vi.mocked(useBreakpoint).mockReturnValue('desktop');
  vi.mocked(usePointerKind).mockReturnValue('fine');
  vi.useRealTimers();
});

describe('Damage mechanics', () => {
  it('labels the ranked totals consistently on the picker and the desktop card', async () => {
    render(<Picker />);
    const group = screen.getByRole('group', { name: 'WCL damage total across all pulls' });
    const total = `WCL damage total across all pulls — ${(2959571211).toLocaleString()}`;
    expect(within(group).getByTitle(total).textContent).toBe('2.96B');
    fireEvent.click(button('Inspect Shattered Sky'));
    expect(await screen.findByText(total)).toBeTruthy();
    expect(screen.getByText('22 players')).toBeTruthy();
    expect(active()).toEqual(['Shattered Sky']);
  });

  it('preserves the server ranking and toggles same-name effects independently', () => {
    render(<Picker />);
    fireEvent.click(button('All'));
    expect(active()).toEqual(['Shattered Sky', 'Starsplinter #1281473', "Heaven's Glaives", 'Starsplinter #1279581']);
    fireEvent.click(button('Starsplinter #1281473'));
    expect(active()).toEqual(['Shattered Sky', "Heaven's Glaives", 'Starsplinter #1279581']);
    fireEvent.click(button('None'));
    expect(active()).toEqual([]);
    fireEvent.click(button('Defaults'));
    expect(active()).toEqual(['Shattered Sky']);
    expect(defaultDamageIds(mechanics.slice(1))).toEqual([1281473]);
    expect(defaultDamageIds([])).toEqual([]);
  });

  it('keeps selections outside a search, then isolates the matching spell across all rows', () => {
    render(<Picker />);
    const search = screen.getByRole('searchbox');
    fireEvent.change(search, { target: { value: ' GLaiVeS ' } });
    fireEvent.click(button("Heaven's Glaives"));
    fireEvent.change(search, { target: { value: '' } });
    expect(active()).toEqual(['Shattered Sky', "Heaven's Glaives"]);
    fireEvent.change(search, { target: { value: '#1279581' } });
    expect(screen.queryByText('#1281473')).toBeNull();
    fireEvent.click(button('Show only Starsplinter #1279581'));
    fireEvent.change(search, { target: { value: '' } });
    expect(active()).toEqual(['Starsplinter #1279581']);
    fireEvent.click(button('Mechanics 1 of 4 selected'));
    expect(screen.getByText('Starsplinter #1279581')).toBeTruthy();
    expect(screen.queryByRole('searchbox')).toBeNull();
    fireEvent.click(button('Mechanics 1 of 4 selected'));
    expect(active()).toEqual(['Starsplinter #1279581']);
  });

  it('supports right-click isolation and hiding', () => {
    render(<Picker />);
    fireEvent.contextMenu(button("Heaven's Glaives"));
    fireEvent.click(button('Show only'));
    expect(active()).toEqual(["Heaven's Glaives"]);
    fireEvent.contextMenu(button("Heaven's Glaives"));
    fireEvent.click(button('Hide'));
    expect(active()).toEqual([]);
  });

  it('allows touch inspection without changing a selection or inventing missing player counts', async () => {
    vi.mocked(useBreakpoint).mockReturnValue('phone');
    vi.mocked(usePointerKind).mockReturnValue('coarse');
    render(<Picker />);
    fireEvent.click(button('Mechanics'));
    fireEvent.click(button('Show only Starsplinter #1281473'));
    fireEvent.click(button('Inspect Starsplinter #1281473'));
    const info = within(screen.getByRole('dialog', { name: 'Starsplinter #1281473' }));
    expect(await info.findByText(`WCL damage total across all pulls — ${(111574559).toLocaleString()}`)).toBeTruthy();
    expect(info.queryByText(/players?|undefined/)).toBeNull();
    expect(active()).toEqual(['Starsplinter #1281473']);
  });

  it('opens the same actions on long press without also toggling on release', () => {
    vi.useFakeTimers();
    vi.mocked(useBreakpoint).mockReturnValue('phone');
    vi.mocked(usePointerKind).mockReturnValue('coarse');
    render(<Picker />);
    fireEvent.click(button('Mechanics'));
    const row = button("Heaven's Glaives");
    fireEvent.pointerDown(row, { pointerType: 'touch' });
    act(() => vi.advanceTimersByTime(500));
    fireEvent.pointerUp(row);
    fireEvent.click(row);
    expect(active()).toEqual(['Shattered Sky']);
    fireEvent.click(button('Show only'));
    expect(active()).toEqual(["Heaven's Glaives"]);
  });
});
