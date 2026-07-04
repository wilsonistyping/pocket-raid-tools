import { useEffect, useRef, useState } from 'react';
import type { RecentReport } from '@raid/core';
import { clearRecents, listRecents } from '../history.js';
import { relativeTime } from '../format.js';
import { usePointerKind } from '../responsive.js';
import { LANDING_SPLASH_URL } from '../wow.js';
import { ConfirmDialog } from './ConfirmDialog.js';
import { SiteFooter } from './SiteFooter.js';

interface Props {
  code: string;
  onCode: (value: string) => void;
  onSubmit: (e: React.FormEvent) => void;
  loading: boolean;
  /** Load a report picked from the recent list. */
  onPick: (code: string) => void;
}

/** One recent's secondary line: guild · zone · pulls (whatever is known). */
function subline(r: RecentReport): string {
  return [r.guildName, r.zoneName, `${r.pullCount} pulls`].filter(Boolean).join(' · ');
}

/**
 * The no-report-loaded landing: the load action front and center on every tier (the topbar form
 * is tucked away — behind the ⋯ sheet on phone — so first-time users need this to be obvious).
 * Shows this browser's recent reports beneath for one-click resume.
 */
export function Landing({ code, onCode, onSubmit, loading, onPick }: Props) {
  const pointerKind = usePointerKind();
  const inputRef = useRef<HTMLInputElement>(null);
  // Read on mount — the list otherwise only changes by loading a report, which unmounts the landing.
  const [recents, setRecents] = useState<RecentReport[]>(() => listRecents());
  const [confirmClear, setConfirmClear] = useState(false);

  // Focus the input so a paste is all it takes — but not on touch (would pop the keyboard).
  useEffect(() => {
    if (pointerKind === 'fine') inputRef.current?.focus();
  }, [pointerKind]);

  return (
    <div
      className="landing"
      style={{ '--landing-splash': `url(${LANDING_SPLASH_URL})` } as React.CSSProperties}
    >
      <div className="landing-box">
        <div className="landing-label">Load a report</div>
        <form className="report-form landing-form" onSubmit={onSubmit}>
          <input
            ref={inputRef}
            value={code}
            onChange={(e) => onCode(e.target.value)}
            placeholder="WCL report code or URL"
            spellCheck={false}
          />
          <button type="submit" disabled={loading}>
            {loading ? 'Loading…' : 'Load'}
          </button>
        </form>
        {recents.length > 0 && (
          <div className="landing-recents">
            <div className="landing-label-row">
              <div className="landing-label">Recent reports</div>
              <button
                type="button"
                className="landing-clear"
                onClick={() => setConfirmClear(true)}
                disabled={loading}
              >
                Clear all
              </button>
            </div>
            {recents.slice(0, 5).map((r) => (
              <button
                key={r.code}
                type="button"
                className="landing-recent"
                onClick={() => onPick(r.code)}
                disabled={loading}
                title={r.code}
              >
                <span className="landing-recent-text">
                  <span className="landing-recent-title">{r.title || r.code}</span>
                  <span className="landing-recent-sub">{subline(r)}</span>
                </span>
                <span className="landing-recent-time">{relativeTime(r.lastOpenedAt)}</span>
              </button>
            ))}
          </div>
        )}
      </div>
      <SiteFooter />
      {confirmClear && (
        <ConfirmDialog
          label="Clear report history"
          message={`Clear all ${recents.length} recent ${recents.length === 1 ? 'report' : 'reports'} from this browser? The reports themselves stay on Warcraft Logs.`}
          confirmLabel="Clear all"
          onConfirm={() => {
            clearRecents();
            setRecents([]);
            setConfirmClear(false);
          }}
          onCancel={() => setConfirmClear(false)}
        />
      )}
    </div>
  );
}
