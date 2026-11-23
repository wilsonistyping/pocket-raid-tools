import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { ULATEK_REVIEW } from '@raid/core';
import type { WclEvent } from '@raid/core';
import { reviewIndexFilter, stageTwoFilter } from '../../src/services/review.js';

/**
 * Loaders and a WCL stand-in for the Ula'tek review fixtures (`../fixtures/wcl/ulatek/`, see the
 * fixtures README for what each file keeps and drops). Not a test file: vitest only runs
 * `*.test.ts`.
 */

const dir = fileURLToPath(new URL('../fixtures/wcl/ulatek/', import.meta.url));
const load = <T>(name: string): T => JSON.parse(readFileSync(`${dir}${name}`, 'utf8')) as T;

export const CODE = 'FIXTURECODE10';
export const ENCOUNTER = 3492;
export const MYTHIC = 5;

export interface FixtureFight {
  id: number;
  encounterID: number;
  startTime: number;
  endTime: number;
  friendlyPlayers: number[];
  phaseTransitions: Array<{ id: number; startTime: number }>;
  [k: string]: unknown;
}
export interface FixtureReport {
  code: string;
  fights: FixtureFight[];
  masterData: { actors: Array<{ id: number; name: string; type: string; gameID?: number }> };
  [k: string]: unknown;
}

/** A fresh copy each call, so a test may cut a pull short without leaking into the next. */
export const loadReport = (): FixtureReport => load<FixtureReport>('report.json');
export const indexRows = load<Record<string, WclEvent[]>>('index-rows.json');
export const windowF7 = load<WclEvent[]>('window-f7-waves.json');
export const bumpWindows = load<Record<string, WclEvent[]>>('window-bumps.json');
/** Unfiltered window rows per pull: the waves window of pull 7, the bump windows of pulls 2 and 5. */
const windowRows: Record<string, WclEvent[]> = { ...bumpWindows, '7': windowF7 };
/** The Stage Two filtered rows of pull 7 (a thinned slice, see the README). */
export const stageTwoF7 = load<WclEvent[]>('stage-two-f7.json');
const STAGE_TWO_FILTER = stageTwoFilter(ULATEK_REVIEW, ['Blightscale Spawn']);
export const singleVictim = load<{ fight: { id: number; startTime: number; endTime: number }; rows: WclEvent[] }>(
  'bump-single-victim.json',
);

/**
 * Answer a ReviewEvents call the way WCL does: rows of the requested fight inside [start, end],
 * at most `pages.index` (filtered) or `pages.window` (unfiltered) rows per page, default 10,000,
 * with `nextPageTimestamp` set when more remain. Dispatch is on the exact filter text: the index
 * filter gets the pre-filtered index rows, the Stage Two filter the Stage Two slice, a null filter
 * the (trimmed) unfiltered window rows, and anything else throws, so a new query shape cannot be answered with the wrong rows.
 */
export function serveReviewEvents(
  variables: Record<string, unknown>,
  pages: { index?: number; window?: number } = {},
): { reportData: { report: { events: { data: WclEvent[]; nextPageTimestamp: number | null } } } } {
  const fightId = (variables.fightIDs as number[])[0]!;
  const start = variables.start as number;
  const end = variables.end as number;
  const isWindow = variables.filter == null;
  let sources: Record<string, WclEvent[]>;
  if (isWindow) sources = windowRows;
  else if (variables.filter === reviewIndexFilter(ULATEK_REVIEW)) sources = indexRows;
  else if (variables.filter === STAGE_TWO_FILTER) sources = { '7': stageTwoF7 };
  else throw new Error(`fixture stand-in: unknown filter ${String(variables.filter)}`);
  const source = sources[String(fightId)] ?? [];
  const pageSize = (isWindow ? pages.window : pages.index) ?? 10_000;
  const rows = source.filter((e) => e.fight === fightId && e.timestamp >= start && e.timestamp <= end);
  if (rows.length <= pageSize) return wrap(rows, null);
  const next = rows[pageSize]!.timestamp;
  return wrap(
    rows.filter((e) => e.timestamp < next),
    next,
  );
}

const wrap = (data: WclEvent[], nextPageTimestamp: number | null) => ({
  reportData: { report: { events: { data, nextPageTimestamp } } },
});
