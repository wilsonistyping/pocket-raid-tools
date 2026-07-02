import { useEffect, useRef, type ReactNode } from 'react';
import { createPortal } from 'react-dom';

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

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => e.key === 'Escape' && onClose();
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [onClose]);

  // Move focus into the dialog on open and hand it back on close.
  useEffect(() => {
    const prev = document.activeElement as HTMLElement | null;
    panelRef.current?.focus();
    return () => prev?.focus?.();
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
