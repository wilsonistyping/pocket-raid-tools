import { useEffect, useRef } from 'react';
import { createPortal } from 'react-dom';
import { Sheet } from './Sheet.js';
import { usePointerKind } from '../responsive.js';

interface Props {
  /** Accessible name for the dialog. */
  label: string;
  message: string;
  /** Destructive action label (rendered with the danger accent). */
  confirmLabel: string;
  onConfirm: () => void;
  onCancel: () => void;
}

/**
 * A confirmation for destructive actions. Fine pointers get a small centered modal; coarse
 * pointers get the standard Sheet (the overlay primitive on touch tiers, RESPONSIVE.md #2.3).
 * The confirm button carries the danger accent (destructive = data, per the ContextMenu precedent).
 */
export function ConfirmDialog({ label, message, confirmLabel, onConfirm, onCancel }: Props) {
  const pointerKind = usePointerKind();
  const cancelRef = useRef<HTMLButtonElement>(null);

  useEffect(() => {
    if (pointerKind === 'coarse') return; // the Sheet owns Escape + focus there
    const onKey = (e: KeyboardEvent) => e.key === 'Escape' && onCancel();
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [pointerKind, onCancel]);

  // Land focus on the safe action.
  useEffect(() => {
    cancelRef.current?.focus();
  }, []);

  const body = (
    <div className="confirm-body">
      <div className="confirm-msg">{message}</div>
      <div className="confirm-actions">
        <button type="button" ref={cancelRef} onClick={onCancel}>
          Cancel
        </button>
        <button type="button" className="confirm-danger" onClick={onConfirm}>
          {confirmLabel}
        </button>
      </div>
    </div>
  );

  if (pointerKind === 'coarse') {
    return (
      <Sheet label={label} onClose={onCancel}>
        {body}
      </Sheet>
    );
  }

  return createPortal(
    <>
      <div className="confirm-scrim" onClick={onCancel} />
      <div className="confirm" role="dialog" aria-label={label}>
        {body}
      </div>
    </>,
    document.body,
  );
}
