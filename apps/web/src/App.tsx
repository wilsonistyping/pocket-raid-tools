import { useEffect, useRef, useState } from 'react';
import type { ReportMeta } from '@raid/core';
import { api } from './api.js';
import { EncounterView } from './components/EncounterView.js';
import { FaqFooter } from './components/FaqFooter.js';
import { parseReportCode } from './format.js';

/** A real public progression report (Midnight Falls Mythic) — the default view on first load. */
const DEFAULT_REPORT = 'tHWrbwRdF68JxNLG';

function errMsg(e: unknown): string {
  return e instanceof Error ? e.message : String(e);
}

export function App() {
  const [reportCode, setReportCode] = useState(DEFAULT_REPORT);
  const [report, setReport] = useState<ReportMeta | null>(null);
  const [selectedEncounterId, setSelectedEncounterId] = useState<number | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  async function loadReport(input: string) {
    const code = parseReportCode(input);
    if (!code) return;
    // Collapse a pasted full WCL URL back to its bare code in the field.
    if (code !== reportCode) setReportCode(code);
    setLoading(true);
    setError(null);
    setReport(null);
    setSelectedEncounterId(null);
    try {
      const meta = await api.report(code);
      setReport(meta);
      // Default to the most-pulled encounter — the boss being progressed.
      const enc = [...meta.encounters].sort((a, b) => b.pulls.length - a.pulls.length)[0];
      if (!enc) {
        setError('This report has no boss encounters.');
        return;
      }
      setSelectedEncounterId(enc.encounterID);
    } catch (e) {
      setError(errMsg(e));
      setReport(null);
    } finally {
      setLoading(false);
    }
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

  return (
    <div className="app">
      <header className="topbar">
        <div className="brand">
          <span className="brand-mark">◢◤</span>
          <span className="brand-name">
            <span className="brand-pocket">pocket</span> raid tools
          </span>
        </div>
        <form className="report-form" onSubmit={onSubmitReport}>
          <input
            value={reportCode}
            onChange={(e) => setReportCode(e.target.value)}
            placeholder="WCL report code or URL"
            spellCheck={false}
          />
          <button type="submit">Load</button>
        </form>
      </header>

      {error && <div className="banner error">{error}</div>}

      {report && selectedEncounterId != null ? (
        <EncounterView
          key={selectedEncounterId}
          report={report}
          encounterID={selectedEncounterId}
          onSelectEncounter={setSelectedEncounterId}
        />
      ) : (
        !error && <div className="banner">{loading ? 'Loading…' : 'Paste a WCL report code to begin.'}</div>
      )}

      <FaqFooter />
    </div>
  );
}
