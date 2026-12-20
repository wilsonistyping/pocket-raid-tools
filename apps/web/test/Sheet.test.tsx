import { fireEvent, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { Sheet } from '../src/components/Sheet.js';
import { SpellCard, useSpellTooltip } from '../src/components/SpellTooltip.js';
import { AbilitySelect } from '../src/components/AbilitySelect.js';
import { DeathDrawer } from '../src/components/DeathDrawer.js';

vi.mock('../src/api.js', () => ({
  api: {
    spellTooltip: async () => ({ tooltip: '<a href="/related">Related</a>' }),
    itemTooltip: async () => null,
  },
}));

afterEach(() => vi.restoreAllMocks());

function tab(shiftKey = false) {
  expect(fireEvent.keyDown(document.activeElement!, { key: 'Tab', shiftKey })).toBe(false);
}

function SpellButton() {
  const { pin, anchorProps, tooltip } = useSpellTooltip();
  return (
    <>
      <button {...anchorProps(42)} onClick={(e) => pin(42, e.currentTarget)}>Spell</button>
      {tooltip}
    </>
  );
}

describe.each(['sheet', 'desktop drawer'])('Escape with a %s', (parent) => {
  function renderParent() {
    const close = vi.fn();
    const controls = (
      <>
        <AbilitySelect value={new Set()} sources={[]} onChange={vi.fn()} />
        <SpellButton />
      </>
    );
    const view = () => parent === 'sheet'
      ? <Sheet label="Filters" onClose={() => close()}>{controls}</Sheet>
      : <>
          {controls}
          <DeathDrawer death={null} loading error={null} onClose={() => close()} />
        </>;
    const { rerender } = render(view());
    return { close, refresh: () => rerender(view()) };
  }

  it('closes the picker first and returns focus to its trigger after a parent update', () => {
    const { close, refresh } = renderParent();
    const trigger = screen.getByRole('button', { name: /Any ability/ });
    fireEvent.click(trigger);
    const option = screen.getByRole('listbox').querySelector('button')!;
    option.focus();
    refresh();
    fireEvent.keyDown(option, { key: 'Escape' });
    expect(screen.queryByRole('listbox')).toBeNull();
    expect(close).not.toHaveBeenCalled();
    expect(document.activeElement).toBe(trigger);
    fireEvent.keyDown(trigger, { key: 'Escape' });
    expect(close).toHaveBeenCalledOnce();
  });

  it.each(['click', 'hover'])('dismisses a tooltip opened by %s before its parent', async (action) => {
    const { close } = renderParent();
    const spell = screen.getByText('Spell');
    spell.focus();
    if (action === 'click') fireEvent.click(spell);
    else fireEvent.mouseEnter(spell);
    const link = await screen.findByRole('link', { name: 'Open on Wowhead' });
    if (action === 'click') link.focus();
    fireEvent.keyDown(document.activeElement!, { key: 'Escape' });
    expect(screen.queryByRole('link')).toBeNull();
    expect(close).not.toHaveBeenCalled();
    expect(document.activeElement).toBe(spell);
    fireEvent.keyDown(spell, { key: 'Escape' });
    expect(close).toHaveBeenCalledOnce();
  });
});

it('cycles through the damage controls and one canonical link after tooltip HTML arrives', async () => {
  const open = vi.spyOn(window, 'open').mockReturnValue(null);
  render(
    <Sheet label="Damage taken" onClose={vi.fn()}>
      <button>Close</button>
      <SpellCard id={42} />
    </Sheet>,
  );
  const related = await screen.findByText('Related');
  const link = screen.getByRole('link');
  expect(link.getAttribute('href')).toBe('https://www.wowhead.com/spell=42');
  expect(link.getAttribute('target')).toBe('_blank');
  expect(link.getAttribute('data-disable-wowhead-tooltip')).toBe('true');
  expect(link.getAttribute('rel')).toBe('noopener noreferrer');
  expect(screen.getByRole('dialog').getAttribute('aria-modal')).toBe('true');
  tab();
  expect(document.activeElement).toBe(screen.getByRole('button'));
  tab();
  expect(document.activeElement).toBe(link);
  tab();
  expect(document.activeElement).toBe(screen.getByRole('button'));
  tab(true);
  expect(document.activeElement).toBe(link);
  fireEvent.click(related);
  expect(open).toHaveBeenCalledWith(link.getAttribute('href'), '_blank', 'noopener,noreferrer');
  fireEvent.click(link);
  expect(open).toHaveBeenCalledTimes(1);
});

it('keeps item variants on the footer and card tap target', async () => {
  const open = vi.spyOn(window, 'open').mockReturnValue(null);
  render(<SpellCard id={12} subject={{ kind: 'item', bonus: [3, 4] }} />);
  fireEvent.click(await screen.findByText('No Wowhead tooltip.'));
  const href = 'https://www.wowhead.com/item=12?bonus=3:4';
  expect(screen.getByRole('link').getAttribute('href')).toBe(href);
  expect(open).toHaveBeenCalledWith(href, '_blank', 'noopener,noreferrer');
});

it('uses the current controls and returns focus through nested sheets', () => {
  const outerClose = vi.fn();
  const innerClose = vi.fn();
  function view(outer: boolean, inner: boolean, enabled = false) {
    return (
      <>
        <button>Inspect</button>
        {outer && (
          <Sheet label="Inspector" onClose={outerClose}>
            <button>Details</button>
            {inner && (
              <Sheet label="Details" onClose={innerClose}>
                <button hidden>Hidden</button>
                <button disabled={!enabled}>Next</button>
              </Sheet>
            )}
          </Sheet>
        )}
      </>
    );
  }
  const { rerender } = render(view(false, false));
  const opener = screen.getByText('Inspect');
  opener.focus();
  rerender(view(true, false));
  tab();
  const details = screen.getByText('Details');
  expect(document.activeElement).toBe(details);
  rerender(view(true, true));
  tab();
  expect(document.activeElement).toBe(screen.getByRole('dialog', { name: 'Details' }));
  rerender(view(true, true, true));
  tab(true);
  expect(document.activeElement).toBe(screen.getByText('Next'));
  fireEvent.keyDown(document.activeElement!, { key: 'Escape' });
  expect(innerClose).toHaveBeenCalledOnce();
  expect(outerClose).not.toHaveBeenCalled();
  rerender(view(true, false));
  expect(document.activeElement).toBe(details);
  rerender(view(false, false));
  expect(document.activeElement).toBe(opener);
});
