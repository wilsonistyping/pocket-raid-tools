import { useEffect, useRef, useState } from 'react';
import type { ReportMeta } from '@raid/core';
import { api } from './api.js';
import { EncounterView } from './components/EncounterView.js';
import { Overview } from './components/Overview.js';
import { RecentsMenu } from './components/RecentsMenu.js';
import { GuildBrowser } from './components/GuildBrowser.js';
import { FaqFooter } from './components/FaqFooter.js';
import { Sheet } from './components/Sheet.js';
import { parseReportCode } from './format.js';
import { useBreakpoint } from './responsive.js';

/** A real public progression report (Midnight Falls Mythic) — the default view on first load. */
const DEFAULT_REPORT = 'tHWrbwRdF68JxNLG';

type View = 'overview' | 'encounter';
type Section = 'byPlayer' | 'byPull';

function errMsg(e: unknown): string {
  return e instanceof Error ? e.message : String(e);
}

export function App() {
  const [reportCode, setReportCode] = useState(DEFAULT_REPORT);
  const [report, setReport] = useState<ReportMeta | null>(null);
  const [view, setView] = useState<View>('overview');
  const [selectedEncounterId, setSelectedEncounterId] = useState<number | null>(null);
  // How the encounter was entered — replayed as EncounterView's initial section/pull on mount.
  const [entry, setEntry] = useState<{ section: Section; pullId: number | null }>({ section: 'byPlayer', pullId: null });
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  // Phone: Guilds / Recents / report form / FAQ live behind one "⋯" sheet (RESPONSIVE.md #4.1).
  const tier = useBreakpoint();
  const [moreOpen, setMoreOpen] = useState(false);
  useEffect(() => setMoreOpen(false), [tier]);

  async function loadReport(input: string, opts: { fresh?: boolean } = {}) {
    const code = parseReportCode(input);
    if (!code) return;
    // Collapse a pasted full WCL URL back to its bare code in the field.
    if (code !== reportCode) setReportCode(code);
    setLoading(true);
    setError(null);
    setReport(null);
    // Land on the overview, never mid-encounter — a stale encounter must not flash on the new report.
    setView('overview');
    setSelectedEncounterId(null);
    try {
      const meta = await api.report(code, { fresh: opts.fresh });
      setReport(meta);
      if (meta.encounters.length === 0) {
        // A live log opened mid-upload caches as an empty snapshot; offer a cache-bypassing reload.
        setError(
          opts.fresh
            ? 'This report has no boss encounters yet.'
            : 'No boss encounters found. If this is a live log, refresh to re-pull from WCL.',
        );
      }
    } catch (e) {
      setError(errMsg(e));
      setReport(null);
    } finally {
      setLoading(false);
    }
  }

  /** Drill from the overview into an encounter (boss panel → across-pulls; pull card → by-pull). */
  function openEncounter(encounterID: number, section: Section, pullId?: number) {
    setEntry({ section, pullId: pullId ?? null });
    setSelectedEncounterId(encounterID);
    setView('encounter');
  }

  function onSubmitReport(e: React.FormEvent) {
    e.preventDefault();
    void loadReport(reportCode);
  }

  // Auto-load the default report once on mount.
  const didInit = useRef(false);
  useEffect(() => {
    if (didInit.current) return;
    didInit.current = true;
    void loadReport(DEFAULT_REPORT);
  }, []);

  const inEncounter = view === 'encounter' && report && selectedEncounterId != null;

  return (
    <div className="app">
      <header className="topbar">
        <div className="brand">
          <span className="brand-mark">◢◤</span>
          <span className="brand-name">
            <span className="brand-pocket">pocket</span> raid tools
          </span>
        </div>
        <div className="topbar-actions">
          {tier === 'phone' ? (
            <button
              type="button"
              className="topbar-more"
              onClick={() => setMoreOpen(true)}
              aria-label="Report tools"
              aria-haspopup="dialog"
            >
              ⋯
            </button>
          ) : (
            <>
              <GuildBrowser currentCode={report?.code} onPick={(code) => void loadReport(code)} />
              <RecentsMenu currentCode={report?.code} onPick={(code) => void loadReport(code)} />
              <form className="report-form" onSubmit={onSubmitReport}>
                <input
                  value={reportCode}
                  onChange={(e) => setReportCode(e.target.value)}
                  placeholder="WCL report code or URL"
                  spellCheck={false}
                />
                <button type="submit">Load</button>
              </form>
            </>
          )}
        </div>
      </header>

      {moreOpen && (
        <Sheet label="Report tools" onClose={() => setMoreOpen(false)}>
          <div className="more-sheet">
            <form
              className="report-form"
              onSubmit={(e) => {
                onSubmitReport(e);
                setMoreOpen(false);
              }}
            >
              <input
                value={reportCode}
                onChange={(e) => setReportCode(e.target.value)}
                placeholder="WCL report code or URL"
                spellCheck={false}
              />
              <button type="submit">Load</button>
            </form>
            <div className="more-sheet-row">
              <GuildBrowser
                currentCode={report?.code}
                onPick={(code) => {
                  setMoreOpen(false);
                  void loadReport(code);
                }}
              />
              <RecentsMenu
                currentCode={report?.code}
                onPick={(code) => {
                  setMoreOpen(false);
                  void loadReport(code);
                }}
              />
            </div>
            {/* The FAQ's phone home: the persistent footer bar is not rendered at this tier. */}
            <FaqFooter />
          </div>
        </Sheet>
      )}

      {error && (
        <div className="banner error">
          <span>{error}</span>
          {reportCode && (
            <button
              type="button"
              className="banner-action"
              onClick={() => void loadReport(reportCode, { fresh: true })}
              disabled={loading}
            >
              <span className={loading ? 'spin' : ''}>⟳</span> Refresh from WCL
            </button>
          )}
        </div>
      )}

      {inEncounter ? (
        <EncounterView
          key={selectedEncounterId}
          report={report!}
          encounterID={selectedEncounterId!}
          initialSection={entry.section}
          initialPullId={entry.pullId}
          onSelectEncounter={(id) => openEncounter(id, 'byPlayer')}
          onBack={() => setView('overview')}
        />
      ) : report ? (
        <Overview
          report={report}
          onOpenEncounter={openEncounter}
          onRefresh={() => void loadReport(report.code, { fresh: true })}
          refreshing={loading}
        />
      ) : (
        !error && <div className="banner">{loading ? 'Loading…' : 'Paste a WCL report code to begin.'}</div>
      )}

      {tier !== 'phone' && <FaqFooter />}
    </div>
  );
}
