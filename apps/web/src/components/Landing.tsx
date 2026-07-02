import { useEffect, useRef, useState } from 'react';
import type { RecentReport } from '@raid/core';
import { listRecents } from '../history.js';
import { relativeTime } from '../format.js';
import { usePointerKind } from '../responsive.js';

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
  // Read once on mount — the list only changes by loading a report, which unmounts the landing.
  const [recents] = useState<RecentReport[]>(() => listRecents());

  // Focus the input so a paste is all it takes — but not on touch (would pop the keyboard).
  useEffect(() => {
    if (pointerKind === 'fine') inputRef.current?.focus();
  }, [pointerKind]);

  return (
    <div className="landing">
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
            <div className="landing-label">Recent reports</div>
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
    </div>
  );
}
