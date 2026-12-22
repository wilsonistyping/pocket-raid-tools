import { useCallback, useEffect, useLayoutEffect, useRef, useState, type ReactNode } from 'react';
import { createPortal } from 'react-dom';
import { usePointerKind } from '../responsive.js';
import { openWowheadTooltip, spellLink, tapOpensTooltip, type TooltipEdge } from '../wowhead.js';
import { onEscape } from './escape.js';

/**
 * Interactive spell tooltip (comments.md #14): hovering a spell icon opens our own box (stats, if
 * the caller has any, and the link to the spell's Wowhead page) with Wowhead's tooltip against it.
 * The box is ours so the cursor can move into it and click through; Wowhead's own tooltip closes
 * the moment you reach for it.
 *
 * Hover is a fine-pointer affordance (RESPONSIVE.md #6): on coarse pointers the hook is inert
 * (mobile browsers synthesize mouseenter on tap, which used to pop a tooltip that only closed on
 * scroll) and callers surface the same `SpellCard` via tap-to-inspect in a Sheet instead. On phones
 * its link opens Wowhead's full-screen tooltip, the only kind the script draws there.
 */

const SHOW_DELAY = 200; // debounce the first show so a quick pass over icons doesn't flash
const HIDE_DELAY = 260; // grace period to bridge the gap from icon → tooltip without closing
const GAP = 8; // px between the icon and the tooltip (keep `.spell-tip::before` bridge in sync)
const MARGIN = 10; // min px kept from the viewport edge
const ROOM = 400; // px that fit our box and nearly every Wowhead tooltip; less, and the larger side wins

/** Wowhead's tooltip for `id`, open against `edge` while the caller is mounted. */
function useWowheadTooltip(id: number, edge: TooltipEdge | null) {
  const { left, top, bottom } = edge ?? {};
  useLayoutEffect(() => {
    if (left == null || top == null || bottom == null) return;
    return openWowheadTooltip(id, { left, top, bottom });
  }, [id, left, top, bottom]);
}

/** Our half of the tooltip: the caller's stats and the click-through. */
function TipContent({ id, header }: { id: number; header?: ReactNode }) {
  const link = { className: 'spell-tip-foot', target: '_blank', rel: 'noopener noreferrer' };
  return (
    <>
      {header && <div className="spell-tip-head">{header}</div>}
      {tapOpensTooltip() ? (
        <a {...link} {...spellLink(id)}>Wowhead tooltip</a>
      ) : (
        <a {...link} href={spellLink(id).href} data-disable-wowhead-tooltip="true" aria-label="Open on Wowhead">
          Open on Wowhead ↗
        </a>
      )}
    </>
  );
}

/** The card inside a `Sheet` (tap-to-inspect). Off phones, Wowhead's tooltip stands on the sheet. */
export function SpellCard({ id, header }: { id: number; header?: ReactNode }) {
  const ref = useRef<HTMLDivElement>(null);
  const [edge, setEdge] = useState<TooltipEdge | null>(null);
  // The sheet grows and shrinks with its content. offsetTop ignores its slide-in transform.
  useLayoutEffect(() => {
    const card = ref.current!;
    const sheet = card.closest<HTMLElement>('.sheet') ?? card;
    const measure = () => setEdge({
      left: card.getBoundingClientRect().left,
      top: sheet.offsetTop,
      bottom: sheet.offsetTop + sheet.offsetHeight,
    });
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(sheet);
    return () => observer.disconnect();
  }, []);
  useWowheadTooltip(id, edge);
  return (
    <div ref={ref}>
      <TipContent id={id} header={header} />
    </div>
  );
}

interface Anchor {
  id: number;
  el: HTMLElement;
  rect: DOMRect;
  /** Optional styled content shown above the Wowhead link (e.g. M3.1 damage stats). */
  header?: ReactNode;
}

export interface SpellTooltipHandle {
  /**
   * Spread onto a hover target to drive the shared tooltip. Pass `header` to prepend custom styled
   * content (the damage stats for a damage mark) above the spell's Wowhead link. Empty on coarse
   * pointers: hover does not exist there (RESPONSIVE.md #6).
   */
  anchorProps: (id: number, header?: ReactNode) => {
    onMouseEnter?: (e: React.MouseEvent) => void;
    onMouseLeave?: () => void;
  };
  /**
   * Pin the tooltip open from a click (fine pointers; no-op on coarse — callers use the inspect
   * Sheet there). A pinned tooltip ignores mouseleave and closes on outside click / Escape /
   * scroll, or on clicking the same anchor again (toggle). Clicking another anchor re-pins.
   */
  pin: (id: number, el: HTMLElement, header?: ReactNode) => void;
  /** Render once per consumer; the floating box itself (portaled to <body>). */
  tooltip: React.ReactNode;
}

/** One shared tooltip per consumer, driven by whichever icon is currently hovered. */
export function useSpellTooltip(): SpellTooltipHandle {
  const pointerKind = usePointerKind();
  const [anchor, setAnchor] = useState<Anchor | null>(null);
  const anchorRef = useRef<Anchor | null>(null);
  const showTimer = useRef<number | undefined>(undefined);
  const hideTimer = useRef<number | undefined>(undefined);
  // Click-pinned state: the element that pinned (drives the outside-click closer + re-click
  // toggle). While pinned, hover show/hide is suspended so the box holds still for reading.
  const [pinnedEl, setPinnedEl] = useState<HTMLElement | null>(null);
  const pinnedElRef = useRef<HTMLElement | null>(null);

  const apply = useCallback((next: Anchor | null) => {
    anchorRef.current = next;
    setAnchor(next);
    if (!next) {
      pinnedElRef.current = null;
      setPinnedEl(null);
    }
  }, []);

  const cancelHide = useCallback(() => {
    if (hideTimer.current) {
      clearTimeout(hideTimer.current);
      hideTimer.current = undefined;
    }
  }, []);

  const scheduleHide = useCallback(() => {
    if (pinnedElRef.current) return; // pinned: only outside click / Escape / scroll closes
    if (showTimer.current) {
      clearTimeout(showTimer.current);
      showTimer.current = undefined;
    }
    cancelHide();
    hideTimer.current = window.setTimeout(() => apply(null), HIDE_DELAY);
  }, [apply, cancelHide]);

  const show = useCallback(
    (id: number, el: HTMLElement, header?: ReactNode) => {
      // A pin holds in any consumer: Wowhead draws one tooltip at a time, so this would take it.
      if (document.querySelector('.spell-tip.is-pinned')) return;
      cancelHide();
      const rect = el.getBoundingClientRect();
      if (showTimer.current) {
        clearTimeout(showTimer.current);
        showTimer.current = undefined;
      }
      // Switch instantly while a tooltip is already open; otherwise debounce the first show.
      if (anchorRef.current) apply({ id, el, rect, header });
      else showTimer.current = window.setTimeout(() => apply({ id, el, rect, header }), SHOW_DELAY);
    },
    [apply, cancelHide],
  );

  const pin = useCallback(
    (id: number, el: HTMLElement, header?: ReactNode) => {
      if (pointerKind === 'coarse') return;
      if (pinnedElRef.current === el && anchorRef.current?.id === id) {
        apply(null); // re-click the pinned anchor on the same spell: toggle closed
        return;
      }
      // Same anchor, different spell (a choice-option swap from the header): fall through and
      // re-pin in place with the new content.
      cancelHide();
      if (showTimer.current) {
        clearTimeout(showTimer.current);
        showTimer.current = undefined;
      }
      pinnedElRef.current = el;
      setPinnedEl(el);
      apply({ id, el, rect: el.getBoundingClientRect(), header });
    },
    [apply, cancelHide, pointerKind],
  );

  // Wowhead draws its tooltip over everything, so close it before a click opens a sheet or a
  // right-click opens the menu. The icon's own click handler runs first and may pin.
  useEffect(() => {
    const close = () => {
      clearTimeout(showTimer.current);
      apply(null);
    };
    const closeUnpinned = (e: MouseEvent) => {
      if (!pinnedElRef.current && !(e.target as Element).closest?.('.spell-tip')) close();
    };
    window.addEventListener('click', closeUnpinned);
    window.addEventListener('contextmenu', close);
    return () => {
      window.removeEventListener('click', closeUnpinned);
      window.removeEventListener('contextmenu', close);
    };
  }, [apply]);

  // Pinned: close on a click outside both the tooltip and the anchor. mousedown
  // (not click) so the box is gone before a drag-select; clicks INSIDE the tooltip must survive
  // to reach the Wowhead click-through.
  useEffect(() => {
    if (!pinnedEl) return;
    const onDown = (e: MouseEvent) => {
      const t = e.target as Element | null;
      if (t && (pinnedEl.contains(t) || t.closest('.spell-tip'))) return;
      apply(null);
    };
    document.addEventListener('mousedown', onDown);
    return () => document.removeEventListener('mousedown', onDown);
  }, [pinnedEl, apply]);

  useEffect(() => {
    if (!anchor || pointerKind !== 'fine') return;
    return onEscape(() => {
      if (document.activeElement?.closest('.spell-tip')) anchor.el.focus({ preventScroll: true });
      apply(null);
    });
  }, [anchor, apply, pointerKind]);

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
    (id: number, header?: ReactNode) =>
      pointerKind === 'coarse'
        ? {}
        : {
            onMouseEnter: (e: React.MouseEvent) =>
              show(id, e.currentTarget as HTMLElement, header),
            onMouseLeave: scheduleHide,
          },
    [show, scheduleHide, pointerKind],
  );

  const tooltip =
    anchor && pointerKind === 'fine' ? (
      <TooltipLayer
        key={anchor.id}
        anchor={anchor}
        pinned={pinnedEl != null}
        onEnter={cancelHide}
        onLeave={scheduleHide}
      />
    ) : null;

  return { anchorProps, pin, tooltip };
}

function TooltipLayer({
  anchor,
  pinned,
  onEnter,
  onLeave,
}: {
  anchor: Anchor;
  pinned: boolean;
  onEnter: () => void;
  onLeave: () => void;
}) {
  const ref = useRef<HTMLDivElement>(null);
  const [pos, setPos] = useState<{
    left: number;
    top: number;
    placement: 'below' | 'above';
    edge: TooltipEdge;
  } | null>(null);

  // Place the box BELOW the icon, flipping above / clamping to stay within the viewport. Below
  // (not beside) matters: the icons sit in a horizontal row, so opening to the side would force
  // the cursor across sibling icons to reach the tooltip — making it "run away" (comments.md #14).
  useLayoutEffect(() => {
    const tip = ref.current!.getBoundingClientRect();
    const { rect } = anchor;
    const viewport = window.innerHeight;
    const placement = viewport - rect.bottom >= Math.min(rect.top, ROOM) ? 'below' : 'above';
    const top = placement === 'below' ? rect.bottom + GAP : rect.top - GAP - tip.height;
    // Left-align with the icon so a straight-down move lands inside; clamp to the viewport.
    const left = Math.max(MARGIN, Math.min(rect.left, window.innerWidth - tip.width - MARGIN));
    // Run the edge to the viewport's far side, so Wowhead's half can only open past the box.
    const edge = placement === 'below'
      ? { left, top: 0, bottom: top + tip.height }
      : { left, top, bottom: viewport };
    setPos({ left, top, placement, edge });
  }, [anchor]);
  useWowheadTooltip(anchor.id, pos && pos.edge);

  return createPortal(
    <div
      ref={ref}
      className={`spell-tip spell-tip--${pos?.placement ?? 'below'}${pinned ? ' is-pinned' : ''}`}
      style={{ left: pos?.left ?? 0, top: pos?.top ?? 0, visibility: pos ? 'visible' : 'hidden' }}
      onMouseEnter={onEnter}
      onMouseLeave={onLeave}
    >
      <TipContent id={anchor.id} header={anchor.header} />
    </div>,
    document.body,
  );
}
