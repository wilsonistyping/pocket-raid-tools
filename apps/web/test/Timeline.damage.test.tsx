import { cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { CooldownUse, DamageTakenMark } from '@raid/core';
import { Timeline, useKey, type TimelineRow } from '../src/components/Timeline.js';

const pointer = vi.hoisted(() => ({ kind: 'fine' }));
vi.mock('../src/responsive.js', async (importOriginal) => ({
  ...await importOriginal<typeof import('../src/responsive.js')>(),
  usePointerKind: () => pointer.kind,
}));
vi.mock('../src/api.js', () => ({ api: { spellTooltip: async () => null } }));

// Synthetic test row. Its first two icons overlap at 10px/s. Both time and the
// death skull have already shifted 20s to align the row, but the linked death has not.
const hit: DamageTakenMark = {
  kind: 'damage', abilityName: 'Storm', abilityId: 2, actorId: 7, pullId: 19,
  offsetMs: 32_003, amount: 94_732, absorbed: 2_090, unmitigatedAmount: 101_500,
  overkill: 1_431, sourceName: 'Cloud', hitCount: 3, durationMs: 1_300,
  deathOffsetMs: 13_312, hpPctMax: 0.712,
};
const shielded: DamageTakenMark = {
  kind: 'damage', abilityName: 'Wave', abilityId: 3, actorId: 7, pullId: 19,
  offsetMs: 32_003, amount: 0, absorbed: 8_133, hitCount: 1, hpPctMax: 0,
};
const row: TimelineRow = {
  id: 19, labelMain: 'Pull 2', durationMs: 90_000, startMs: 20_000, deaths: [33_312],
  uses: [hit, shielded, { ...hit, abilityName: 'Rain', offsetMs: 70_000, deathOffsetMs: undefined }],
};

beforeEach(() => {
  pointer.kind = 'fine';
  vi.spyOn(HTMLElement.prototype, 'clientWidth', 'get').mockReturnValue(1050);
  vi.stubGlobal('ResizeObserver', class {
    constructor(private callback: () => void) {}
    observe() { this.callback(); }
    disconnect() {}
  });
});

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

describe('Damage taken timeline', () => {
  it('fits counts between individual hits and keeps the fatal amount after a tight volley', () => {
    const pulse = { ...hit, deathOffsetMs: undefined, amount: 857_632, hitCount: 19 };
    const fatal = { ...hit, amount: 37_387, hitCount: 1, offsetMs: 50_000, deathOffsetMs: 30_010 };
    const { container, rerender } = render(<Timeline rows={[{ ...row, deaths: [50_010], uses: [
      { ...pulse, offsetMs: 23_000 }, { ...pulse, offsetMs: 44_000 }, fatal,
    ] }]} maxMs={90_000} />);
    const amounts = () => [...container.querySelectorAll('.tl-dmg-amt')].map((el) => el.textContent);
    expect(amounts()).toEqual(['858k (19)', '858k', '37k']);
    rerender(<Timeline rows={[{ ...row, deaths: [50_010], uses: [
      { ...pulse, offsetMs: 49_740 }, { ...pulse, offsetMs: 49_830 }, { ...pulse, offsetMs: 49_887 }, fatal,
    ] }]} maxMs={90_000} />);
    expect(amounts()).toEqual(['37k']);
    expect(screen.getAllByRole('button', { name: /Storm/ })).toHaveLength(4);
  });

  it('shows precise hover data in pull time, without relying on a Wowhead description', async () => {
    render(<Timeline rows={[row]} maxMs={90_000} anchorMs={35_000} />);
    const storm = screen.getByRole('button', { name: /Storm, 0:12.003/ });
    fireEvent.mouseEnter(storm);
    await screen.findByText('Storm');
    for (const stat of ['0:12.003–0:13.303', 'Cloud', '3 hits', '94,732', '(71.2% max HP)', '2,090', '101,500', '1,431']) {
      expect(screen.getByText(stat)).toBeTruthy();
    }
  });

  it('inspects both overlapping hits and opens only the linked death in original time', async () => {
    const skull = vi.fn();
    const lethal = vi.fn();
    render(<Timeline rows={[row]} maxMs={90_000} anchorMs={35_000} onDeathClick={skull} onDamageDeath={lethal} />);
    const wave = screen.getByRole('button', { name: /Wave.*fully absorbed/ });
    wave.focus();
    fireEvent.click(wave);
    const panel = within(await screen.findByRole('dialog'));
    expect(panel.getByText('Wave')).toBeTruthy();
    expect(panel.getByText('2 / 2')).toBeTruthy();
    expect(panel.getByText('8,133')).toBeTruthy();
    expect(panel.getByText('(0.0% max HP)')).toBeTruthy();
    expect(panel.queryByText('Death details')).toBeNull();
    fireEvent.click(panel.getByRole('button', { name: 'Previous damage event' }));
    expect(panel.getByText('Storm')).toBeTruthy();
    fireEvent.click(panel.getByRole('button', { name: 'Death details' }));
    expect(lethal).toHaveBeenCalledWith('19:7:13312');
    expect(skull).not.toHaveBeenCalled();
    expect(screen.queryByRole('dialog')).toBeNull();
    expect(document.activeElement).toBe(wave);
    fireEvent.click(screen.getByRole('button', { name: 'Death details at 0:13' }));
    expect(skull).toHaveBeenCalledWith(19, 13_312);
  });

  it('keeps the row callback for consumers without a keyed death handler', () => {
    const open = vi.fn();
    render(<Timeline rows={[row]} maxMs={90_000} anchorMs={35_000} onDeathClick={open} />);
    fireEvent.click(screen.getByRole('button', { name: /Storm/ }));
    fireEvent.click(screen.getByRole('button', { name: 'Death details' }));
    expect(open).toHaveBeenCalledWith(19, 13_312);
  });

  it('dismisses a filtered hit on the same pull even when its overlapping opener remains', () => {
    const view = (uses: TimelineRow['uses']) => (
      <Timeline rows={[{ ...row, uses }]} maxMs={90_000} rowJump={{ mode: 'byPlayer', originId: 7 }}
        onDamageDeath={vi.fn()} />
    );
    const { rerender } = render(view([hit, shielded]));
    const wave = screen.getByRole('button', { name: /Wave/ });
    wave.focus();
    fireEvent.click(wave);
    fireEvent.click(screen.getByRole('button', { name: 'Previous damage event' }));
    expect(screen.getByRole('button', { name: 'Death details' })).toBeTruthy();
    rerender(view([shielded]));
    expect(screen.queryByRole('dialog')).toBeNull();
    expect(document.activeElement).toBe(screen.getByRole('button', { name: /Wave/ }));
    rerender(view([hit, shielded]));
    expect(screen.queryByRole('dialog')).toBeNull();
  });

  it('cycles through simultaneous impacts of the same spell from the same source', () => {
    const second = { ...hit, amount: 54_321, deathOffsetMs: undefined };
    render(<Timeline rows={[{ ...row, uses: [hit, second] }]} maxMs={90_000} />);
    fireEvent.click(screen.getByRole('button', { name: /Storm.*54321/ }));
    const panel = within(screen.getByRole('dialog'));
    expect(panel.getByText('54,321')).toBeTruthy();
    fireEvent.click(panel.getByRole('button', { name: 'Next damage event' }));
    expect(panel.getByText('94,732')).toBeTruthy();
    fireEvent.click(panel.getByRole('button', { name: 'Previous damage event' }));
    expect(panel.getByText('54,321')).toBeTruthy();
  });

  it('refreshes the inspected hit and its neighbors in pull time, then closes when the row leaves', () => {
    const twin = { ...hit, sourceId: 18, sourceName: 'Gale', deathOffsetMs: undefined };
    const { rerender } = render(<Timeline rows={[{ ...row, uses: [hit, twin, shielded] }]} maxMs={90_000} />);
    fireEvent.click(screen.getByRole('button', { name: /Wave/ }));
    fireEvent.click(screen.getByRole('button', { name: 'Previous damage event' }));
    const panel = within(screen.getByRole('dialog'));
    expect(panel.getByText('Gale')).toBeTruthy();
    rerender(<Timeline rows={[{ ...row, startMs: 0, uses: [
      { ...hit, offsetMs: 12_003 }, { ...twin, offsetMs: 12_003, amount: 82_100 },
    ] }]} maxMs={90_000} />);
    expect(panel.getByText('82,100')).toBeTruthy();
    expect(panel.getByText('2 / 2')).toBeTruthy();
    fireEvent.click(panel.getByRole('button', { name: 'Next damage event' }));
    expect(panel.getByText('Cloud')).toBeTruthy();
    rerender(<Timeline rows={[]} maxMs={90_000} />);
    expect(screen.queryByRole('dialog')).toBeNull();
  });

  it.each([
    ['byPlayer', 7, 'byPull', 7],
    ['byPlayer', 7, 'byPlayer', 8],
    ['byPull', 19, 'byPull', 20],
  ] as const)('dismisses the inspector on a change from %s %i to %s %i', (mode, id, nextMode, nextId) => {
    const view = (mode: 'byPlayer' | 'byPull', originId: number) => (
      <Timeline rows={[{ ...row }]} maxMs={90_000} rowJump={{ mode, originId }} onDamageDeath={vi.fn()} />
    );
    const { rerender } = render(view(mode, id));
    fireEvent.click(screen.getByRole('button', { name: /Storm/ }));
    rerender(view(mode, id));
    expect(screen.getByRole('button', { name: 'Death details' })).toBeTruthy();
    rerender(view(nextMode, nextId));
    expect(screen.queryByRole('dialog')).toBeNull();
    rerender(view(mode, id));
    expect(screen.queryByRole('dialog')).toBeNull();
  });

  it('shows overkill without lethal styling or a death link when the player survived', async () => {
    pointer.kind = 'coarse';
    render(<Timeline rows={[row]} maxMs={90_000} onDamageDeath={vi.fn()} />);
    const rain = screen.getByRole('button', { name: /Rain/ });
    expect(rain.getAttribute('aria-label')).not.toContain('lethal');
    expect(rain.classList.contains('tl-dmg-lethal')).toBe(false);
    expect(screen.getByRole('button', { name: /Storm.*lethal/ })).toBeTruthy();
    fireEvent.click(rain);
    const panel = within(screen.getByRole('dialog'));
    expect(await panel.findByText('Rain')).toBeTruthy();
    expect(panel.getByText('Overkill')).toBeTruthy();
    expect(panel.getByText('1,431').classList.contains('dmg-tip-lethal')).toBe(false);
    expect(panel.queryByText('Death details')).toBeNull();
    expect(panel.queryByRole('button', { name: 'Next damage event' })).toBeNull();
    fireEvent.keyDown(document.activeElement!, { key: 'Escape' });
    expect(screen.queryByRole('dialog')).toBeNull();
  });

  it('prefers the visible hit when an adjacent row’s expanded touch target covers it', async () => {
    pointer.kind = 'coarse';
    const other = { ...row, id: 20, labelMain: 'Pull 3', uses: [shielded] };
    render(<Timeline rows={[row, other]} maxMs={90_000} />);
    const storm = screen.getByRole('button', { name: /Storm/ });
    const coveredBy = screen.getAllByRole('button', { name: /Wave/ })[1]!;
    Object.defineProperty(document, 'elementsFromPoint', {
      configurable: true,
      value: () => [coveredBy, storm.querySelector('.tl-cast-img'), storm],
    });
    try {
      fireEvent.click(coveredBy, { detail: 1 });
      const panel = within(screen.getByRole('dialog'));
      expect(await panel.findByText('Storm')).toBeTruthy();
      expect(panel.getByText('Pull 2')).toBeTruthy();
    } finally {
      Reflect.deleteProperty(document, 'elementsFromPoint');
    }
  });
});

const cast: CooldownUse = {
  abilityId: 8, actorId: 4, abilityName: 'Shelter', category: 'defensive_personal',
  lane: 'defensive', pullId: 19, offsetMs: 65_000, durationMs: 15_000,
};
const shifted = { ...cast, offsetMs: 85_000 };

it('keeps selections in pull time and clips the painted duration at the shifted pull end', () => {
  const select = vi.fn();
  const { container } = render(
    <Timeline rows={[{ ...row, uses: [shifted] }]} maxMs={100_000} anchorMs={35_000}
      selectedUseKey={useKey(cast)} onSelectUse={select} />,
  );
  const button = container.querySelector<HTMLButtonElement>('.tl-cast')!;
  expect(button.classList.contains('is-selected')).toBe(true);
  expect(button.style.left).toBe('85%');
  expect(container.querySelector<HTMLElement>('.tl-window')!.style.width).toBe('5%');
  fireEvent.click(button);
  expect(select).toHaveBeenCalledWith(cast);
});
it('names a boss cast and opens its pull time and caster from the keyboard', async () => {
  render(<Timeline rows={[{ ...row, uses: [shifted] }]} maxMs={100_000} anchorMs={35_000}
    castSource={(id) => id === cast.actorId ? 'Cloud' : undefined} />);
  const button = screen.getByRole('button', { name: 'Shelter, Cloud, 1:05.000' });
  button.focus();
  button.click();
  const panel = within(await screen.findByRole('dialog', { name: 'Shelter' }));
  expect(panel.getByText('Cloud')).toBeTruthy();
  expect(panel.getByText('1:05.000')).toBeTruthy();
});

it('shows distinct caster names on one aligned boss mark in both hover and touch views', async () => {
  const waves = { ...shifted, abilityName: 'Caustic Waves', actorId: 113, casterIds: [113, 111, 114] };
  const names = new Map([[111, "Ula'tek"], [113, 'Gore Rattle'], [114, 'Gore Rattle']]);
  render(<Timeline rows={[{ ...row, uses: [waves] }]} maxMs={100_000} anchorMs={35_000}
    castSource={(id) => names.get(id)} />);
  const button = screen.getByRole('button', { name: "Caustic Waves, Gore Rattle, Ula'tek, 1:05.000" });
  fireEvent.mouseEnter(button);
  expect(await screen.findByText("Gore Rattle, Ula'tek")).toBeTruthy();
  fireEvent.mouseLeave(button);
  fireEvent.click(button);
  const panel = within(await screen.findByRole('dialog', { name: 'Caustic Waves' }));
  expect(panel.getByText("Gore Rattle, Ula'tek")).toBeTruthy();
  expect(panel.getByText('1:05.000')).toBeTruthy();
});

it('opens the painted boss cast when a later cast’s touch padding overlaps', async () => {
  pointer.kind = 'coarse';
  const later = { ...shifted, abilityName: 'Torrent', abilityId: 10, offsetMs: 87_000 };
  render(<Timeline rows={[{ ...row, uses: [shifted, later] }]} maxMs={100_000}
    castSource={() => 'Cloud'} />);
  const shelter = screen.getByRole('button', { name: /Shelter/ });
  const torrent = screen.getByRole('button', { name: /Torrent/ });
  Object.defineProperty(document, 'elementsFromPoint', {
    configurable: true,
    value: () => [torrent, shelter.querySelector('.tl-cast-img'), shelter],
  });
  try {
    fireEvent.click(torrent, { detail: 1 });
    expect(await screen.findByRole('dialog', { name: 'Shelter' })).toBeTruthy();
  } finally {
    Reflect.deleteProperty(document, 'elementsFromPoint');
  }
});
