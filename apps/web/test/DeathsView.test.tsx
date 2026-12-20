import { StrictMode } from 'react';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { DeathReport } from '@raid/core';
import { DeathsView, type DeathsViewMemory } from '../src/components/DeathsView.js';

const scroll = vi.fn();
beforeEach(() => {
  scroll.mockClear();
  Element.prototype.scrollIntoView = scroll;
});
afterEach(() => {
  cleanup();
  delete (Element.prototype as Partial<Element>).scrollIntoView;
});

// Anonymized rows from Midnight Falls. The first two are separate lives on one pull.
function death(key: string, pullNumber: number, killingBlow?: DeathReport['killingBlow']): DeathReport {
  const [pullId, actorId, offsetMs] = key.split(':').map(Number);
  return {
    key, pullId, pullNumber, actorId, offsetMs, name: `Player ${actorId}`, killingBlow,
    preventability: 'unknown', signals: [], damageBreakdown: [], recentDamage: [], defenses: [], detailed: false,
  };
}

const lance = { abilityId: 1253878, abilityName: "Heaven's Lance", sourceName: "L'ura" };
const first = death('3:67:82581', 1, { ...lance, amount: 30107, overkill: 409386 });
const second = death('3:67:122652', 1, { ...lance, amount: 159695, overkill: 106045 });
const wipe = { abilityId: 1286276, abilityName: 'Terminate' };
const third: DeathReport = { ...death('3:25:139200', 1, wipe), preventability: 'no_fault' };
const later = death('29:67:247724', 26, { ...lance, amount: 147014, overkill: 67728 });
const props = {
  deaths: [first, second, third, later], loading: false, error: null, playerFilter: null,
  selectedDeathKey: null, onSelectDeath: vi.fn(),
};
// The real Coiled Altar event keys alone suffice for pagination.
const altar = `
  37:11:23213 37:2:23215 37:128:23215 37:12:40115 37:5:40116 37:125:61032 37:129:77109 37:40:77111
  37:187:152490 37:136:152683 37:8:167779 37:138:168260 37:9:170262 37:41:172289 37:120:175672
  37:134:176251 37:4:181510 37:128:185602 37:35:185602 37:1:186934 38:40:61153 38:125:61154
  39:5:61114 39:129:171663 39:125:192855 39:127:194763 39:1:197822 39:11:320382 39:41:350705
  39:40:380539 39:1:382018 39:135:383229 39:2:383960 39:35:386358 39:120:387123 39:9:387643
  39:134:389676 39:8:391479 39:136:395847 39:4:395850 39:122:396028 39:187:397086 39:12:398275
  39:130:400013 39:129:405503 39:138:407511 40:135:135948 40:35:191395 40:11:317957 40:2:317959
  40:4:317962 40:134:317977 40:187:317978 40:40:347804 40:1:383829 40:122:392829 40:125:392830 40:136:393642
`.trim().split(/\s+/).map((key) => death(key, Number(key.split(':')[0]) - 36));
const button = (name: string | RegExp) => screen.getByRole('button', { name });
const click = (name: string | RegExp) => fireEvent.click(button(name));
const rows = () => screen.queryAllByRole('button', { name: /^Pull \d+, death/ });
const pressed = (name: string) => button(name).getAttribute('aria-pressed');
const scrolled = () => scroll.mock.contexts.at(-1) as HTMLElement | undefined;
const memoryRef = () => ({ current: null as DeathsViewMemory | null });

describe('Deaths list', () => {
  it('orders newest pulls first and preserves event identity and direct fatal-hit evidence', () => {
    const onSelectDeath = vi.fn();
    render(<DeathsView {...props} selectedDeathKey={second.key} onSelectDeath={onSelectDeath} />);
    expect(rows()[0]).toBe(button(/^Pull 26, death 1/));
    expect(button(/Pull 1, death 1.*L'ura, Hit 30107, Overkill 409386/)).toBeTruthy();
    expect(button(/Pull 1, death 2/).getAttribute('aria-current')).toBe('true');
    click(/Pull 1, death 2/);
    expect(onSelectDeath).toHaveBeenCalledWith(second);
    expect(screen.queryByText(/likely|preventable|partly/i)).toBeNull();
    click('Latest pull');
    expect(rows()).toEqual([button(/^Pull 26, death 1/)]);
  });

  it('never substitutes an older death for a deathless latest pull', () => {
    render(<DeathsView {...props} latestPullId={40} />);
    click('Latest pull');
    expect(rows()).toHaveLength(0);
    expect(screen.getByText(/No matching deaths on the latest pull/)).toBeTruthy();
  });

  it('counts distinct pulls before filtering and drills into each matching life', () => {
    render(<DeathsView {...props} />);
    click('Repeats 1');
    const name = /Player 67, Heaven's Lance, 2 pulls overall, 2 first deaths overall/;
    click(name);
    expect(rows()).toHaveLength(3);
    click('Increase cutoff');
    click(name);
    expect(rows()).toHaveLength(2);
    expect(screen.queryByRole('button', { name: /Pull 1, death 2/ })).toBeNull();
    click('Decrease cutoff');
    click(name);
    expect(rows()).toHaveLength(3);
  });

  it('shows the shared identity once and keeps exact evidence and selection on each repeat', () => {
    const onSelectDeath = vi.fn();
    render(<DeathsView {...props} selectedDeathKey={second.key} onSelectDeath={onSelectDeath} />);
    click('Repeats 1');
    const group = button(/Player 67, Heaven's Lance, 2 pulls overall/);
    fireEvent.click(group);
    expect(screen.getAllByText('Player 67')).toHaveLength(1);
    expect(screen.getAllByText("Heaven's Lance")).toHaveLength(1);
    const life = button(/Pull 1, death 2, 2:02.7, Player 67, Heaven's Lance, L'ura, Hit 159695, Overkill 106045/);
    expect(life.getAttribute('aria-current')).toBe('true');
    expect(life.textContent).toContain("L'ura");
    expect(life.textContent).toContain('159,695');
    expect(life.textContent).toContain('+106,045');
    fireEvent.click(life);
    expect(onSelectDeath).toHaveBeenCalledWith(second);
    fireEvent.click(group);
    expect(rows()).toHaveLength(0);
  });

  it('keeps same-name spell IDs, players, and missing killing blows separate', () => {
    const split = { abilityName: 'Starsplinter', abilityId: 1279581 };
    const deaths = [
      first, second,
      death('14:21:200194', 12, split), death('23:21:211459', 20, { ...split, abilityId: 1281473 }),
      death('40:39:220976', 37, split),
    ];
    const { rerender } = render(<DeathsView {...props} deaths={deaths} />);
    expect(button('Repeats 0')).toBeTruthy();
    click(/Any ability/);
    expect(screen.getByRole('option', { name: /Starsplinter #1279581/ })).toBeTruthy();
    expect(screen.getByRole('option', { name: /Starsplinter #1281473/ })).toBeTruthy();
    rerender(<DeathsView {...props} deaths={[death('37:136:152683', 1), death('40:136:393642', 4)]} />);
    expect(button('Repeats 0')).toBeTruthy();
    expect(screen.getAllByText('Unknown')).toHaveLength(2);
  });

  it('keeps a zero-count spell visible and removable when another filter excludes it', () => {
    const { rerender } = render(<DeathsView {...props} />);
    click(/Any ability/);
    fireEvent.click(screen.getByRole('option', { name: /Terminate/ }).querySelector('button')!);
    fireEvent.keyDown(window, { key: 'Escape' });
    click('No-fault');
    expect(rows()).toEqual([button(/Pull 1, death 3.*No-fault/)]);
    click('Increase cutoff');
    expect(rows()).toHaveLength(0);
    expect(button(/Terminate.*0/)).toBeTruthy();
    click('Decrease cutoff');
    rerender(<DeathsView {...props} playerFilter={67} />);
    expect(button(/Terminate.*0/)).toBeTruthy();
    click('Clear filters');
    expect(rows()).toHaveLength(3);
    rerender(<DeathsView {...props} playerFilter={25} />);
    click('Increase cutoff');
    expect(rows()).toHaveLength(0);
    click('Decrease cutoff');
    click('Hide no-fault');
    expect(rows()).toHaveLength(0);
  });

  it('pages through every Coiled Altar death and returns to page one on scope changes', () => {
    const deaths = altar;
    const { rerender } = render(<DeathsView {...props} deaths={deaths} />);
    const labels = () => rows().map((row) => row.getAttribute('aria-label'));
    const pageOne = labels();
    click('Next page');
    expect(new Set([...pageOne, ...labels()]).size).toBe(deaths.length);
    rerender(<DeathsView {...props} deaths={deaths} playerFilter={11} />);
    expect(rows()).toHaveLength(3);
    expect(screen.queryByRole('button', { name: 'Next page' })).toBeNull();
  });

  it('offers recovery for failed or incomplete lists', () => {
    const retry = vi.fn();
    const { rerender } = render(<DeathsView {...props} deaths={null} error="Unavailable" onRetry={retry} />);
    click('Retry');
    expect(retry).toHaveBeenCalledOnce();
    rerender(<DeathsView {...props} totalDeaths={5} onRetry={retry} />);
    expect(screen.getByRole('alert').textContent).toContain('1 death missing');
    click('Retry');
    expect(retry).toHaveBeenCalledTimes(2);
    rerender(<DeathsView {...props} totalDeaths={5} loading onRetry={retry} />);
    expect(button('Retry').hasAttribute('disabled')).toBe(true);
  });

  it('keeps the filtered list usable and identifies stale results after a failed refresh', () => {
    const retry = vi.fn();
    const select = vi.fn();
    const { rerender } = render(<DeathsView {...props} />);
    click('No-fault');
    const row = button(/Pull 1, death 3.*No-fault/);
    rerender(<DeathsView {...props} error="The request timed out." onRetry={retry} onSelectDeath={select} />);
    expect(screen.getByRole('alert').textContent).toContain('The request timed out. Showing earlier results.');
    expect(rows()).toEqual([row]);
    fireEvent.click(row);
    expect(select).toHaveBeenCalledWith(third);
    click('Retry');
    expect(retry).toHaveBeenCalledOnce();
    rerender(<DeathsView {...props} />);
    expect(screen.queryByRole('alert')).toBeNull();
    expect(pressed('No-fault')).toBe('true');
  });
});

describe('Deaths list context across a remount', () => {
  const group = /^Player 67, Heaven's Lance/;

  function openRepeat(memory: ReturnType<typeof memoryRef>) {
    const onSelectDeath = vi.fn();
    const view = render(<DeathsView {...props} memory={memory} onSelectDeath={onSelectDeath} />);
    click('Hide no-fault');
    click('Repeats 1');
    click(group);
    click(/Pull 1, death 2/);
    expect(onSelectDeath).toHaveBeenCalledWith(second);
    view.unmount();
  }

  it('restores filters, view and the open group, and keeps the reopened death in view', () => {
    const memory = memoryRef();
    openRepeat(memory);
    const { container, rerender } = render(<DeathsView {...props} memory={memory} selectedDeathKey={second.key} />);
    expect(pressed('Hide no-fault')).toBe('true');
    expect(pressed('Repeats 1')).toBe('true');
    expect(button(group).getAttribute('aria-expanded')).toBe('true');
    const life = button(/Pull 1, death 2/);
    expect(rows()).toHaveLength(3);
    expect(scrolled()).toBe(life);
    // The sticky header offsets are measured even though no group was clicked.
    const list = container.querySelector<HTMLElement>('.deaths-list')!;
    expect(list.style.getPropertyValue('--deaths-head-h')).toMatch(/px$/);
    expect(life.parentElement!.style.getPropertyValue('--repeat-head-h')).toMatch(/px$/);
    expect(document.activeElement).not.toBe(life);

    // Closing the history-reopened drawer left focus on the body.
    rerender(<DeathsView {...props} memory={memory} selectedDeathKey={null} />);
    expect(document.activeElement).toBe(life);
  });

  it('starts fresh for another player filter', () => {
    const memory = memoryRef();
    openRepeat(memory);
    render(<DeathsView {...props} memory={memory} playerFilter={67} selectedDeathKey={second.key} />);
    expect(pressed('All')).toBe('true');
    expect(pressed('Deaths 3')).toBe('true');
    expect(rows()).toHaveLength(3);
  });

  it('waits for a reloading list and follows live data, dropping a group that no longer repeats', () => {
    const memory = memoryRef();
    openRepeat(memory);
    const { rerender, unmount } = render(<DeathsView {...props} deaths={null} memory={memory} selectedDeathKey={second.key} />);
    expect(screen.getByText('Loading deaths…')).toBeTruthy();
    const live = death('31:67:90210', 27, { ...lance, amount: 150000, overkill: 50000 });
    rerender(<DeathsView {...props} deaths={[live, ...props.deaths]} memory={memory} selectedDeathKey={second.key} />);
    expect(button(/^Player 67, Heaven's Lance, 3 pulls overall/).getAttribute('aria-expanded')).toBe('true');
    expect(rows()).toHaveLength(4);
    expect(scrolled()).toBe(button(/Pull 1, death 2/));
    unmount();

    render(<DeathsView {...props} deaths={[first, third]} memory={memory} />);
    expect(pressed('Hide no-fault')).toBe('true');
    expect(pressed('Repeats 0')).toBe('true');
    expect(screen.getByText('No repeated killing blows.')).toBeTruthy();
  });

  it('moves to the page that now holds the reopened death, and clamps a page the rows no longer reach', () => {
    const memory = memoryRef();
    const oldest = altar.find((d) => d.key === '37:1:186934')!;
    const view = render(<DeathsView {...props} deaths={altar} memory={memory} />);
    click('Next page');
    expect(button(/Pull 1, death 20/)).toBeTruthy();
    view.unmount();

    const fresh = Array.from({ length: 50 }, (_, i) => death(`41:${200 + i}:${1000 + i}`, 5));
    const remount = render(
      <StrictMode><DeathsView {...props} deaths={[...fresh, ...altar]} memory={memory} selectedDeathKey={oldest.key} /></StrictMode>,
    );
    expect(screen.getByText('3 / 3')).toBeTruthy();
    expect(scrolled()).toBe(button(/Pull 1, death 20/));
    remount.unmount();

    render(<DeathsView {...props} deaths={altar.slice(0, 10)} memory={memory} />);
    expect(rows()).toHaveLength(10);
    expect(screen.queryByRole('navigation', { name: 'Death pages' })).toBeNull();
  });

  it('keeps the open group through a live refresh but closes it when a filter changes', () => {
    const { rerender } = render(<DeathsView {...props} />);
    click('Repeats 1');
    click(group);
    const live = death('31:67:90210', 27, { ...lance, amount: 150000, overkill: 50000 });
    rerender(<DeathsView {...props} deaths={[live, ...props.deaths]} />);
    expect(button(/^Player 67, Heaven's Lance, 3 pulls overall/).getAttribute('aria-expanded')).toBe('true');
    expect(rows()).toHaveLength(4);
    click('Increase cutoff');
    expect(button(group).getAttribute('aria-expanded')).toBe('false');
  });

  it('leaves focus where a drawer or sheet put it on close', () => {
    const memory = memoryRef();
    openRepeat(memory);
    const { rerender } = render(<DeathsView {...props} memory={memory} selectedDeathKey={second.key} />);
    const sheet = document.body.appendChild(document.createElement('button'));
    sheet.focus();
    rerender(<DeathsView {...props} memory={memory} selectedDeathKey={null} />);
    expect(document.activeElement).toBe(sheet);
    sheet.remove();
  });
});
