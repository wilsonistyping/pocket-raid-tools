import { useEffect, useMemo, useRef, useState } from 'react';
import type { CompareBoard, CompareEntry, CompareMetric, MplusSeasonInfo } from '@raid/core';
import { api } from '../api.js';
import { fmtAmount, type CompareRoute } from '../format.js';
import { Timeline, type TimelineBand, type TimelineRow } from './Timeline.js';
import { SpellIcon } from './SpellIcon.js';
import { classColor, playerIconSlug } from '../wow.js';

/**
 * Keystone Compare (docs/SPEC-MPLUS-COMPARE.md §6). Step 7: the structure — pickers, discovery,
 * board load, every state. The dense per-run rows are step 8; here the board is summarised.
 *
 * FULLY CONTROLLED: the selection lives in the `route` prop (App owns it and the URL). This view
 * keeps NO copy of it — a copy would drift from back/forward and from a re-click of the nav. Picker
 * changes call `onRoute`, which App applies to both its state and history, re-rendering this view.
 */

interface Props {
  route: CompareRoute;
  onRoute: (route: CompareRoute, mode: 'push' | 'replace') => void;
}

type Async<T> = { status: 'idle' } | { status: 'loading' } | { status: 'ready'; data: T } | { status: 'error'; error: string };

/** Default board size; a URL `n` overrides within [1, 25]. Sent explicitly so the limiter charge
 *  (candidateCap(n)) matches the board the handler builds. */
const DEFAULT_N = 10;
const MAX_N = 25;
/** Trailing debounce before the expensive board fetch. An aborted board can still spend WCL work
 *  already started, so this is quota protection, not just smoothing. */
const LOAD_DEBOUNCE_MS = 350;

const clampN = (n: number | undefined): number => (n != null && n >= 1 && n <= MAX_N ? Math.trunc(n) : DEFAULT_N);
const errMsg = (e: unknown): string => (e instanceof Error ? e.message : String(e));
/** A caller abort is not a real failure; the guard swallows it. */
const isAbort = (e: unknown): boolean => e instanceof DOMException && e.name === 'AbortError';

export function CompareView({ route, onRoute }: Props) {
  const [season, setSeason] = useState<Async<MplusSeasonInfo>>({ status: 'idle' });
  const [board, setBoard] = useState<Async<CompareBoard>>({ status: 'idle' });
  // Retry nonces: bumping one re-runs its effect without touching the selection.
  const [seasonNonce, setSeasonNonce] = useState(0);
  const [boardNonce, setBoardNonce] = useState(0);

  // Selection derived from the route prop (single source of truth). No local copy.
  const dungeon = route.dungeon ?? null;
  const className = route.className ?? null;
  const specName = route.specName ?? null;
  const metric: CompareMetric = route.metric ?? 'dps';
  const n = clampN(route.n);
  const complete = dungeon != null && !!className && !!specName;

  // Discover the season (retryable).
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
  }, [seasonNonce]);

  const seasonData = season.status === 'ready' ? season.data : null;
  const classes = seasonData?.classes ?? [];
  const specs = useMemo(() => classes.find((c) => c.slug === className)?.specs ?? [], [classes, className]);

  // One monotonic guard for the board. Incrementing it invalidates any in-flight OR pending-debounce
  // load, so a complete → incomplete transition cannot let a late response restore a stale board.
  const seqRef = useRef(0);
  const acRef = useRef<AbortController | null>(null);

  useEffect(() => {
    // Every selection change invalidates the previous load FIRST — before the completeness test —
    // so an incomplete selection actively supersedes a pending complete one.
    const seq = ++seqRef.current;
    acRef.current?.abort();
    acRef.current = null;

    if (!complete) {
      setBoard({ status: 'idle' });
      return;
    }

    setBoard({ status: 'loading' });
    // Debounce the fetch; a rapid picker change cancels this timer before it spends anything.
    const timer = setTimeout(() => {
      const ac = new AbortController();
      acRef.current = ac;
      api
        .mplusCompare({ dungeon: dungeon!, className: className!, specName: specName!, metric, n }, ac.signal)
        .then((data) => {
          if (seq === seqRef.current) setBoard({ status: 'ready', data });
        })
        .catch((e) => {
          if (seq === seqRef.current && !isAbort(e)) setBoard({ status: 'error', error: errMsg(e) });
        });
    }, LOAD_DEBOUNCE_MS);

    return () => {
      clearTimeout(timer);
      acRef.current?.abort();
    };
  }, [dungeon, className, specName, metric, n, boardNonce]);

  /** Echo a selection change into the route (App updates its state + history). */
  const set = (patch: Partial<CompareRoute>) => onRoute({ ...route, ...patch }, 'replace');

  function pickClass(slug: string) {
    const nextSpecs = classes.find((c) => c.slug === slug)?.specs ?? [];
    // A class change invalidates the spec unless the new class still has it.
    const keepSpec = nextSpecs.some((s) => s.name === specName) ? specName ?? undefined : undefined;
    set({ className: slug || undefined, specName: keepSpec });
  }

  return (
    <div className="compare">
      <header className="compare-head">
        <h1 className="compare-title">Keystone Compare</h1>
        {seasonData && <span className="compare-season">{seasonData.name}</span>}
      </header>

      {season.status === 'loading' && <div className="compare-note">Loading the current season…</div>}
      {season.status === 'error' && (
        <div className="banner error">
          <span>Could not load the M+ season: {season.error}</span>
          <button type="button" className="banner-action" onClick={() => setSeasonNonce((v) => v + 1)}>
            Try again
          </button>
        </div>
      )}

      {seasonData && (
        <div className="compare-pickers" role="group" aria-label="Compare selection">
          <label className="compare-field">
            <span className="compare-label">Dungeon</span>
            <select value={dungeon ?? ''} onChange={(e) => set({ dungeon: e.target.value ? Number(e.target.value) : undefined })}>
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
            <select value={specName ?? ''} onChange={(e) => set({ specName: e.target.value || undefined })} disabled={!className}>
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
                  onClick={() => set({ metric: m })}
                >
                  {m.toUpperCase()}
                </button>
              ))}
            </div>
          </div>
        </div>
      )}

      {seasonData && !complete && (
        <div className="compare-empty">Pick a dungeon, class, and spec to compare the top parses.</div>
      )}

      {board.status === 'loading' && <div className="compare-note">Building the board…</div>}
      {board.status === 'error' && (
        <div className="banner error">
          <span>{board.error}</span>
          <button type="button" className="banner-action" onClick={() => setBoardNonce((v) => v + 1)}>
            Try again
          </button>
        </div>
      )}

      {board.status === 'ready' && <CompareBoardRows board={board.data} />}
    </div>
  );
}

/** Boss segment = the phase-green data wash; a trash pack = neutral grayscale. Each run keeps its
 *  OWN bands (different pull times), since rows align at run start with no cross-run snapping (§6). */
function runBands(entry: CompareEntry): TimelineBand[] {
  return entry.run.segments.map((s) => ({ key: s.id, name: s.name, startMs: s.startMs, endMs: s.endMs, trash: !s.boss }));
}

/**
 * The board (SPEC-MPLUS-COMPARE §6): rows = ranked players, one per run, ALIGNED AT RUN START
 * (startMs 0), each with its own per-pull segment bands, that player's tracked casts, and death
 * markers. Reuses the shared Timeline substrate. The pinned own-run (step 9) sorts to the top with
 * an accent; the lane/category filter is the next sub-step.
 */
function CompareBoardRows({ board }: { board: CompareBoard }) {
  const rows: TimelineRow[] = useMemo(() => {
    const ordered = [...board.entries].sort(
      (a, b) => rankSort(a) - rankSort(b), // pinned first, then WCL rank order (server already sorts)
    );
    return ordered.map((e) => {
      const p = e.player;
      const r = e.source.kind === 'ranked' ? e.source.ranking : null;
      return {
        id: e.rowId,
        labelMain: (
          <span className="row-player">
            <SpellIcon slug={playerIconSlug(p.class, p.spec)} size={16} title={p.class} fallbackColor={classColor(p.class)} />
            <span style={{ color: classColor(p.class) }}>{p.name}</span>
          </span>
        ),
        labelSub: (
          <span className="compare-row-meta">
            {r ? `#${r.rank}` : 'pin'} · +{e.run.keystone.level}
            {r ? ` · ${fmtAmount(r.amount)}` : ''}
          </span>
        ),
        durationMs: e.run.durationMs,
        startMs: 0, // run-start aligned
        uses: p.uses,
        deaths: p.deaths,
        bands: runBands(e),
        accent: e.source.kind === 'pinned' ? 'var(--accent)' : undefined,
      };
    });
  }, [board]);

  if (rows.length === 0) return <div className="compare-empty">No usable rows. {scanSummary(board)}</div>;

  const maxMs = Math.max(1, ...board.entries.map((e) => e.run.durationMs));
  return (
    <div className="compare-board">
      <Timeline rows={rows} maxMs={maxMs} emptyLabel="no tracked casts" />
      <p className="compare-scan">{scanSummary(board)}</p>
    </div>
  );
}

/** Pinned own-runs sort above ranked rows; within each group the server order (WCL rank) holds. */
function rankSort(e: CompareEntry): number {
  return e.source.kind === 'pinned' ? -1 : e.source.ranking.rank;
}

function scanSummary(board: CompareBoard): string {
  const { loaded, skipped, rowsScanned, stoppedBy } = board.scan;
  const parts = [`${loaded} loaded`];
  if (skipped.length) parts.push(`${skipped.length} skipped`);
  parts.push(`scanned ${rowsScanned} ranking rows`);
  if (stoppedBy !== 'satisfied') parts.push(`stopped: ${stoppedBy.replace('_', ' ')}`);
  return parts.join(' · ');
}
