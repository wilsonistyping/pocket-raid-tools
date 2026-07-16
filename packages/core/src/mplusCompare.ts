import type { CharacterRef, CompareEntry, CompareMetric, RankingMeta, SkippedRow } from './types.js';

/**
 * Parsing and identity for the M+ Compare board (docs/SPEC-MPLUS-COMPARE.md §3).
 *
 * FIVE DISTINCT CONTRACTS live here, and conflating any two of them is the trap this feature keeps
 * setting. They are deliberately separate functions:
 *
 *  1. PARSING          raw opaque JSON -> RankingMeta, defensively (`parseRankingPage`).
 *  2. DISPLAY identity what a human reads: name + realm + region (`displayName`).
 *  3. DEDUPE identity  (code, fightID, character) — computed BEFORE fights resolve
 *                      (`dedupeKey`).
 *  4. ROW identity     `${code}:${fightID}:${actorId}` — computed AFTER actor resolution
 *                      (`rowId`, in the server). Close to the dedupe key but NOT the same: one is
 *                      character-based and pre-resolution, the other actor-based and post-.
 *  5. CHARACTER identity for grouping a person's attempts (`characterKey`). Used by telemetry,
 *                      NEVER as a dedupe key: a character's separate attempts are separate rows.
 *
 * The ranking payload is opaque, mutable and untyped. Every read is guarded; a shape change must
 * degrade to a skipped row with a reason, never a crash and never a silently wrong row.
 */

const str = (v: unknown): string | undefined => (typeof v === 'string' && v.length ? v : undefined);
const obj = (v: unknown): Record<string, unknown> | undefined =>
  typeof v === 'object' && v !== null && !Array.isArray(v) ? (v as Record<string, unknown>) : undefined;

// "Finite number" is not validation. A fractional, zero or negative fightID, a key level of -3, or
// negative throughput are all finite, and all impossible: accepting them turns a malformed row into
// a real (paid) report resolution that can only fail. Each field gets the domain it actually has.

/** Identifiers and levels: 1, 2, 3... Rejects 0, negatives, fractions, NaN, Infinity. */
const posInt = (v: unknown): number | undefined =>
  typeof v === 'number' && Number.isInteger(v) && v > 0 ? v : undefined;
/** Throughput: 0 is legitimate (a tank can do no damage); negative is not. */
const nonNegNum = (v: unknown): number | undefined =>
  typeof v === 'number' && Number.isFinite(v) && v >= 0 ? v : undefined;
/** Timestamps and durations: strictly positive, or absent. */
const posNum = (v: unknown): number | undefined =>
  typeof v === 'number' && Number.isFinite(v) && v > 0 ? v : undefined;

/** DISPLAY identity: for humans. Never used to decide whether two rows are the same. */
export function displayName(c: CharacterRef): string {
  return c.server ? `${c.name}-${c.server}${c.region ? ` (${c.region})` : ''}` : c.name;
}

/**
 * CHARACTER identity: one person, across all their attempts. Grouping only (telemetry, UI hints).
 *
 * `null` when the identity is INCOMPLETE (no realm/region). A name alone does not identify a
 * person: cross-realm namesakes are real, so two same-name rows without realms may be two people.
 * Substituting a placeholder would silently merge them.
 *
 * NOT a dedupe key. Deduping on this would delete a character's genuinely separate attempts, which
 * the product decision explicitly keeps.
 *
 * Serialised with JSON.stringify rather than a delimiter: names come from opaque input and can
 * contain any character, so a hand-rolled separator invites collisions and would need escaping
 * rules we have no reason to invent.
 */
export function characterKey(c: CharacterRef): string | null {
  if (!c.server || !c.region) return null;
  return JSON.stringify([c.name, c.server, c.region]);
}

/**
 * DEDUPE identity: the row, not the run.
 *
 * Includes the character because two players of the SELECTED SPEC can be in the same group: they
 * share (code, fightID) and are two legitimate rows. Keying on the run alone would delete one.
 *
 * `null` when the character's identity is incomplete, meaning "do not dedupe this row". The
 * governing rule is that uncertainty must produce a visible duplicate, never deleted data, and a
 * placeholder realm would do the opposite: two unknown-realm namesakes in one run would collide on
 * one key and one would be dropped.
 *
 * Computed pre-resolution, so it is character-based; `rowId` is the post-resolution, actor-based
 * analogue. They agree in practice but are different keys at different stages, and treating them as
 * one implies dedupe can wait for resolution, which would spend quota on rows it then discards.
 */
export function dedupeKey(r: Pick<RankingMeta, 'code' | 'fightID' | 'character'>): string | null {
  const character = characterKey(r.character);
  if (character == null) return null;
  return JSON.stringify([r.code, r.fightID, character]);
}

export interface ParsedRankingPage {
  rows: RankingMeta[];
  skipped: SkippedRow[];
  hasMorePages: boolean;
  /** Rows present on this page, parsed or not. `count` in the payload is the PAGE LENGTH. */
  scanned: number;
}

/**
 * Parse one `characterRankings` page.
 *
 * `rankOffset` is how many rows were scanned before this page: rank is POSITIONAL because named
 * rows carry no `rank` field (only hidden ones do), so it can never be read from the payload.
 */
export function parseRankingPage(
  raw: unknown,
  opts: { rankOffset: number; metric: CompareMetric },
): ParsedRankingPage {
  const env = obj(raw);
  const rankings = Array.isArray(env?.rankings) ? (env!.rankings as unknown[]) : [];
  const rows: RankingMeta[] = [];
  const skipped: SkippedRow[] = [];

  rankings.forEach((entry, i) => {
    const rank = opts.rankOffset + i + 1;
    const row = obj(entry);
    if (!row) {
      skipped.push({ rank, reason: 'unparsable', detail: 'entry is not an object' });
      return;
    }

    // Hidden/anonymous: an explicit flag, plus an `a:`-prefixed code that cannot be fetched. Detect
    // on the FLAG, not on name === 'Anonymous': the name is a display artefact, the flag is data.
    if (row.hidden === true) {
      skipped.push({ rank, reason: 'hidden', detail: 'anonymous ranking' });
      return;
    }

    const report = obj(row.report);
    const code = str(report?.code);
    const fightID = posInt(report?.fightID); // a fight id is 1, 2, 3...; 0/-1/2.5 cannot resolve
    const name = str(row.name);
    const cls = str(row.class);
    const spec = str(row.spec);
    const keyLevel = posInt(row.bracketData) ?? posInt(row.hardModeLevel); // +2 and up
    const amount = nonNegNum(row.amount); // 0 dps is possible; negative is not

    const missing = [
      !code && 'report.code',
      fightID == null && 'report.fightID',
      !name && 'name',
      !cls && 'class',
      !spec && 'spec',
      keyLevel == null && 'bracketData',
      amount == null && 'amount',
    ].filter(Boolean);
    if (missing.length) {
      skipped.push({
        rank,
        code,
        fightID,
        reason: 'unparsable',
        detail: `missing ${missing.join(', ')}`,
      });
      return;
    }

    // A hidden row's code is prefixed `a:` and is not fetchable. Belt and braces: if the flag ever
    // disappears, the code shape still catches it rather than producing a row that cannot resolve.
    if (code!.startsWith('a:')) {
      skipped.push({ rank, code, fightID, reason: 'hidden', detail: 'anonymised report code' });
      return;
    }

    const server = obj(row.server);
    rows.push({
      code: code!,
      fightID: fightID!,
      rank,
      keyLevel: keyLevel!,
      amount: amount!,
      metric: opts.metric,
      character: {
        name: name!,
        server: str(server?.name),
        region: str(server?.region),
        class: cls!,
        spec: spec!,
      },
      // Display only, so absence is tolerated rather than fatal — but a nonsensical value is
      // dropped rather than shown: a run cannot start at 0 or last -5 minutes.
      startTime: posNum(row.startTime),
      durationMs: posNum(row.duration),
    });
  });

  return {
    rows,
    skipped,
    hasMorePages: env?.hasMorePages === true,
    scanned: rankings.length,
  };
}

/** One character with several entries at the SAME key level: unexpected, so it is reported. */
export interface SameBracketObservation {
  character: string;
  keyLevel: number;
  refs: Array<{ code: string; fightID: number; rank: number }>;
}

export interface DedupedRankings {
  /** WCL's order, preserved. Never re-sorted. */
  rows: RankingMeta[];
  /** Exact (code, fightID, character) repeats, dropped. The best-ranked one is kept. */
  dropped: RankingMeta[];
  /**
   * Same character, same bracket, DIFFERENT refs. Both rows are PRESERVED; this is telemetry only.
   *
   * Phase 0 saw zero of these in 300 rows, which is consistent with WCL emitting at most one entry
   * per (character, bracket) — but that is inductive. If it happens, the entries are most plausibly
   * legitimate separate attempts, which the product decision keeps. Collapsing them would silently
   * delete valid data, which is worse than showing a duplicate.
   */
  sameBracket: SameBracketObservation[];
}

/**
 * Dedupe on the full row identity, preserving WCL's order.
 *
 * The ONLY thing collapsed is an exact (code, fightID, character) repeat, i.e. literally the same
 * player's same run listed twice. Everything else survives:
 *  - one character's separate attempts (different runs) => separate rows;
 *  - two same-spec characters in one group (same code+fightID) => separate rows.
 */
export function dedupeRankings(rows: readonly RankingMeta[]): DedupedRankings {
  const seen = new Set<string>();
  const kept: RankingMeta[] = [];
  const dropped: RankingMeta[] = [];

  for (const row of rows) {
    const key = dedupeKey(row);
    // Incomplete identity: keep it. We cannot prove it is the same person as anything else, and
    // guessing would delete a real row. A visible duplicate is the acceptable failure; deletion is
    // not.
    if (key == null) {
      kept.push(row);
      continue;
    }
    if (seen.has(key)) {
      dropped.push(row); // exact repeat; the earlier (better-ranked) one is already kept
      continue;
    }
    seen.add(key);
    kept.push(row);
  }

  // Telemetry pass, over what we KEPT. Grouping is by (character, bracket), which is emphatically
  // not the dedupe key: these rows all stay. Rows we cannot identify are not grouped either, since
  // "two unknown namesakes" is not evidence of anything worth reporting.
  const byCharBracket = new Map<string, RankingMeta[]>();
  for (const row of kept) {
    const character = characterKey(row.character);
    if (character == null) continue;
    const k = JSON.stringify([character, row.keyLevel]);
    byCharBracket.set(k, [...(byCharBracket.get(k) ?? []), row]);
  }
  const sameBracket: SameBracketObservation[] = [];
  for (const group of byCharBracket.values()) {
    const first = group[0];
    if (group.length < 2 || !first) continue;
    sameBracket.push({
      character: displayName(first.character),
      keyLevel: first.keyLevel,
      refs: group.map((r) => ({ code: r.code, fightID: r.fightID, rank: r.rank })),
    });
  }

  return { rows: kept, dropped, sameBracket };
}

/**
 * ROW identity: post-resolution, actor-based. The UI key.
 *
 * Distinct from `dedupeKey`, which is pre-resolution and character-based (§3). Same intent, two
 * stages, two keys.
 */
export function rowId(code: string, fightID: number, actorId: number): string {
  return `${code}:${fightID}:${actorId}`;
}

/**
 * The SECOND dedupe boundary: collapse resolved entries that turned out to be the same row.
 *
 * `dedupeRankings` deliberately PRESERVES candidates whose character it cannot identify, because
 * deleting a real row on a guess is worse than showing a duplicate. That policy is correct, and it
 * has a consequence: two preserved candidates can resolve to the same (code, fightID, actorId) and
 * mint the same `rowId`, i.e. a duplicate UI key.
 *
 * Resolution is exactly what removes the uncertainty. Two rows on the same actor in the same fight
 * ARE the same row, now proven rather than guessed, so here we collapse — keeping the earlier
 * (better WCL-ranked) entry, since callers pass entries in WCL order.
 *
 * Boundary 1 never deletes on a guess; boundary 2 collapses only on proof.
 */
export function dedupeEntries(entries: readonly CompareEntry[]): {
  entries: CompareEntry[];
  dropped: CompareEntry[];
} {
  const seen = new Set<string>();
  const kept: CompareEntry[] = [];
  const dropped: CompareEntry[] = [];
  for (const entry of entries) {
    if (seen.has(entry.rowId)) {
      dropped.push(entry);
      continue;
    }
    seen.add(entry.rowId);
    kept.push(entry);
  }
  return { entries: kept, dropped };
}
