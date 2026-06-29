import { useEffect, useRef, useState } from 'react';
import type { Guild, GuildReportRow, GuildReportsPage } from '@raid/core';
import { api } from '../api.js';

interface Props {
  currentCode?: string;
  onPick: (code: string) => void;
}

function errMsg(e: unknown): string {
  return e instanceof Error ? e.message : String(e);
}

/** Full date with year — guild reports can be years old, so a bare month/day would be ambiguous. */
function reportDate(epochMs: number): string {
  return new Date(epochMs).toLocaleDateString([], { year: 'numeric', month: 'short', day: 'numeric' });
}

/**
 * A "Guilds" dropdown: pick a guild captured from a report you opened, then browse and load its
 * reports. Client-credentials auth only sees PUBLIC uploads, so the list is labeled accordingly
 * and may be partial for guilds that log privately (comments.md #18).
 */
export function GuildBrowser({ currentCode, onPick }: Props) {
  const [open, setOpen] = useState(false);
  const [guilds, setGuilds] = useState<Guild[] | null>(null);
  const [sel, setSel] = useState<Guild | null>(null);
  const [reports, setReports] = useState<GuildReportRow[]>([]);
  const [page, setPage] = useState<GuildReportsPage | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const ref = useRef<HTMLDivElement>(null);

  async function fetchGuilds() {
    try {
      setGuilds(await api.guilds());
    } catch {
      setGuilds([]);
    }
  }

  // Reset to the guild list each time the dropdown opens, and refresh it.
  useEffect(() => {
    if (!open) return;
    setSel(null);
    setError(null);
    void fetchGuilds();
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

  async function pickGuild(g: Guild) {
    setSel(g);
    setReports([]);
    setPage(null);
    setError(null);
    setLoading(true);
    try {
      const p = await api.guildReports(g.id, 1);
      setReports(p.reports);
      setPage(p);
    } catch (e) {
      setError(errMsg(e));
    } finally {
      setLoading(false);
    }
  }

  async function loadMore() {
    if (!sel || !page?.hasMorePages || loading) return;
    setLoading(true);
    try {
      const p = await api.guildReports(sel.id, page.page + 1);
      setReports((r) => [...r, ...p.reports]);
      setPage(p);
    } catch (e) {
      setError(errMsg(e));
    } finally {
      setLoading(false);
    }
  }

  return (
    <div className="recents" ref={ref}>
      <button
        type="button"
        className={`recents-btn${open ? ' is-open' : ''}`}
        onClick={() => setOpen((o) => !o)}
        title="Browse a guild's public reports"
      >
        Guilds <span className="recents-caret">▾</span>
      </button>
      {open && (
        <div className="recents-menu gb-menu">
          {!sel ? (
            guilds == null ? (
              <div className="recents-empty">Loading…</div>
            ) : guilds.length === 0 ? (
              <div className="recents-empty">No guilds yet — open a report uploaded by a guild.</div>
            ) : (
              guilds.map((g) => (
                <div key={g.id} className="recents-item" onClick={() => void pickGuild(g)}>
                  <div className="recents-text">
                    <span className="recents-title">{g.name}</span>
                    <span className="recents-sub">
                      {[g.serverSlug, g.serverRegion].filter(Boolean).join(' · ')}
                    </span>
                  </div>
                  <span className="recents-caret">›</span>
                </div>
              ))
            )
          ) : (
            <>
              <div className="gb-head">
                <button className="gb-back" onClick={() => setSel(null)} title="Back to guilds">
                  ‹
                </button>
                <span className="gb-head-name">{sel.name}</span>
                <span className="gb-note">Public reports{page ? ` · ${page.total}` : ''}</span>
              </div>
              {error && <div className="recents-empty">{error}</div>}
              {!error && reports.length === 0 && !loading && (
                <div className="recents-empty">No public reports for this guild.</div>
              )}
              {reports.map((r) => (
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
                    <span className="recents-sub">{r.zoneName ?? '—'}</span>
                  </div>
                  <span className="recents-time">{reportDate(r.startTime)}</span>
                </div>
              ))}
              {loading && <div className="recents-empty">Loading…</div>}
              {page?.hasMorePages && !loading && (
                <button className="gb-more" onClick={() => void loadMore()}>
                  Load more
                </button>
              )}
            </>
          )}
        </div>
      )}
    </div>
  );
}
