import { useEffect, useRef, useState } from 'react';
import type { Guild, GuildReportRow, GuildReportsPage } from '@raid/core';
import { api } from '../api.js';
import { deleteGuild, listGuilds, setGuildLinked, upsertGuild } from '../history.js';

interface Props {
  currentCode?: string;
  onPick: (code: string) => void;
  /** Linked set changed (link, unlink, forget) — the home page's guild sections re-read it. */
  onLinkedChange?: () => void;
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
export function GuildBrowser({ currentCode, onPick, onLinkedChange }: Props) {
  const [open, setOpen] = useState(false);
  const [guilds, setGuilds] = useState<Guild[] | null>(null);
  const [sel, setSel] = useState<Guild | null>(null);
  const [reports, setReports] = useState<GuildReportRow[]>([]);
  const [page, setPage] = useState<GuildReportsPage | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  // Look-up form (find any guild by name + realm + region).
  const [lname, setLname] = useState('');
  const [lserver, setLserver] = useState('');
  const [lregion, setLregion] = useState('US');
  const [lerr, setLerr] = useState<string | null>(null);
  const [lbusy, setLbusy] = useState(false);
  const ref = useRef<HTMLDivElement>(null);

  function fetchGuilds() {
    setGuilds(listGuilds());
  }

  // Reset to the guild list each time the dropdown opens, and refresh it.
  useEffect(() => {
    if (!open) return;
    setSel(null);
    setError(null);
    setLerr(null);
    fetchGuilds();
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

  async function onLookup(e: React.FormEvent) {
    e.preventDefault();
    if (!lname.trim() || !lserver.trim() || lbusy) return;
    setLbusy(true);
    setLerr(null);
    try {
      const g = await api.lookupGuild(lname.trim(), lserver.trim(), lregion);
      upsertGuild(g); // remember it in this browser's guild list
      fetchGuilds();
      void pickGuild(g); // jump straight into the found guild's reports
    } catch (err) {
      setLerr(errMsg(err));
    } finally {
      setLbusy(false);
    }
  }

  function removeGuild(id: number, e: React.MouseEvent) {
    e.stopPropagation();
    const wasLinked = listGuilds().find((g) => g.id === id)?.linked;
    deleteGuild(id);
    fetchGuilds();
    if (wasLinked) onLinkedChange?.();
  }

  function toggleLinked(g: Guild, e: React.MouseEvent) {
    e.stopPropagation();
    setGuildLinked(g.id, !g.linked);
    fetchGuilds();
    onLinkedChange?.();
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
            <>
              <form className="gb-lookup" onSubmit={onLookup}>
                <input
                  className="gb-in gb-name"
                  placeholder="Guild name"
                  value={lname}
                  onChange={(e) => setLname(e.target.value)}
                  spellCheck={false}
                />
                <input
                  className="gb-in gb-realm"
                  placeholder="Realm"
                  value={lserver}
                  onChange={(e) => setLserver(e.target.value)}
                  spellCheck={false}
                />
                <select className="gb-in gb-region" value={lregion} onChange={(e) => setLregion(e.target.value)}>
                  <option>US</option>
                  <option>EU</option>
                  <option>KR</option>
                  <option>TW</option>
                  <option>CN</option>
                </select>
                <button className="gb-find" type="submit" disabled={lbusy}>
                  {lbusy ? '…' : 'Find'}
                </button>
              </form>
              {lerr && <div className="recents-empty gb-err">{lerr}</div>}
              {guilds == null ? (
                <div className="recents-empty">Loading…</div>
              ) : guilds.length === 0 ? (
                <div className="recents-empty">No saved guilds yet — look one up above.</div>
              ) : (
                guilds.map((g) => (
                  <div key={g.id} className="recents-item" onClick={() => void pickGuild(g)}>
                    <div className="recents-text">
                      <span className="recents-title">{g.name}</span>
                      <span className="recents-sub">
                        {[g.serverSlug, g.serverRegion].filter(Boolean).join(' · ')}
                      </span>
                    </div>
                    <button
                      className={`gb-link${g.linked ? ' is-linked' : ''}`}
                      onClick={(e) => toggleLinked(g, e)}
                      aria-pressed={g.linked === true}
                      title={
                        g.linked
                          ? 'Unlink — stop showing this guild’s latest reports on the home page'
                          : 'Link — show this guild’s latest reports on the home page'
                      }
                    >
                      {g.linked ? 'Linked' : 'Link'}
                    </button>
                    <span className="recents-caret">›</span>
                    <button className="recents-del" onClick={(e) => removeGuild(g.id, e)} title="Forget this guild">
                      ×
                    </button>
                  </div>
                ))
              )}
            </>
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
