import { act, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { PlayerTalents, TalentNodeView } from '@raid/core';
import { SpellCard, useSpellTooltip } from '../src/components/SpellTooltip.js';
import { TalentTrees } from '../src/components/TalentTrees.js';
import { handleWowheadTaps, itemLink, spellLink } from '../src/wowhead.js';

const pointer = vi.hoisted(() => ({ kind: 'fine' }));
vi.mock('../src/responsive.js', async (importOriginal) => ({
  ...await importOriginal<typeof import('../src/responsive.js')>(),
  usePointerKind: () => pointer.kind,
}));

/** The hovers Wowhead's script would have seen, as `over spell=1` / `out spell=1`. */
let hovers: string[];
const record = (e: MouseEvent) => {
  const link = (e.target as Element).closest('.wowhead-edge');
  if (link) hovers.push(`${e.type.slice(5)} ${link.getAttribute('data-wowhead')}`);
};

beforeEach(() => {
  vi.useFakeTimers();
  hovers = [];
  document.addEventListener('mouseover', record);
  document.addEventListener('mouseout', record);
});
afterEach(() => {
  document.removeEventListener('mouseover', record);
  document.removeEventListener('mouseout', record);
  vi.useRealTimers();
  pointer.kind = 'fine';
  vi.restoreAllMocks();
});

const wait = (ms: number) => act(() => vi.advanceTimersByTime(ms));
const asPhone = () => {
  vi.spyOn(navigator, 'userAgent', 'get').mockReturnValue('Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X)');
  pointer.kind = 'coarse';
};

function Spell({ id, stats }: { id: number; stats?: string }) {
  const { anchorProps, pin, tooltip } = useSpellTooltip();
  return (
    <>
      <button {...anchorProps(id, stats)} onDoubleClick={(e) => pin(id, e.currentTarget, stats)}>{`Spell ${id}`}</button>
      {tooltip}
    </>
  );
}

describe('links', () => {
  it('describes a spell', () => {
    expect(spellLink(42)).toEqual({ href: 'https://www.wowhead.com/spell=42', 'data-wowhead': 'spell=42' });
  });

  it('describes an item as worn', () => {
    expect(itemLink(7, { bonus: [1, 2], ilvl: 289, gems: [3, 4], ench: 5 })).toEqual({
      href: 'https://www.wowhead.com/item=7?bonus=1:2',
      'data-wowhead': 'item=7&bonus=1:2&ilvl=289&gems=3:4&ench=5',
    });
    expect(itemLink(7)).toEqual({ href: 'https://www.wowhead.com/item=7', 'data-wowhead': 'item=7' });
  });
});

describe('hover tooltip', () => {
  it('opens and closes the Wowhead tooltip with our box', () => {
    render(<Spell id={42} stats="1,000 taken" />);
    fireEvent.mouseEnter(screen.getByText('Spell 42'));
    expect(hovers).toEqual([]);
    wait(200);
    expect(screen.getByText('1,000 taken')).toBeTruthy();
    expect(hovers).toEqual(['over spell=42']);
    fireEvent.mouseLeave(screen.getByText('Spell 42'));
    wait(260);
    expect(screen.queryByText('1,000 taken')).toBeNull();
    expect(hovers).toEqual(['over spell=42', 'out spell=42']);
    expect(document.querySelector('.wowhead-edge')).toBeNull();
  });

  it.each(['click', 'contextMenu'] as const)('closes on a %s, before a sheet or menu opens under it', (event) => {
    render(<Spell id={42} />);
    fireEvent.mouseEnter(screen.getByText('Spell 42'));
    wait(200);
    fireEvent[event](screen.getByText('Spell 42'));
    expect(document.querySelector('.spell-tip')).toBeNull();
    expect(hovers.at(-1)).toBe('out spell=42');
  });

  it('stays open for a click on its stats', () => {
    render(<Spell id={42} stats="1,000 taken" />);
    fireEvent.mouseEnter(screen.getByText('Spell 42'));
    wait(200);
    fireEvent.click(screen.getByText('1,000 taken'));
    expect(screen.getByText('1,000 taken')).toBeTruthy();
  });

  it('keeps a pinned spell when another view is hovered', () => {
    render(<><Spell id={1} /><Spell id={2} /></>);
    fireEvent.doubleClick(screen.getByText('Spell 1'));
    fireEvent.mouseEnter(screen.getByText('Spell 2'));
    wait(200);
    expect(document.querySelectorAll('.spell-tip')).toHaveLength(1);
    expect(hovers).toEqual(['over spell=1']);
  });

  it('closes the Wowhead tooltip when its view goes away', () => {
    const { unmount } = render(<Spell id={42} />);
    fireEvent.mouseEnter(screen.getByText('Spell 42'));
    wait(200);
    unmount();
    expect(hovers).toEqual(['over spell=42', 'out spell=42']);
  });
});

describe('phones', () => {
  const single: TalentNodeView = {
    nodeId: 1, name: 'Bone Shield', spellId: 10, type: 'single', x: 0, y: 0, rank: 1, maxRanks: 1, next: [],
  };
  const choice: TalentNodeView = {
    ...single, nodeId: 2, name: 'Wraith Walk', spellId: 20, type: 'choice',
    choices: [{ name: 'March of Darkness', spellId: 21 }, { name: 'Wraith Walk', spellId: 20 }],
  };
  const talents: PlayerTalents = {
    classTree: { nodes: [single, choice], maxX: 1, maxY: 1 },
    specTree: { nodes: [], maxX: 0, maxY: 0 },
  };

  it('links the spell card to the full-screen tooltip', () => {
    asPhone();
    render(<SpellCard id={42} />);
    const link = screen.getByRole('link', { name: 'Wowhead tooltip' });
    expect(link.getAttribute('data-wowhead')).toBe('spell=42');
    expect(link.hasAttribute('data-disable-wowhead-tooltip')).toBe(false);
  });

  it('has the script scan a link before its own click, and only for its links', () => {
    asPhone();
    const order: string[] = [];
    window.$WowheadPower = { refreshLinks: (hard) => order.push(`scan ${hard}`) };
    handleWowheadTaps();
    render(<><a {...spellLink(42)} onClick={(e) => { e.preventDefault(); order.push('click'); }}>Spell</a><button>Other</button></>);
    fireEvent.click(screen.getByText('Other'));
    expect(order).toEqual([]);
    fireEvent.click(screen.getByText('Spell'));
    expect(order).toEqual(['scan true', 'click']);
    delete window.$WowheadPower;
  });

  it('links a lone talent, and lists both sides of a choice', () => {
    asPhone();
    const { container } = render(<TalentTrees talents={talents} anchorProps={() => ({})} />);
    expect(screen.getByRole('link', { name: 'Bone Shield' }).getAttribute('data-wowhead')).toBe('spell=10');
    fireEvent.click(container.querySelector('.tt-node--octagon')!);
    const options = [...screen.getByRole('dialog').querySelectorAll('a')];
    expect(options.map((a) => a.getAttribute('data-wowhead'))).toEqual(['spell=21', 'spell=20']);
  });
});
