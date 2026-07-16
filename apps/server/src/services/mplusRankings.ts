import { parseRankingPage, dedupeRankings } from '@raid/core';
import type { CompareMetric, RankingMeta, SkippedRow, SameBracketObservation } from '@raid/core';
import { wclRequest } from '../wcl/client.js';
import { BoardStopError } from '../wcl/boardContext.js';
import { DUNGEON_RANKINGS_QUERY } from '../wcl/queries.js';

/**
 * Dungeon leaderboard fetching (docs/SPEC-MPLUS-COMPARE.md §3).
 *
 * Rankings are MUTABLE (new runs land continuously) and the season rolls over, so they carry a TTL.
 * Caching them the way finished-report data is cached would serve a permanently frozen leaderboard.
 */
const RANKINGS_TTL_MS = 10 * 60 * 1000;

/** WCL's page size. Only used to offset rank across pages; never treated as a leaderboard total. */
const PAGE_SIZE = 100;

export interface RankingQuery {
  encounterID: number;
  /** Space-less WCL token, e.g. DemonHunter. */
  className: string;
  specName: string;
  metric: CompareMetric;
  /** The season zone's own difficulty value, not a hardcoded constant. */
  difficultyId: number;
}

/** Why the leaderboard walk ended, so the board can report `row_cap` vs `exhausted` honestly. */
export type RankingStopReason = 'satisfied' | 'exhausted' | 'row_cap' | 'board_stop';

export interface RankingScan {
  rows: RankingMeta[];
  skipped: SkippedRow[];
  /** Rows WCL listed, parsed or not. */
  rowsScanned: number;
  pagesFetched: number;
  hasMorePages: boolean;
  /** Unexpected same-character/same-bracket pairs. Both rows are KEPT; this is telemetry. */
  sameBracket: SameBracketObservation[];
  stopReason: RankingStopReason;
}

interface RankingsResult {
  worldData: { encounter: { id: number; name: string; characterRankings: unknown } | null };
}

/** Fetch one page. The payload is opaque JSON; @raid/core's parser treats it as hostile. */
export async function fetchRankingPage(
  q: RankingQuery,
  page: number,
  opts: { fresh?: boolean } = {},
): Promise<ReturnType<typeof parseRankingPage>> {
  const res = await wclRequest<RankingsResult>(
    DUNGEON_RANKINGS_QUERY,
    {
      encounterID: q.encounterID,
      className: q.className,
      specName: q.specName,
      metric: q.metric,
      difficulty: q.difficultyId,
      page,
    },
    { ttlMs: RANKINGS_TTL_MS, refresh: opts.fresh },
  );
  return parseRankingPage(res.worldData.encounter?.characterRankings, {
    rankOffset: (page - 1) * PAGE_SIZE,
    metric: q.metric,
  });
}

/**
 * Walk pages until `want` usable candidates exist or a bound stops us.
 *
 * Candidates, not rows: a candidate still has to resolve (its report may be private or archived),
 * so the scan loop backfills further. This only bounds the LEADERBOARD walk.
 *
 * Deliberately does NOT re-sort: WCL's order is bracket-aware (key level first, throughput within a
 * level) and is the product's chosen order.
 */
export async function scanRankings(
  q: RankingQuery,
  opts: {
    want: number;
    /** Hard ceiling on ranking rows walked, so a spec with few public logs cannot page forever. */
    maxRowsScanned: number;
    fresh?: boolean;
  },
): Promise<RankingScan> {
  const rows: RankingMeta[] = [];
  const skipped: SkippedRow[] = [];
  let rowsScanned = 0;
  let pagesFetched = 0;
  let hasMorePages = false;
  let stopReason: RankingStopReason = 'exhausted';

  try {
    for (let page = 1; ; page++) {
      // Each page fetch is reserved and cancellation-checked by the board gate inside wclRequest
      // (docs/SPEC-MPLUS-COMPARE.md §5). A page the board cannot afford throws BoardStopError, which
      // we catch below WITHOUT losing the pages already collected.
      const parsed = await fetchRankingPage(q, page, { fresh: opts.fresh });
      pagesFetched++;
      rowsScanned += parsed.scanned;
      rows.push(...parsed.rows);
      skipped.push(...parsed.skipped);
      hasMorePages = parsed.hasMorePages;

      if (parsed.scanned === 0 || !parsed.hasMorePages) {
        stopReason = 'exhausted';
        break;
      }
      // Test the DEDUPED count against want, not the raw one: a first page full of exact duplicates
      // collapses below want, and another page IS available, so satisfaction must be judged after
      // deduping or the board comes back short.
      if (dedupeRankings(rows).rows.length >= opts.want) {
        stopReason = 'satisfied';
        break;
      }
      if (rowsScanned >= opts.maxRowsScanned) {
        stopReason = 'row_cap';
        break;
      }
    }
  } catch (err) {
    // The board gate stopped us (abort/deadline/cost cap). Keep the pages we already have; the board
    // reads the precise cause from the gate. Any other error propagates.
    if (err instanceof BoardStopError) stopReason = 'board_stop';
    else throw err;
  }

  // Dedupe across the WHOLE scan, not per page: an exact repeat can straddle a page boundary.
  const deduped = dedupeRankings(rows);

  return {
    rows: deduped.rows,
    skipped,
    rowsScanned,
    pagesFetched,
    hasMorePages,
    sameBracket: deduped.sameBracket,
    stopReason,
  };
}
