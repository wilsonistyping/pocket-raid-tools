/**
 * Wowhead's tooltips, through the script they offer other sites (loaded in index.html, documented
 * at www.wowhead.com/tooltips). Their terms bar fetching or storing the content any other way, so
 * this file only writes links; the script fetches and draws in the visitor's browser.
 */
declare global {
  interface Window {
    /** Set by the script. `true` also renames links and adds icons. */
    $WowheadPower?: { refreshLinks?: (hard?: boolean) => void };
  }
}

export interface WowheadItem {
  bonus?: number[];
  ilvl?: number;
  gems?: number[];
  ench?: number;
}

export interface WowheadLink {
  href: string;
  'data-wowhead': string;
}

export function spellLink(id: number): WowheadLink {
  return { href: `https://www.wowhead.com/spell=${id}`, 'data-wowhead': `spell=${id}` };
}

/** An item as worn: the script draws the exact variant, with its gems and enchant. */
export function itemLink(id: number, { bonus, ilvl, gems, ench }: WowheadItem = {}): WowheadLink {
  const variant = bonus?.length ? `bonus=${bonus.join(':')}` : '';
  const worn = [
    `item=${id}`,
    variant,
    ilvl ? `ilvl=${ilvl}` : '',
    gems?.length ? `gems=${gems.join(':')}` : '',
    ench ? `ench=${ench}` : '',
  ];
  return {
    href: `https://www.wowhead.com/item=${id}${variant && `?${variant}`}`,
    'data-wowhead': worn.filter(Boolean).join('&'),
  };
}

/**
 * On a phone or Android tablet the script ignores hover: tapping a link opens a full-screen
 * tooltip. It decides by user agent, so an iPad that reports itself as a Mac still hovers.
 */
export function tapOpensTooltip(): boolean {
  return /Android|iPhone|iPad|iPod|Mobile/i.test(navigator.userAgent);
}

/** Has the script name and draw links added after it loaded (`data-wh-rename-link`, `-icon-size`). */
export function refreshWowheadLinks(): void {
  window.$WowheadPower?.refreshLinks?.(true);
}

function refreshMountedLinks(): void {
  if (!window.$WowheadPower?.refreshLinks || !document.querySelector('a[data-wowhead]')) return;
  refreshWowheadLinks();
  if (tapOpensTooltip()) return;

  // Touch can leave :hover set after a tap. A pinned spell also keeps its tooltip.
  const canHover = window.matchMedia('(hover: hover) and (pointer: fine)').matches;
  const hovered = canHover && !document.querySelector('.spell-tip.is-pinned')
    ? document.querySelector('a[data-wowhead]:hover')
    : null;
  // Dismissal removes the edge. Two can briefly overlap during the previous spell's hide delay.
  const target = hovered ?? [...document.querySelectorAll('.wowhead-edge')].at(-1);
  target?.dispatchEvent(new MouseEvent('mouseover', { bubbles: true }));
}

export function initWowhead(): void {
  // The app runs first. Register after the deferred script has installed its own
  // DOMContentLoaded handlers, so the scan also works if it initializes there.
  document.getElementById('wowhead-tooltips')?.addEventListener('load', () => {
    window.addEventListener('DOMContentLoaded', refreshMountedLinks, { once: true });
  }, { once: true });

  // On phones the script only answers links it has scanned, so scan before the link's own click.
  if (!tapOpensTooltip()) return;
  window.addEventListener('click', (e) => {
    if (e.target instanceof Element && e.target.closest('a[data-wowhead]')) refreshWowheadLinks();
  }, true);
}

/** Viewport px: the tooltip opens over `top`, or under `bottom` where there is no room above. */
export interface TooltipEdge {
  left: number;
  top: number;
  bottom: number;
}

/**
 * Opens a spell's Wowhead tooltip against a box of ours, and returns the function that closes it.
 * The script opens a tooltip at the corner of the link under the pointer. An invisible link along
 * the box's left edge puts it where we want it, and one link serves thousands of timeline markers.
 */
export function openWowheadTooltip(spellId: number, { left, top, bottom }: TooltipEdge): () => void {
  const link = document.createElement('a');
  const attrs = { ...spellLink(spellId), class: 'wowhead-edge', tabindex: '-1', 'aria-hidden': 'true' };
  for (const [name, value] of Object.entries(attrs)) link.setAttribute(name, value);
  Object.assign(link.style, { left: `${left - 1}px`, top: `${top}px`, height: `${bottom - top}px` });
  document.body.append(link);
  link.dispatchEvent(new MouseEvent('mouseover', { bubbles: true }));
  return () => {
    link.dispatchEvent(new MouseEvent('mouseout', { bubbles: true }));
    link.remove();
  };
}
