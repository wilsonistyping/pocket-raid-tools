import { useCallback, useEffect, useLayoutEffect, useRef, useState, type ReactNode } from 'react';
import { createPortal } from 'react-dom';
import type { SpellTooltip as SpellTooltipData } from '@raid/core';
import { api } from '../api.js';

/**
 * Dual-layer interactive Wowhead tooltip for the filter lanes (comments.md #14):
 *  - hovering a spell icon shows its live Wowhead tooltip, and
 *  - moving the cursor into the tooltip keeps it open and lets you click through to the
 *    spell's Wowhead page.
 *
 * This replaces Wowhead's passive `power.js` tooltip on these icons (it vanishes the moment
 * you reach for it). We fetch the same tooltip HTML via our server and render our own box so
 * the "move-into-and-click" gesture works and so positioning obeys the viewport.
 */

const SHOW_DELAY = 200; // debounce the first show so a quick pass over icons doesn't flash
const HIDE_DELAY = 260; // grace period to bridge the gap from icon → tooltip without closing
const GAP = 8; // px between the icon and the tooltip (keep `.spell-tip::before` bridge in sync)
const MARGIN = 10; // min px kept from the viewport edge

/** id → fetched tooltip (or null when Wowhead has none). Spell identity is immutable per patch. */
const cache = new Map<number, SpellTooltipData | null>();

interface Anchor {
  id: number;
  rect: DOMRect;
  /** Optional styled content shown above the Wowhead body (e.g. M3.1 damage stats). */
  header?: ReactNode;
}

export interface SpellTooltipHandle {
  /**
   * Spread onto a hover target to drive the shared tooltip. Pass `header` to prepend custom styled
   * content (the damage stats for a damage mark) above the spell's Wowhead card.
   */
  anchorProps: (id: number, header?: ReactNode) => {
    onMouseEnter: (e: React.MouseEvent) => void;
    onMouseLeave: () => void;
  };
  /** Render once per consumer; the floating box itself (portaled to <body>). */
  tooltip: React.ReactNode;
}

/** One shared tooltip per consumer, driven by whichever icon is currently hovered. */
export function useSpellTooltip(): SpellTooltipHandle {
  const [anchor, setAnchor] = useState<Anchor | null>(null);
  const anchorRef = useRef<Anchor | null>(null);
  const showTimer = useRef<number | undefined>(undefined);
  const hideTimer = useRef<number | undefined>(undefined);

  const apply = useCallback((next: Anchor | null) => {
    anchorRef.current = next;
    setAnchor(next);
  }, []);

  const cancelHide = useCallback(() => {
    if (hideTimer.current) {
      clearTimeout(hideTimer.current);
      hideTimer.current = undefined;
    }
  }, []);

  const scheduleHide = useCallback(() => {
    if (showTimer.current) {
      clearTimeout(showTimer.current);
      showTimer.current = undefined;
    }
    cancelHide();
    hideTimer.current = window.setTimeout(() => apply(null), HIDE_DELAY);
  }, [apply, cancelHide]);

  const show = useCallback(
    (id: number, el: HTMLElement, header?: ReactNode) => {
      cancelHide();
      const rect = el.getBoundingClientRect();
      if (showTimer.current) {
        clearTimeout(showTimer.current);
        showTimer.current = undefined;
      }
      // Switch instantly while a tooltip is already open; otherwise debounce the first show.
      if (anchorRef.current) apply({ id, rect, header });
      else showTimer.current = window.setTimeout(() => apply({ id, rect, header }), SHOW_DELAY);
    },
    [apply, cancelHide],
  );

  // Clean up timers on unmount.
  useEffect(
    () => () => {
      if (showTimer.current) clearTimeout(showTimer.current);
      if (hideTimer.current) clearTimeout(hideTimer.current);
    },
    [],
  );

  // The anchor rect is captured at hover time, so scroll/resize would leave the box stranded.
  useEffect(() => {
    if (!anchor) return;
    const close = () => apply(null);
    window.addEventListener('scroll', close, true);
    window.addEventListener('resize', close);
    return () => {
      window.removeEventListener('scroll', close, true);
      window.removeEventListener('resize', close);
    };
  }, [anchor, apply]);

  const anchorProps = useCallback(
    (id: number, header?: ReactNode) => ({
      onMouseEnter: (e: React.MouseEvent) => show(id, e.currentTarget as HTMLElement, header),
      onMouseLeave: scheduleHide,
    }),
    [show, scheduleHide],
  );

  const tooltip = anchor ? (
    <TooltipLayer
      key={anchor.id}
      anchor={anchor}
      onEnter={cancelHide}
      onLeave={scheduleHide}
    />
  ) : null;

  return { anchorProps, tooltip };
}

function TooltipLayer({
  anchor,
  onEnter,
  onLeave,
}: {
  anchor: Anchor;
  onEnter: () => void;
  onLeave: () => void;
}) {
  const ref = useRef<HTMLDivElement>(null);
  const [data, setData] = useState<SpellTooltipData | null | undefined>(() =>
    cache.has(anchor.id) ? cache.get(anchor.id) : undefined,
  );
  const [pos, setPos] = useState<{ left: number; top: number; placement: 'below' | 'above' } | null>(
    null,
  );

  // Fetch (and cache) the tooltip HTML for this spell.
  useEffect(() => {
    if (cache.has(anchor.id)) {
      setData(cache.get(anchor.id));
      return;
    }
    let alive = true;
    api
      .spellTooltip(anchor.id)
      .then((d) => {
        cache.set(anchor.id, d);
        if (alive) setData(d);
      })
      .catch(() => {
        cache.set(anchor.id, null);
        if (alive) setData(null);
      });
    return () => {
      alive = false;
    };
  }, [anchor.id]);

  // Place the box BELOW the icon, flipping above / clamping to stay within the viewport. Below
  // (not beside) matters: the icons sit in a horizontal row, so opening to the side would force
  // the cursor across sibling icons to reach the tooltip — making it "run away" (comments.md #14).
  useLayoutEffect(() => {
    const el = ref.current;
    if (!el) return;
    const tip = el.getBoundingClientRect();
    const { rect } = anchor;
    const vw = window.innerWidth;
    const vh = window.innerHeight;
    // Below by default; flip above only if it overflows the bottom and there's room above.
    let placement: 'below' | 'above' = 'below';
    let top = rect.bottom + GAP;
    if (top + tip.height > vh - MARGIN && rect.top - GAP - tip.height >= MARGIN) {
      placement = 'above';
      top = rect.top - GAP - tip.height;
    }
    top = Math.max(MARGIN, Math.min(top, vh - tip.height - MARGIN));
    // Left-align with the icon so a straight-down move lands inside; clamp to the viewport.
    const left = Math.max(MARGIN, Math.min(rect.left, vw - tip.width - MARGIN));
    setPos({ left, top, placement });
  }, [anchor, data]);

  const open = () =>
    window.open(`https://www.wowhead.com/spell=${anchor.id}`, '_blank', 'noopener,noreferrer');

  return createPortal(
    <div
      ref={ref}
      className={`spell-tip spell-tip--${pos?.placement ?? 'below'}`}
      style={{
        left: pos?.left ?? 0,
        top: pos?.top ?? 0,
        visibility: pos ? 'visible' : 'hidden',
      }}
      onMouseEnter={onEnter}
      onMouseLeave={onLeave}
      onClick={open}
      role="link"
      aria-label="Open on Wowhead"
    >
      {anchor.header && <div className="spell-tip-head">{anchor.header}</div>}
      {data === undefined ? (
        <div className="spell-tip-note">Loading…</div>
      ) : data === null ? (
        // With a header (damage stats), the missing Wowhead body is unremarkable — show nothing
        // rather than a "No Wowhead tooltip" note; the foot link still reaches the spell page.
        anchor.header ? null : <div className="spell-tip-note">No Wowhead tooltip.</div>
      ) : (
        // Trusted source (our server proxies Wowhead, same as power.js already injects).
        <div className="spell-tip-body" dangerouslySetInnerHTML={{ __html: data.tooltip }} />
      )}
      <div className="spell-tip-foot">Open on Wowhead ↗</div>
    </div>,
    document.body,
  );
}
