import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import type { WclEvent } from '@raid/core';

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
export const singleVictim = load<{ fight: { id: number; startTime: number; endTime: number }; rows: WclEvent[] }>(
  'bump-single-victim.json',
);

/**
 * Answer a ReviewEvents call the way WCL does: rows of the requested fight inside [start, end],
 * at most `pages.index` (filtered) or `pages.window` (unfiltered) rows per page, default 10,000,
 * with `nextPageTimestamp` set when more remain. A non-null filter gets the pre-filtered index
 * rows; a null filter gets the (trimmed) unfiltered window rows.
 */
export function serveReviewEvents(
  variables: Record<string, unknown>,
  pages: { index?: number; window?: number } = {},
): { reportData: { report: { events: { data: WclEvent[]; nextPageTimestamp: number | null } } } } {
  const fightId = (variables.fightIDs as number[])[0]!;
  const start = variables.start as number;
  const end = variables.end as number;
  const isWindow = variables.filter == null;
  const source = isWindow ? windowF7 : (indexRows[String(fightId)] ?? []);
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
