import { useEffect, useRef, useState } from 'react';
import type { RecentReport } from '@raid/core';
import { clearRecents, deleteRecent, listRecents } from '../history.js';
import { relativeTime } from '../format.js';
import { ConfirmDialog } from './ConfirmDialog.js';

interface Props {
  /** The report currently open, to mark it in the list. */
  currentCode?: string;
  /** Load a report by code (the report-form's loader). */
  onPick: (code: string) => void;
}

/** One recent's secondary line: guild · zone · counts (whatever is known). */
function subline(r: RecentReport): string {
  const parts = [r.guildName, r.zoneName, `${r.pullCount} pulls`];
  if (r.killCount > 0) parts.push(`${r.killCount} ${r.killCount === 1 ? 'kill' : 'kills'}`);
  return parts.filter(Boolean).join(' · ');
}

/**
 * A "Recent" dropdown in the top bar listing reports previously opened in THIS browser
 * (localStorage history — per-user, comments.md #18). Click one to load it; the × forgets it.
 * Re-read each time it opens so it reflects the report you just loaded.
 */
export function RecentsMenu({ currentCode, onPick }: Props) {
  const [open, setOpen] = useState(false);
  const [items, setItems] = useState<RecentReport[] | null>(null);
  const [confirmClear, setConfirmClear] = useState(false);
  const ref = useRef<HTMLDivElement>(null);

  function refresh() {
    setItems(listRecents());
  }

  useEffect(() => {
    if (open) refresh();
  }, [open]);

  useEffect(() => {
    if (!open) return;
    const onDoc = (e: MouseEvent) => {
      if (!ref.current?.contains(e.target as Node)) setOpen(false);
    };
    const onKey = (e: KeyboardEvent) => e.key === 'Escape' && setOpen(false);
    document.addEventListener('mousedown', onDoc);
    document.addEventListener('keydown', onKey);
    return () => {
      document.removeEventListener('mousedown', onDoc);
      document.removeEventListener('keydown', onKey);
    };
  }, [open]);

  function remove(code: string, e: React.MouseEvent) {
    e.stopPropagation();
    deleteRecent(code);
    refresh();
  }

  return (
    <div className="recents" ref={ref}>
      <button
        type="button"
        className={`recents-btn${open ? ' is-open' : ''}`}
        onClick={() => setOpen((o) => !o)}
        title="Recently opened reports"
      >
        Recent <span className="recents-caret">▾</span>
      </button>
      {open && (
        <div className="recents-menu">
          {items == null ? (
            <div className="recents-empty">Loading…</div>
          ) : items.length === 0 ? (
            <div className="recents-empty">No recent reports yet</div>
          ) : (
            <>
            {items.map((r) => (
              <div
                key={r.code}
                className={`recents-item${r.code === currentCode ? ' is-current' : ''}`}
                onClick={() => {
                  onPick(r.code);
                  setOpen(false);
                }}
                title={r.code}
              >
                <div className="recents-text">
                  <span className="recents-title">{r.title || r.code}</span>
                  <span className="recents-sub">{subline(r)}</span>
                </div>
                <span className="recents-time">{relativeTime(r.lastOpenedAt)}</span>
                <button className="recents-del" onClick={(e) => remove(r.code, e)} title="Remove from history">
                  ×
                </button>
              </div>
            ))}
            <button type="button" className="recents-clearall" onClick={() => setConfirmClear(true)}>
              Clear all
            </button>
            </>
          )}
        </div>
      )}
      {confirmClear && (
        <ConfirmDialog
          label="Clear report history"
          message="Clear all recent reports from this browser? The reports themselves stay on Warcraft Logs."
          confirmLabel="Clear all"
          onConfirm={() => {
            clearRecents();
            setConfirmClear(false);
            refresh();
          }}
          onCancel={() => setConfirmClear(false)}
        />
      )}
    </div>
  );
}
