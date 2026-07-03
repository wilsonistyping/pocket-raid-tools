import { useEffect, useState } from 'react';
import type { ReportMeta } from '@raid/core';
import { api } from './api.js';
import { recordReport } from './history.js';
import { EncounterView } from './components/EncounterView.js';
import { Landing } from './components/Landing.js';
import { Overview } from './components/Overview.js';
import { RecentsMenu } from './components/RecentsMenu.js';
import { GuildBrowser } from './components/GuildBrowser.js';
import { Sheet } from './components/Sheet.js';
import { TopbarSlotContext } from './components/LayoutShell.js';
import { parseReportCode, parseReportPath } from './format.js';
import { useBreakpoint } from './responsive.js';

type View = 'overview' | 'encounter';
type Section = 'byPlayer' | 'byPull';

function errMsg(e: unknown): string {
  return e instanceof Error ? e.message : String(e);
}

export function App() {
  const [reportCode, setReportCode] = useState('');
  const [report, setReport] = useState<ReportMeta | null>(null);
  const [view, setView] = useState<View>('overview');
  const [selectedEncounterId, setSelectedEncounterId] = useState<number | null>(null);
  // How the encounter was entered — replayed as EncounterView's initial section/pull on mount.
  const [entry, setEntry] = useState<{ section: Section; pullId: number | null }>({ section: 'byPlayer', pullId: null });
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  // Phone: Guilds / Recents / report form / FAQ live behind one "⋯" sheet (RESPONSIVE.md #4.1).
  const tier = useBreakpoint();
  const [moreOpen, setMoreOpen] = useState(false);
  useEffect(() => setMoreOpen(false), [tier]);
  // Phone: LayoutShell portals the context content (back, switcher, meta) into this topbar slot,
  // folding what was a second chrome row into the brand row (callback-ref state; null off-phone).
  const [topbarSlot, setTopbarSlot] = useState<HTMLElement | null>(null);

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
      // Mirror the open report into the URL path (comments.md #52) so the address bar is a
      // shareable deep link and back/forward walks report opens. Skipped when the path already
      // matches (initial deep-link load, popstate replays) so history gains no duplicate entries.
      if (window.location.pathname !== `/${meta.code}`) {
        window.history.pushState(null, '', `/${meta.code}`);
      }
      // Remember the open in this browser's history (per-user; the server keeps no record).
      recordReport(meta);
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

  /** Brand mark → back to the landing page (drops the open report; the field keeps its code). */
  function goHome() {
    setReport(null);
    setView('overview');
    setSelectedEncounterId(null);
    setError(null);
    // Path-match guard as in loadReport: popstate back to "/" lands here with the path already home.
    if (window.location.pathname !== '/') window.history.pushState(null, '', '/');
  }

  // Deep link + history (comments.md #52): "/<code>" straight after the domain loads that report.
  // Mount reads the initial path; popstate replays back/forward between "/" and report paths.
  useEffect(() => {
    const initial = parseReportPath(window.location.pathname);
    if (initial) void loadReport(initial);
    const onPop = () => {
      const code = parseReportPath(window.location.pathname);
      if (code) void loadReport(code);
      else goHome();
    };
    window.addEventListener('popstate', onPop);
    return () => window.removeEventListener('popstate', onPop);
    // eslint-disable-next-line react-hooks/exhaustive-deps -- mount-only; handlers use setters, not state
  }, []);

  function onSubmitReport(e: React.FormEvent) {
    e.preventDefault();
    void loadReport(reportCode);
  }

  const inEncounter = view === 'encounter' && report && selectedEncounterId != null;

  return (
    <TopbarSlotContext.Provider value={topbarSlot}>
    <div className="app">
      <header className="topbar">
        <button type="button" className="brand" onClick={goHome} aria-label="Home">
          <span className="brand-mark">◢◤</span>
          <span className="brand-name">
            <span className="brand-pocket">pocket</span> raid tools
          </span>
        </button>
        {tier === 'phone' && <div className="topbar-context" ref={setTopbarSlot} />}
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
        <Landing
          code={reportCode}
          onCode={setReportCode}
          onSubmit={onSubmitReport}
          loading={loading}
          onPick={(code) => void loadReport(code)}
        />
      )}
    </div>
    </TopbarSlotContext.Provider>
  );
}
