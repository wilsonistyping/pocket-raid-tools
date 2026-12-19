import { fireEvent, render, screen } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';
import { Sheet } from '../src/components/Sheet.js';
import { SpellCard } from '../src/components/SpellTooltip.js';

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
