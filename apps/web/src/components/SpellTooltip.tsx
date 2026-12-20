import { useCallback, useEffect, useLayoutEffect, useRef, useState, type ReactNode } from 'react';
import { createPortal } from 'react-dom';
import type { SpellTooltip as SpellTooltipData } from '@raid/core';
import { api } from '../api.js';
import { usePointerKind } from '../responsive.js';
import { onEscape } from './escape.js';

/**
 * Dual-layer interactive Wowhead tooltip for the filter lanes (comments.md #14):
 *  - hovering a spell icon shows its live Wowhead tooltip, and
 *  - moving the cursor into the tooltip keeps it open and lets you click through to the
 *    spell's Wowhead page.
 *
 * This replaces Wowhead's passive `power.js` tooltip on these icons (it vanishes the moment
 * you reach for it). We fetch the same tooltip HTML via our server and render our own box so
 * the "move-into-and-click" gesture works and so positioning obeys the viewport.
 *
 * Hover is a fine-pointer affordance (RESPONSIVE.md #6): on coarse pointers the hook is inert
 * (mobile browsers synthesize mouseenter on tap, which used to pop a tooltip that only closed on
 * scroll) and callers surface the same `SpellCard` via tap-to-inspect in a Sheet instead.
 */

const SHOW_DELAY = 200; // debounce the first show so a quick pass over icons doesn't flash
const HIDE_DELAY = 260; // grace period to bridge the gap from icon → tooltip without closing
const GAP = 8; // px between the icon and the tooltip (keep `.spell-tip::before` bridge in sync)
const MARGIN = 10; // min px kept from the viewport edge

/** What a tooltip anchors to: a spell id, or an item id + its variant bonus ids (M4.0 gear). */
export interface TooltipSubject {
  kind?: 'spell' | 'item';
  bonus?: number[];
}

/** key → fetched tooltip (or null when Wowhead has none). Spell/item identity is immutable per patch. */
const cache = new Map<string, SpellTooltipData | null>();
const cacheKey = (id: number, subject?: TooltipSubject) =>
  `${subject?.kind ?? 'spell'}:${id}:${subject?.bonus?.join(':') ?? ''}`;

/**
 * The spell/item card itself: fetch/cache + Wowhead body + the click-through footer, no
 * positioning. Shared by the hover tooltip layer (fine pointers) and the tap-to-inspect sheet
 * (coarse). `onData` fires when the fetched content lands, so a positioned host can re-measure.
 */
export function SpellCard({
  id,
  header,
  subject,
  onData,
}: {
  id: number;
  header?: ReactNode;
  subject?: TooltipSubject;
  onData?: () => void;
}) {
  const key = cacheKey(id, subject);
  const [data, setData] = useState<SpellTooltipData | null | undefined>(() =>
    cache.has(key) ? cache.get(key) : undefined,
  );

  useEffect(() => {
    if (cache.has(key)) {
      setData(cache.get(key));
      return;
    }
    let alive = true;
    (subject?.kind === 'item' ? api.itemTooltip(id, subject.bonus) : api.spellTooltip(id))
      .then((d) => {
        cache.set(key, d);
        if (alive) setData(d);
      })
      .catch(() => {
        cache.set(key, null);
        if (alive) setData(null);
      });
    return () => {
      alive = false;
    };
  }, [id, key, subject]);

  const onDataRef = useRef(onData);
  onDataRef.current = onData;
  useEffect(() => {
    onDataRef.current?.();
  }, [data]);

  const href = subject?.kind === 'item'
    ? `https://www.wowhead.com/item=${id}${subject.bonus?.length ? `?bonus=${subject.bonus.join(':')}` : ''}`
    : `https://www.wowhead.com/spell=${id}`;
  const open = (e: React.MouseEvent) => {
    if (e.target instanceof Element && e.target.closest('a[href]')) return;
    window.open(href, '_blank', 'noopener,noreferrer');
  };

  return (
    <div className="spell-card" onClick={open}>
      {header && <div className="spell-tip-head">{header}</div>}
      {data === undefined ? (
        <div className="spell-tip-note">Loading…</div>
      ) : data === null ? (
        // With a header (damage stats), the missing Wowhead body is unremarkable — show nothing
        // rather than a "No Wowhead tooltip" note; the foot link still reaches the spell page.
        header ? null : <div className="spell-tip-note">No Wowhead tooltip.</div>
      ) : (
        // Trusted source (our server proxies Wowhead, same as power.js already injects).
        <div
          className="spell-tip-body"
          // CSS already ignores embedded links for taps. Keep them out of keyboard navigation too.
          ref={(body) => body?.querySelectorAll('a').forEach((a) => a.removeAttribute('href'))}
          dangerouslySetInnerHTML={{ __html: data.tooltip }}
        />
      )}
      <a
        className="spell-tip-foot"
        href={href}
        target="_blank"
        rel="noopener noreferrer"
        data-disable-wowhead-tooltip="true"
        aria-label="Open on Wowhead"
        style={{ display: 'block', textDecoration: 'none' }}
      >
        Open on Wowhead ↗
      </a>
    </div>
  );
}

interface Anchor {
  id: number;
  el: HTMLElement;
  rect: DOMRect;
  /** Optional styled content shown above the Wowhead body (e.g. M3.1 damage stats). */
  header?: ReactNode;
  /** Spell (default) or item + variant bonus ids (M4.0 gear). */
  subject?: TooltipSubject;
}

export interface SpellTooltipHandle {
  /**
   * Spread onto a hover target to drive the shared tooltip. Pass `header` to prepend custom styled
   * content (the damage stats for a damage mark) above the spell's Wowhead card; pass `subject`
   * to anchor an item instead of a spell. Empty on coarse pointers: hover does not exist there
   * (RESPONSIVE.md #6).
   */
  anchorProps: (id: number, header?: ReactNode, subject?: TooltipSubject) => {
    onMouseEnter?: (e: React.MouseEvent) => void;
    onMouseLeave?: () => void;
  };
  /**
   * Pin the tooltip open from a click (fine pointers; no-op on coarse — callers use the inspect
   * Sheet there). A pinned tooltip ignores mouseleave and closes on outside click / Escape /
   * scroll, or on clicking the same anchor again (toggle). Clicking another anchor re-pins.
   */
  pin: (id: number, el: HTMLElement, header?: ReactNode, subject?: TooltipSubject) => void;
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
    (id: number, el: HTMLElement, header?: ReactNode, subject?: TooltipSubject) => {
      if (pinnedElRef.current) return; // pinned: hovering elsewhere must not swap the content
      cancelHide();
      const rect = el.getBoundingClientRect();
      if (showTimer.current) {
        clearTimeout(showTimer.current);
        showTimer.current = undefined;
      }
      // Switch instantly while a tooltip is already open; otherwise debounce the first show.
      if (anchorRef.current) apply({ id, el, rect, header, subject });
      else showTimer.current = window.setTimeout(() => apply({ id, el, rect, header, subject }), SHOW_DELAY);
    },
    [apply, cancelHide],
  );

  const pin = useCallback(
    (id: number, el: HTMLElement, header?: ReactNode, subject?: TooltipSubject) => {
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
      apply({ id, el, rect: el.getBoundingClientRect(), header, subject });
    },
    [apply, cancelHide, pointerKind],
  );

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
    (id: number, header?: ReactNode, subject?: TooltipSubject) =>
      pointerKind === 'coarse'
        ? {}
        : {
            onMouseEnter: (e: React.MouseEvent) =>
              show(id, e.currentTarget as HTMLElement, header, subject),
            onMouseLeave: scheduleHide,
          },
    [show, scheduleHide, pointerKind],
  );

  const tooltip =
    anchor && pointerKind === 'fine' ? (
      <TooltipLayer key={anchor.id} anchor={anchor} onEnter={cancelHide} onLeave={scheduleHide} />
    ) : null;

  return { anchorProps, pin, tooltip };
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
  // Bumped when the card's fetched content lands, so the box re-measures at its new height.
  const [measureTick, setMeasureTick] = useState(0);
  const [pos, setPos] = useState<{
    left: number;
    top: number;
    placement: 'below' | 'above';
    maxHeight: number;
  } | null>(null);

  // Place the box BELOW the icon, flipping above / clamping to stay within the viewport. Below
  // (not beside) matters: the icons sit in a horizontal row, so opening to the side would force
  // the cursor across sibling icons to reach the tooltip — making it "run away" (comments.md #14).
  useLayoutEffect(() => {
    const el = ref.current;
    if (!el) return;
    el.style.maxHeight = ''; // measure the natural height; the style prop re-applies the clamp
    const tip = el.getBoundingClientRect();
    const { rect } = anchor;
    const vw = window.innerWidth;
    const vh = window.innerHeight;
    // Room between the icon and each viewport edge. We bound the tooltip to the chosen side's room
    // (it scrolls internally past that) so it can NEVER grow back over the anchor icon — which at
    // high browser zoom used to happen: a tooltip taller than the (shrunken) viewport got clamped
    // on top of the icon, hiding it and stealing the click (#user).
    const spaceBelow = vh - rect.bottom - GAP - MARGIN;
    const spaceAbove = rect.top - GAP - MARGIN;
    let placement: 'below' | 'above';
    if (tip.height <= spaceBelow) placement = 'below';
    else if (tip.height <= spaceAbove) placement = 'above';
    else placement = spaceBelow >= spaceAbove ? 'below' : 'above';
    const maxHeight = Math.max(0, placement === 'below' ? spaceBelow : spaceAbove);
    const h = Math.min(tip.height, maxHeight);
    const top = placement === 'below' ? rect.bottom + GAP : rect.top - GAP - h;
    // Left-align with the icon so a straight-down move lands inside; clamp to the viewport.
    const left = Math.max(MARGIN, Math.min(rect.left, vw - tip.width - MARGIN));
    setPos({ left, top, placement, maxHeight });
  }, [anchor, measureTick]);

  return createPortal(
    <div
      ref={ref}
      className={`spell-tip spell-tip--${pos?.placement ?? 'below'}`}
      style={{
        left: pos?.left ?? 0,
        top: pos?.top ?? 0,
        maxHeight: pos?.maxHeight,
        visibility: pos ? 'visible' : 'hidden',
      }}
      onMouseEnter={onEnter}
      onMouseLeave={onLeave}
    >
      <SpellCard
        id={anchor.id}
        header={anchor.header}
        subject={anchor.subject}
        onData={() => setMeasureTick((t) => t + 1)}
      />
    </div>,
    document.body,
  );
}
