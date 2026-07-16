import { useEffect, useMemo, useRef, useState } from 'react';
import type { CompareBoard, CompareMetric, MplusSeasonInfo } from '@raid/core';
import { api } from '../api.js';
import type { CompareRoute } from '../format.js';

/**
 * Keystone Compare (docs/SPEC-MPLUS-COMPARE.md §6). Step 7: the structure — pickers, discovery,
 * board load with a sequence guard + AbortController, and every state. The dense per-run rows are
 * step 8; here the loaded board is summarised so the plumbing is verifiable.
 */

interface Props {
  route: CompareRoute;
  /** Mirror the picker selection into the URL (replace: ordinary change; push: a deliberate jump). */
  onRoute: (route: CompareRoute, mode: 'push' | 'replace') => void;
}

type Async<T> = { status: 'idle' } | { status: 'loading' } | { status: 'ready'; data: T } | { status: 'error'; error: string };

/** Default board size. Sent explicitly so the limiter charge matches (see the load effect). */
const BOARD_SIZE = 10;

const errMsg = (e: unknown): string => (e instanceof Error ? e.message : String(e));
/** A caller abort is not a real failure; the guard swallows it. */
const isAbort = (e: unknown): boolean => e instanceof DOMException && e.name === 'AbortError';

export function CompareView({ route, onRoute }: Props) {
  const [season, setSeason] = useState<Async<MplusSeasonInfo>>({ status: 'idle' });
  const [board, setBoard] = useState<Async<CompareBoard>>({ status: 'idle' });

  // The current selection, seeded from the URL and echoed back to it.
  const [dungeon, setDungeon] = useState<number | null>(route.dungeon ?? null);
  const [className, setClassName] = useState<string | null>(route.className ?? null);
  const [specName, setSpecName] = useState<string | null>(route.specName ?? null);
  const [metric, setMetric] = useState<CompareMetric>(route.metric ?? 'dps');

  // Discover the season once. Its own AbortController so a quick unmount cancels it.
  useEffect(() => {
    const ac = new AbortController();
    setSeason({ status: 'loading' });
    api
      .mplusSeason(ac.signal)
      .then((data) => setSeason({ status: 'ready', data }))
      .catch((e) => {
        if (!isAbort(e)) setSeason({ status: 'error', error: errMsg(e) });
      });
    return () => ac.abort();
  }, []);

  const seasonData = season.status === 'ready' ? season.data : null;
  const classes = seasonData?.classes ?? [];
  const specs = useMemo(() => classes.find((c) => c.slug === className)?.specs ?? [], [classes, className]);

  // A monotonic guard: only the latest board load may touch state, and it aborts the previous fetch.
  const seqRef = useRef(0);
  const acRef = useRef<AbortController | null>(null);

  // Load the board whenever a complete selection changes. Stale/superseded loads are dropped.
  useEffect(() => {
    if (dungeon == null || !className || !specName) {
      setBoard({ status: 'idle' });
      return;
    }
    const seq = ++seqRef.current;
    acRef.current?.abort();
    const ac = new AbortController();
    acRef.current = ac;
    setBoard({ status: 'loading' });
    // Send n EXPLICITLY: an omitted n is charged by the per-IP limiter at the worst case (n=25 ->
    // 40 units) while the handler would build only 10, so a couple of picker changes would 429. An
    // explicit 10 makes the charge (25 units) match the board.
    api
      .mplusCompare({ dungeon, className, specName, metric, n: BOARD_SIZE }, ac.signal)
      .then((data) => {
        if (seq === seqRef.current) setBoard({ status: 'ready', data });
      })
      .catch((e) => {
        if (seq === seqRef.current && !isAbort(e)) setBoard({ status: 'error', error: errMsg(e) });
      });
    return () => ac.abort();
  }, [dungeon, className, specName, metric]);

  // Keep the URL a truthful deep link of the current selection.
  useEffect(() => {
    onRoute(
      { dungeon: dungeon ?? undefined, className: className ?? undefined, specName: specName ?? undefined, metric },
      'replace',
    );
    // eslint-disable-next-line react-hooks/exhaustive-deps -- onRoute is stable; echo selection only
  }, [dungeon, className, specName, metric]);

  function pickClass(slug: string) {
    setClassName(slug || null);
    // A class change invalidates the spec unless the new class still has it.
    const nextSpecs = classes.find((c) => c.slug === slug)?.specs ?? [];
    if (!nextSpecs.some((s) => s.name === specName)) setSpecName(null);
  }

  return (
    <div className="compare">
      <header className="compare-head">
        <h1 className="compare-title">Keystone Compare</h1>
        {seasonData && <span className="compare-season">{seasonData.name}</span>}
      </header>

      {season.status === 'loading' && <div className="compare-note">Loading the current season…</div>}
      {season.status === 'error' && (
        <div className="banner error"><span>Could not load the M+ season: {season.error}</span></div>
      )}

      {seasonData && (
        <div className="compare-pickers" role="group" aria-label="Compare selection">
          <label className="compare-field">
            <span className="compare-label">Dungeon</span>
            <select
              value={dungeon ?? ''}
              onChange={(e) => setDungeon(e.target.value ? Number(e.target.value) : null)}
            >
              <option value="">Select…</option>
              {seasonData.dungeons.map((d) => (
                <option key={d.encounterID} value={d.encounterID}>{d.name}</option>
              ))}
            </select>
          </label>

          <label className="compare-field">
            <span className="compare-label">Class</span>
            <select value={className ?? ''} onChange={(e) => pickClass(e.target.value)}>
              <option value="">Select…</option>
              {classes.map((c) => (
                <option key={c.slug} value={c.slug}>{c.name}</option>
              ))}
            </select>
          </label>

          <label className="compare-field">
            <span className="compare-label">Spec</span>
            <select
              value={specName ?? ''}
              onChange={(e) => setSpecName(e.target.value || null)}
              disabled={!className}
            >
              <option value="">Select…</option>
              {specs.map((s) => (
                <option key={s.id} value={s.name}>{s.name}</option>
              ))}
            </select>
          </label>

          {/* Metric is data (dps vs hps throughput), so a plain segmented control, not a pill. */}
          <div className="compare-field">
            <span className="compare-label">Rank by</span>
            <div className="compare-metric" role="group" aria-label="Metric">
              {(['dps', 'hps'] as const).map((m) => (
                <button
                  key={m}
                  type="button"
                  className={metric === m ? 'is-active' : ''}
                  aria-pressed={metric === m}
                  onClick={() => setMetric(m)}
                >
                  {m.toUpperCase()}
                </button>
              ))}
            </div>
          </div>
        </div>
      )}

      {seasonData && (dungeon == null || !className || !specName) && (
        <div className="compare-empty">Pick a dungeon, class, and spec to compare the top parses.</div>
      )}

      {board.status === 'loading' && <div className="compare-note">Building the board…</div>}
      {board.status === 'error' && (
        <div className="banner error"><span>{board.error}</span></div>
      )}

      {board.status === 'ready' && (
        <CompareBoardPlaceholder board={board.data} />
      )}
    </div>
  );
}

/**
 * Step 7 placeholder: proves the board loaded and the scan accounting is honest. The per-run
 * timeline rows (rows = ranked players, aligned at run start, segment bands) are step 8.
 */
function CompareBoardPlaceholder({ board }: { board: CompareBoard }) {
  if (board.entries.length === 0) {
    return (
      <div className="compare-empty">
        No usable rows. {scanSummary(board)}
      </div>
    );
  }
  return (
    <div className="compare-board">
      <ol className="compare-rows">
        {board.entries.map((e) => {
          const r = e.source.kind === 'ranked' ? e.source.ranking : null;
          return (
            <li key={e.rowId} className="compare-row">
              <span className="compare-row-rank">{r ? `#${r.rank}` : 'pin'}</span>
              <span className="compare-row-name">{e.player.name}</span>
              <span className="compare-row-key">+{e.run.keystone.level}</span>
              {r && <span className="compare-row-amount">{Math.round(r.amount).toLocaleString()} {r.metric}</span>}
            </li>
          );
        })}
      </ol>
      <p className="compare-scan">{scanSummary(board)}</p>
    </div>
  );
}

function scanSummary(board: CompareBoard): string {
  const { loaded, skipped, rowsScanned, stoppedBy } = board.scan;
  const parts = [`${loaded} loaded`];
  if (skipped.length) parts.push(`${skipped.length} skipped`);
  parts.push(`scanned ${rowsScanned} ranking rows`);
  if (stoppedBy !== 'satisfied') parts.push(`stopped: ${stoppedBy.replace('_', ' ')}`);
  return parts.join(' · ');
}
