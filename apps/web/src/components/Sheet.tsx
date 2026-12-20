import { useEffect, useRef, type ReactNode } from 'react';
import { createPortal } from 'react-dom';
import { onEscape } from './escape.js';

interface Props {
  /** Bottom sheet (phone rail/inspector/filter) or left sheet (tablet rail). */
  side?: 'bottom' | 'left';
  /** Accessible name for the dialog. */
  label: string;
  /** Optional style hook: `sheet--<variant>` on the panel, `sheet-scrim--<variant>` on the scrim
      (e.g. `spell` = the compact, lightly-scrimmed tap-to-inspect card, comments.md #49). */
  variant?: string;
  onClose: () => void;
  children: ReactNode;
}

/** Drag distance (px) on the handle before release dismisses the sheet. */
const DISMISS_PX = 70;

// Sheets are sibling portals even when one opens from inside another.
const sheets: { panel: HTMLElement; opener: HTMLElement | null }[] = [];

function tabStops(panel: HTMLElement) {
  return Array.from(panel.querySelectorAll<HTMLElement>(
    'button, input, select, textarea, a[href], [tabindex], [contenteditable="true"]',
  )).filter((el) =>
    el.tabIndex >= 0 && !el.matches(':disabled, input[type="hidden"]') &&
    !el.closest('[hidden], [inert]') && getComputedStyle(el).visibility === 'visible' &&
    (el.checkVisibility?.() ?? getComputedStyle(el).display !== 'none'),
  );
}

/**
 * The overlay primitive behind every rail/inspector/filter surface on touch tiers
 * (RESPONSIVE.md #2.3). Square, grayscale, one shadow (a true overlay, DESIGN.md #6); scrim tap,
 * Escape, and a swipe down on the handle dismiss. Content scrolls inside `.sheet-body` with
 * overscroll containment; safe-area padding comes from the tokens. Portaled to <body> so it is
 * never clipped by a scrolling panel.
 */
export function Sheet({ side = 'bottom', label, variant, onClose, children }: Props) {
  const panelRef = useRef<HTMLDivElement>(null);
  const dragFrom = useRef<number | null>(null);
  // A parent render can replace onClose without changing the order of open surfaces.
  const closeRef = useRef(onClose);
  useEffect(() => { closeRef.current = onClose; }, [onClose]);

  useEffect(() => {
    const panel = panelRef.current!;
    const opener = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    const sheet = { panel, opener };
    sheets.push(sheet);
    const removeEscape = onEscape(() => closeRef.current());
    panel.focus();
    return () => {
      removeEscape();
      const index = sheets.indexOf(sheet);
      sheets.splice(index, 1);
      const above = sheets[index];
      if (above) {
        // If the parent closes first, pass its return target to the remaining sheet.
        if (panel.contains(above.opener)) above.opener = sheet.opener;
        return;
      }
      sheet.opener?.focus();
      const parent = sheets.at(-1)?.panel;
      if (parent && !parent.contains(document.activeElement)) parent.focus();
    };
  }, []);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const panel = panelRef.current;
      if (!panel || sheets.at(-1)?.panel !== panel || e.defaultPrevented) return;
      if (e.key === 'Tab') {
        e.preventDefault();
        // Content can change between keystrokes as a different hit loads.
        const stops = tabStops(panel);
        const index = stops.findIndex((el) => el === document.activeElement);
        const next = e.shiftKey ? (index <= 0 ? stops.at(-1) : stops[index - 1]) : stops[index + 1];
        (next ?? stops[0] ?? panel).focus();
      }
    };
    window.addEventListener('keydown', onKey, true);
    return () => window.removeEventListener('keydown', onKey, true);
  }, []);

  function onHandleDown(e: React.PointerEvent) {
    dragFrom.current = e.clientY;
    (e.currentTarget as HTMLElement).setPointerCapture(e.pointerId);
  }
  function onHandleMove(e: React.PointerEvent) {
    if (dragFrom.current == null || !panelRef.current) return;
    const dy = Math.max(0, e.clientY - dragFrom.current);
    panelRef.current.style.transform = `translateY(${dy}px)`;
  }
  function onHandleUp(e: React.PointerEvent) {
    if (dragFrom.current == null || !panelRef.current) return;
    const dy = e.clientY - dragFrom.current;
    dragFrom.current = null;
    panelRef.current.style.transform = '';
    if (dy > DISMISS_PX) onClose();
  }

  return createPortal(
    <>
      <div className={`sheet-scrim${variant ? ` sheet-scrim--${variant}` : ''}`} onClick={onClose} />
      <div
        ref={panelRef}
        className={`sheet sheet--${side}${variant ? ` sheet--${variant}` : ''}`}
        role="dialog"
        aria-modal="true"
        aria-label={label}
        tabIndex={-1}
      >
        {side === 'bottom' && (
          <div
            className="sheet-handle"
            aria-hidden
            onPointerDown={onHandleDown}
            onPointerMove={onHandleMove}
            onPointerUp={onHandleUp}
            onPointerCancel={onHandleUp}
          />
        )}
        <div className="sheet-body">{children}</div>
      </div>
    </>,
    document.body,
  );
}
