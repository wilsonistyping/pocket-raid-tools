import { useEffect, useRef, useState } from 'react';
import type { Guild, GuildReportRow, RecentReport } from '@raid/core';
import { api } from '../api.js';
import { clearRecents, listLinkedGuilds, listRecents } from '../history.js';
import { relativeTime } from '../format.js';
import { usePointerKind } from '../responsive.js';
import { LANDING_SPLASH_PHONE_URL, LANDING_SPLASH_URL } from '../wow.js';
import { ConfirmDialog } from './ConfirmDialog.js';
import { GuildBrowser } from './GuildBrowser.js';
import { SiteFooter } from './SiteFooter.js';
import type { SitePage } from '../sitePages.js';

interface Props {
  /** Also true after a failed report load, even if the URL still names the report. */
  isHome: boolean;
  code: string;
  onCode: (value: string) => void;
  onSubmit: (e: React.FormEvent) => void;
  loading: boolean;
  /** Load a report picked from the recent list. */
  onPick: (code: string) => void;
  /** Footer links to the site's own pages. */
  onSitePage: (page: SitePage) => void;
}

/** One recent's secondary line: guild · zone · pulls (whatever is known). */
function subline(r: RecentReport): string {
  return [r.guildName, r.zoneName, `${r.pullCount} pulls`].filter(Boolean).join(' · ');
}

/** How many of a linked guild's newest public reports the landing shows. */
const LINKED_REPORT_COUNT = 3;

/** One linked guild's latest-reports fetch: pending (null rows), loaded, or failed. */
interface LinkedGuildReports {
  guild: Guild;
  reports: GuildReportRow[] | null;
  error?: string;
}

/**
 * The latest public reports of one linked guild — auto-populated from WCL on every landing
 * visit, so last night's log is one tap away without hunting for the code.
 */
function LinkedGuildSection({
  entry,
  loading,
  onPick,
}: {
  entry: LinkedGuildReports;
  loading: boolean;
  onPick: (code: string) => void;
}) {
  return (
    <div className="landing-recents">
      <div className="landing-label-row">
        <div className="landing-label">{entry.guild.name} · latest logs</div>
      </div>
      {entry.error ? (
        <div className="landing-guild-note">Couldn’t load reports: {entry.error}</div>
      ) : entry.reports == null ? (
        <div className="landing-guild-note">Loading…</div>
      ) : entry.reports.length === 0 ? (
        <div className="landing-guild-note">No public reports yet.</div>
      ) : (
        entry.reports.map((r) => (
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
              <span className="landing-recent-sub">{r.zoneName ?? '—'}</span>
            </span>
            <span className="landing-recent-time">{relativeTime(r.startTime)}</span>
          </button>
        ))
      )}
    </div>
  );
}

/**
 * The no-report-loaded landing: the ONLY place to load a report, browse guilds or resume a recent
 * one — the top bar is the wordmark alone (2026-08-16), so everything that was duplicated up there
 * lives here.
 */
export function Landing({ isHome, code, onCode, onSubmit, loading, onPick, onSitePage }: Props) {
  const pointerKind = usePointerKind();
  const inputRef = useRef<HTMLInputElement>(null);
  // Read on mount — the list otherwise only changes by loading a report, which unmounts the landing.
  const [recents, setRecents] = useState<RecentReport[]>(() => listRecents());
  const [confirmClear, setConfirmClear] = useState(false);
  // Linked guilds: seed with pending entries so the sections render immediately, then fill each
  // from the guild reports endpoint once the user reaches Home.
  const [linked, setLinked] = useState<LinkedGuildReports[]>(() =>
    listLinkedGuilds().map((guild) => ({ guild, reports: null })),
  );
  // Bumped when the guild browser links/unlinks/forgets: the sections below re-read and refetch,
  // so linking a guild fills its section immediately instead of on the next visit.
  const [linkedRev, setLinkedRev] = useState(0);
  // A submission from Home keeps this visit's lists and in-flight requests through a retry.
  const [started, setStarted] = useState(false);
  const loadLinked = isHome || started;

  useEffect(() => {
    if (!loadLinked) return;
    setStarted(true);
    let cancelled = false;
    const guilds = listLinkedGuilds();
    // Reset to pending on every pass (not just mount) so a re-run can't leave a stale section
    // behind; the fetch is one small page per linked guild, and there are rarely more than a few.
    setLinked(guilds.map((guild) => ({ guild, reports: null })));
    for (const guild of guilds) {
      api
        .guildReports(guild.id, 1)
        .then((page) => {
          if (cancelled) return;
          setLinked((ls) =>
            ls.map((l) =>
              l.guild.id === guild.id
                ? { ...l, reports: page.reports.slice(0, LINKED_REPORT_COUNT) }
                : l,
            ),
          );
        })
        .catch((e: unknown) => {
          if (cancelled) return;
          const error = e instanceof Error ? e.message : String(e);
          setLinked((ls) => ls.map((l) => (l.guild.id === guild.id ? { ...l, error } : l)));
        });
    }
    return () => {
      cancelled = true;
    };
  }, [loadLinked, linkedRev]);

  // Focus the input so a paste is all it takes — but not on touch (would pop the keyboard).
  useEffect(() => {
    if (pointerKind === 'fine') inputRef.current?.focus();
  }, [pointerKind]);

  // A report link mounts this page while its report loads. Leave the art out until Home, so it
  // doesn't compete with that report for bandwidth. The stylesheet picks one file; only it downloads.
  const splash = loadLinked
    ? ({
        '--landing-splash': `url(${LANDING_SPLASH_URL})`,
        '--landing-splash-phone': `url(${LANDING_SPLASH_PHONE_URL})`,
      } as React.CSSProperties)
    : undefined;

  return (
    <div className="landing" style={splash}>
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
        {/* Browse / look up / link a guild. Left-aligned so its dropdown opens inward, and the only
            way to change the linked set that feeds the sections below. */}
        <div className="landing-guilds">
          <GuildBrowser onPick={onPick} onLinkedChange={() => setLinkedRev((n) => n + 1)} />
        </div>
        {linked.map((entry) => (
          <LinkedGuildSection key={entry.guild.id} entry={entry} loading={loading} onPick={onPick} />
        ))}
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
      <SiteFooter onSitePage={onSitePage} />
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
