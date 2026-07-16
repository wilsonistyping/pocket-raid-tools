import { rowId, MYTHIC_PLUS_DIFFICULTY } from '@raid/core';
import type {
  CompareBoard,
  CompareEntry,
  CompareMetric,
  CompareRunMeta,
  CharacterRef,
  RankingMeta,
  SameBracketObservation,
  ScanStop,
  SkippedReason,
  SkippedRow,
  ReportMeta,
  Actor,
  Fight,
} from '@raid/core';
import { PLAYER_DETAILS_QUERY } from '../wcl/queries.js';
import { wclRequest } from '../wcl/client.js';
import { BoardGate, BoardStopError, runInBoard, runInCandidate } from '../wcl/boardContext.js';
import { getReportMeta } from './report.js';
import { buildCooldowns } from './cooldowns.js';
import { getSeason, resolveSelection } from './mplusSeason.js';
import type { MplusSeason } from './mplusSeason.js';
import { scanRankings, fetchRankingPage } from './mplusRankings.js';
import { dedupeRankings } from '@raid/core';

/**
 * The M+ Compare board (docs/SPEC-MPLUS-COMPARE.md §5).
 *
 * The server owns the scan: the client never names reports. Everything here is bounded, and every
 * bound reports itself, because a silently truncated board is a lie.
 */

// ---- Bounds (spec §5) -------------------------------------------------------

export const MAX_N = 25;
/** A ranking-row walk ceiling, so a spec with few public logs cannot page forever. */
const MAX_ROWS_SCANNED = 300;
/** Predicted WCL points a single board may spend. Enforced by RESERVING before every request. */
const MAX_BOARD_POINTS = 150;
/** Under the web client's 60s abort, so a slow board returns partial rather than dying. */
const BOARD_DEADLINE_MS = 25_000;
const CANDIDATE_TIMEOUT_MS = 10_000;
/**
 * Per-board fan-out. The process-global semaphore (wcl/upstream.ts) is what actually bounds
 * upstream concurrency; this only stops one board from queueing its whole candidate list at once.
 */
const CONCURRENCY = 4;

/**
 * Candidates a board may RESOLVE, derived from n rather than fixed.
 *
 * Fixed would make weight(n) constant, so n=1 and n=25 would cost the same permit. Backfill still
 * amplifies (skips consume candidates), so the multiplier gives room to backfill without letting a
 * small request authorise a large scan.
 */
export const candidateCap = (n: number) => Math.min(40, 2 * n + 5);

// Cost is no longer accounted here candidate-by-candidate. Every real fetch — season, classes,
// ranking pages, report metadata, event pages, the ambiguity fallback — passes through the board
// gate inside wclRequest (wcl/boardContext.ts), which reserves points at the true boundary and
// charges a shared report exactly once. See docs/SPEC-MPLUS-COMPARE.md §5.

export interface CompareRequest {
  dungeon: number;
  className: string;
  specName: string;
  metric: CompareMetric;
  n: number;
  /** Stops SCHEDULING (and awaiting). Never reaches a flight, a permit or a socket (spec §5). */
  signal?: AbortSignal;
  fresh?: boolean;
  now?: () => number;
  /** Per-candidate deadline; injectable so a test can drive the orphan-scheduling contract fast. */
  candidateTimeoutMs?: number;
  /** Whole-board deadline; injectable so a test can drive the deadline await-race fast. */
  deadlineMs?: number;
}

// ---- Actor resolution -------------------------------------------------------

type Resolution =
  | { kind: 'ok'; actorId: number }
  | { kind: 'ambiguous'; ids: number[] }
  | { kind: 'none' };

/**
 * Fast path: `friendlyPlayers` ∩ `masterData.actors`, matched on name + class.
 *
 * Both come from REPORT_QUERY, which we fetch anyway, so a unique match costs nothing extra. Class
 * is part of the match because a name alone is not an identity.
 */
export function resolveActorFast(
  actors: readonly Actor[],
  fight: Fight,
  character: CharacterRef,
): Resolution {
  const friendly = new Set(fight.friendlyPlayers ?? []);
  const matches = actors.filter(
    (a) =>
      a.type === 'Player' &&
      friendly.has(a.id) &&
      a.name === character.name &&
      a.subType === character.class,
  );
  if (matches.length === 1) return { kind: 'ok', actorId: matches[0]!.id };
  if (matches.length > 1) return { kind: 'ambiguous', ids: matches.map((a) => a.id) };
  return { kind: 'none' };
}

interface PlayerDetailsResult {
  reportData: {
    report: {
      playerDetails: {
        data: {
          playerDetails: Record<
            string,
            Array<{ id: number; name: string; server?: string; region?: string; icon?: string }>
          >;
        };
      };
    } | null;
  };
}

/**
 * Ambiguity fallback: fight-scoped `playerDetails` for server/region.
 *
 * `masterData.actors` carries no server field, and cross-realm characters can share a name, so
 * name+class is not a complete identity contract. Only paid for when the fast path is not unique
 * (live data: 234/234 names unique, so this is rare).
 */
async function resolveActorViaPlayerDetails(
  code: string,
  fightID: number,
  character: CharacterRef,
  candidateIds: number[],
  fresh: boolean,
): Promise<Resolution> {
  const res = await wclRequest<PlayerDetailsResult>(
    PLAYER_DETAILS_QUERY,
    { code, fightIDs: [fightID] },
    { refresh: fresh },
  );
  const buckets = res.reportData.report?.playerDetails?.data?.playerDetails ?? {};
  const all = Object.values(buckets).flat() as Array<{ id: number; name: string; server?: string; region?: string; icon?: string }>;
  const ids = new Set(candidateIds);
  const matches = all.filter(
    (p) =>
      ids.has(p.id) &&
      p.name === character.name &&
      // CLASS must match too, and it must be VERIFIABLE. A zero fast-path match searches the whole
      // roster, so name+realm alone could bind a same-named player of another class. The icon's
      // class part is the check; fail closed if it is absent.
      fromIcon(p.icon).class === character.class &&
      (character.server == null || p.server === character.server) &&
      (character.region == null || p.region === character.region),
  );
  return matches.length === 1 ? { kind: 'ok', actorId: matches[0]!.id } : { kind: 'none' };
}

// ---- Row building -----------------------------------------------------------

function classify(err: unknown): { reason: SkippedReason; detail: string } {
  const msg = err instanceof Error ? err.message : String(err);
  if (/archiv/i.test(msg)) return { reason: 'archived', detail: msg };
  if (/not found or not accessible/i.test(msg)) return { reason: 'private', detail: msg };
  if (/timed out|timeout/i.test(msg)) return { reason: 'timeout', detail: msg };
  return { reason: 'fetch_failed', detail: msg };
}

const withTimeout = <T>(p: Promise<T>, ms: number, label: string): Promise<T> =>
  Promise.race([
    p,
    new Promise<never>((_, reject) =>
      setTimeout(() => reject(new Error(`${label} timed out after ${ms}ms`)), ms).unref?.(),
    ),
  ]);

function runMetaOf(meta: ReportMeta, fight: Fight, dungeon: { encounterID: number; name: string }, code: string): CompareRunMeta {
  return {
    code,
    fightID: fight.id,
    dungeon,
    keystone: { level: fight.keystoneLevel ?? 0, affixes: [], result: 'depleted' },
    segments: [],
    durationMs: fight.endTime - fight.startTime,
  };
}

/**
 * Resolve one ranked candidate into a board row.
 *
 * Takes the NON-hydrating metadata path: a row needs the report's structure, not player scope. The
 * ranking already supplies class and spec, so hydrating would pay ~2 points per cold report for
 * data the row never reads.
 */
export async function buildRankedRow(
  ranked: RankingMeta,
  dungeon: { encounterID: number; name: string },
  difficultyId: number,
  opts: { fresh?: boolean } = {},
): Promise<{ ok: true; entry: CompareEntry } | { ok: false; reason: SkippedReason; detail: string }> {
  const { code, fightID } = ranked;
  // Candidate-timeout enforcement lives in wclRequest (via runInCandidate's ALS scope), so it
  // catches EVERY nested fetch — the report's affix join, each event page — not just the stage
  // boundaries a checkpoint here could see.
  const meta = await getReportMeta(code, { hydratePlayerScope: false, fresh: opts.fresh });

  const encounter = meta.encounters.find((e) => e.encounterID === dungeon.encounterID);
  const fight = encounter?.pulls.find((f) => f.id === fightID);
  if (!encounter || !fight) {
    return { ok: false, reason: 'fetch_failed', detail: `fight ${fightID} is not a run of ${dungeon.name} in ${code}` };
  }
  // Validate against the SELECTED SEASON's difficulty, not the global constant: a zone with a
  // different difficulty would otherwise validate against the wrong value (spec §3).
  if (fight.difficulty !== difficultyId) {
    return { ok: false, reason: 'fetch_failed', detail: `fight ${fightID} in ${code} is not a keystone run` };
  }

  let resolution = resolveActorFast(meta.actors, fight, ranked.character);
  // Fall back whenever the fast path is not a UNIQUE match, i.e. ambiguous OR none: masterData may
  // name a character differently than the ranking, so a zero-match can still resolve via fight-scoped
  // playerDetails on name + CLASS + server/region (spec §3). Ambiguity narrows to its candidates; a
  // zero-match considers the whole fight roster, so the class check matters most there.
  if (resolution.kind !== 'ok') {
    const candidates = resolution.kind === 'ambiguous' ? resolution.ids : (fight.friendlyPlayers ?? []);
    resolution = await resolveActorViaPlayerDetails(code, fightID, ranked.character, candidates, opts.fresh ?? false);
  }
  if (resolution.kind !== 'ok') {
    return { ok: false, reason: 'no_actor', detail: `cannot resolve ${ranked.character.name} in ${code}:${fightID}` };
  }

  const timeline = await buildCooldowns(code, meta, encounter, {
    fightIDs: [fightID],
    sourceActorId: resolution.actorId,
    includeEnemies: false, // no enemy row on the board
    includeDeaths: true,
    includeRoles: false, // single-spec board; the ranking already says what they are
    fresh: opts.fresh,
  });

  const pull = timeline.pulls[0];
  const player = pull?.players[0];
  if (!pull || !player) {
    return { ok: false, reason: 'fetch_failed', detail: `no timeline for ${code}:${fightID}` };
  }

  return {
    ok: true,
    entry: {
      rowId: rowId(code, fightID, resolution.actorId),
      source: { kind: 'ranked', ranking: ranked },
      run: {
        ...runMetaOf(meta, fight, dungeon, code),
        keystone: pull.keystone ?? runMetaOf(meta, fight, dungeon, code).keystone,
        segments: pull.segments ?? [],
        durationMs: pull.durationMs,
      },
      player,
    },
  };
}

/**
 * The rankings endpoint (spec §5): parsed, deduped leaderboard rows for a dungeon+spec, WITHOUT
 * resolving any report. Lightweight — one page unless `page` is given — and does not spend the
 * board budget, so it is not run inside a board gate.
 */
export async function getRankings(
  req: { dungeon: number; className: string; specName: string; metric: CompareMetric; page?: number },
): Promise<{ rows: RankingMeta[]; skipped: SkippedRow[]; hasMorePages: boolean; season: { zoneId: number; name: string; difficultyId: number } }> {
  const season = await getSeason();
  const sel = resolveSelection(season, req);
  const parsed = await fetchRankingPage(
    { encounterID: sel.dungeon.encounterID, className: sel.className, specName: sel.specName, metric: req.metric, difficultyId: season.difficultyId },
    req.page && req.page > 0 ? req.page : 1,
  );
  const deduped = dedupeRankings(parsed.rows);
  return {
    rows: deduped.rows,
    skipped: parsed.skipped,
    hasMorePages: parsed.hasMorePages,
    season: { zoneId: season.zoneId, name: season.name, difficultyId: season.difficultyId },
  };
}

// ---- The board --------------------------------------------------------------

/** Same-character/same-bracket pairs are unexpected; emit them so a real occurrence is visible. */
function emitSameBracketTelemetry(sel: { className: string; specName: string }, obs: SameBracketObservation[]): void {
  for (const o of obs) {
    console.warn(
      `[mplus-compare] same-bracket observation (${sel.className}/${sel.specName}): ` +
        `${o.character} at +${o.keyLevel} appears in ${o.refs.length} refs ` +
        `[${o.refs.map((r) => `${r.code}:${r.fightID}#${r.rank}`).join(', ')}]. ` +
        `Both rows are KEPT; this is inductive-limit telemetry (spec §3).`,
    );
  }
}

export async function buildCompareBoard(req: CompareRequest): Promise<CompareBoard> {
  const now = req.now ?? (() => Date.now());
  const n = Math.min(Math.max(Math.trunc(req.n), 1), MAX_N);
  const cap = candidateCap(n);
  const candidateTimeoutMs = req.candidateTimeoutMs ?? CANDIDATE_TIMEOUT_MS;
  const deadlineMs = req.deadlineMs ?? BOARD_DEADLINE_MS;
  const gate = new BoardGate(MAX_BOARD_POINTS, now() + deadlineMs, req.signal, now, deadlineMs);

  // Everything runs inside the board context, so every fetch (season, classes, ranking pages,
  // report metadata, event pages, the ambiguity fallback) is reserved and cancellation-checked at
  // wclRequest. A hard stop anywhere throws BoardStopError; we catch it and finalise with whatever
  // was collected, which is why a pre-aborted board issues zero calls yet still returns.
  return runInBoard(gate, async () => {
    let season: MplusSeason | undefined;
    let sel: ReturnType<typeof resolveSelection> | undefined;
    let scan: Awaited<ReturnType<typeof scanRankings>> | undefined;
    const skipped: SkippedRow[] = [];
    // Keyed by rowId, so a duplicate resolution does NOT count toward n and the loop keeps
    // backfilling. This is the second dedupe boundary, participating IN collection rather than
    // slicing after it (spec §3).
    const byRow = new Map<string, { rank: number; entry: CompareEntry }>();
    let candidatesResolved = 0;
    let hitCandidateCap = false;

    try {
      season = await getSeason({ fresh: req.fresh });
      sel = resolveSelection(season, req);

      scan = await scanRankings(
        {
          encounterID: sel.dungeon.encounterID,
          className: sel.className,
          specName: sel.specName,
          metric: req.metric,
          difficultyId: season.difficultyId,
        },
        { want: cap, maxRowsScanned: MAX_ROWS_SCANNED, fresh: req.fresh },
      );
      skipped.push(...scan.skipped);
      if (scan.sameBracket.length) emitSameBracketTelemetry(sel, scan.sameBracket);

      const rows = scan.rows;
      const dungeon = sel.dungeon;
      const difficultyId = season.difficultyId;
      let cursor = 0;

      const worker = async (): Promise<void> => {
        for (;;) {
          if (byRow.size >= n) return; // satisfied
          // ANY hard stop (abort, deadline OR a cost cap another worker hit) halts new scheduling.
          if (gate.stopped()) return;
          if (candidatesResolved >= cap) {
            hitCandidateCap = true;
            return;
          }
          const ranked = rows[cursor++];
          if (!ranked) return; // leaderboard exhausted; nothing left to backfill with
          candidatesResolved++;

          // A per-candidate deadline. On timeout its signal aborts, so buildRankedRow stops
          // scheduling NEW fetches for this candidate (the one already in flight completes and
          // caches). Without this, a timed-out orphan could resume and spend points after the board
          // had already reported.
          const ac = new AbortController();
          const timer = setTimeout(() => ac.abort(), candidateTimeoutMs);
          try {
            // runInCandidate scopes ac.signal so wclRequest sees it at every nested fetch. withTimeout
            // still rejects the caller promptly; the orphan then schedules no further fetches.
            const built = await withTimeout(
              runInCandidate(ac.signal, () => buildRankedRow(ranked, dungeon, difficultyId, { fresh: req.fresh })),
              candidateTimeoutMs,
              `${ranked.code}:${ranked.fightID}`,
            );
            if (built.ok) {
              // Keep the BETTER-ranked entry for a rowId: workers finish out of order, so the first
              // to COMPLETE is not necessarily rank-lower. A duplicate does not grow the count, so
              // backfill continues.
              const existing = byRow.get(built.entry.rowId);
              if (!existing || ranked.rank < existing.rank) {
                byRow.set(built.entry.rowId, { rank: ranked.rank, entry: built.entry });
              }
            } else {
              skipped.push({ rank: ranked.rank, code: ranked.code, fightID: ranked.fightID, reason: built.reason, detail: built.detail });
            }
          } catch (err) {
            // A board stop unwinds all workers; the gate holds the cause. Everything else is a skip,
            // and the loop backfills past it: one dead report never fails the board.
            if (err instanceof BoardStopError) return;
            const { reason, detail } = classify(err);
            skipped.push({ rank: ranked.rank, code: ranked.code, fightID: ranked.fightID, reason, detail });
          } finally {
            clearTimeout(timer);
          }
        }
      };

      await Promise.all(Array.from({ length: Math.min(CONCURRENCY, cap) }, () => worker()));
    } catch (err) {
      // getSeason / resolveSelection / scanRankings hit a hard stop; finalise with partial state.
      // Any non-board error is a real failure and propagates.
      if (!(err instanceof BoardStopError)) throw err;
    }

    // Sort by rank (WCL's order; workers finish out of order) and cap at n — two workers can both
    // pass the size check and add an (n+1)th before either sees the other.
    const entries = [...byRow.values()].sort((a, b) => a.rank - b.rank).slice(0, n).map((c) => c.entry);

    // Terminal state, computed ONCE with a fixed precedence rather than raced across workers:
    // success first, then any hard stop, then the scan-shape limits.
    const stoppedBy: ScanStop =
      entries.length >= n
        ? 'satisfied'
        : gate.hardStop != null
          ? gate.hardStop
          : hitCandidateCap
            ? 'candidate_cap'
            : scan?.stopReason === 'row_cap'
              ? 'row_cap'
              : 'exhausted';

    return {
      dungeon: sel?.dungeon ?? { encounterID: req.dungeon, name: '' },
      class: sel?.className ?? req.className,
      spec: sel?.specName ?? req.specName,
      metric: req.metric,
      // Explicitly null when discovery did not complete, rather than a fabricated zeroed season.
      season: season ? { zoneId: season.zoneId, name: season.name, difficultyId: season.difficultyId } : null,
      entries,
      scan: {
        loaded: entries.length,
        skipped,
        rowsScanned: scan?.rowsScanned ?? 0,
        candidatesResolved,
        predictedPointsSpent: gate.spent,
        hasMorePages: scan?.hasMorePages ?? false,
        stoppedBy,
      },
    };
  });
}

// ---- Own run: the pinned row (spec §3, §6) ----------------------------------

/**
 * Spec is compared BY NAME, never by id.
 *
 * CombatantInfo's `specID` is canonical (Havoc = 577); `gameData.classes` spec ids are
 * per-class-local (Havoc = 1). They are different id spaces and are never comparable. Fight-scoped
 * `playerDetails` hands us spec NAMES directly, which match the picker with no mapping at all.
 */
const stripSpaces = (s: string) => s.replace(/\s+/g, '');

/** `"DemonHunter-Havoc"` / `"Hunter-BeastMastery"` -> the two space-less tokens. */
function fromIcon(icon: string | undefined): { class?: string; spec?: string } {
  const [cls, spec] = (icon ?? '').split('-');
  return { class: cls || undefined, spec: spec || undefined };
}

/**
 * Does this player's fight-scoped detail match the selected spec?
 *
 * Two paths with DIFFERENT normalisation, which is why multiword specs need care:
 *  - `specs[].spec` is the display name ("Beast Mastery") and compares to the picker as-is.
 *  - the icon token is space-less ("Hunter-BeastMastery") and compares to the picker's name with
 *    whitespace stripped.
 * A Havoc-only fixture cannot expose this difference, so it is unit-tested explicitly.
 */
export function playerMatchesSpec(
  p: { specs?: Array<{ spec?: string }>; icon?: string },
  want: { className: string; specName: string },
): boolean {
  const icon = fromIcon(p.icon);
  // Class must be VERIFIABLE and must match. Fail closed when the icon supplies no class: otherwise
  // a bare specs[] of "Frost" would validate against DeathKnight/Frost with no class evidence.
  if (icon.class !== want.className) return false;
  const direct = p.specs?.[0]?.spec;
  if (direct) return direct === want.specName; // display name: compare as-is ("Beast Mastery")
  return icon.spec != null && icon.spec === stripSpaces(want.specName); // icon token: strip spaces
}

export interface OwnRun {
  fightID: number;
  dungeon: { encounterID: number; name: string };
  keyLevel?: number;
  durationMs: number;
  startTime: number;
}

/**
 * Stage 1: the report's keystone runs.
 *
 * Base metadata only: no per-fight spec yet, because `ReportMeta` derives spec across the WHOLE
 * report and deliberately drops it for spec-swappers (report.ts:118) — exactly the case this flow
 * must handle. Spec arrives in stage 2, fight-scoped.
 */
export async function getOwnRuns(code: string, opts: { fresh?: boolean } = {}): Promise<OwnRun[]> {
  const meta = await getReportMeta(code, { hydratePlayerScope: false, fresh: opts.fresh });
  const runs: OwnRun[] = [];
  for (const encounter of meta.encounters) {
    if (encounter.kind !== 'dungeon') continue;
    for (const fight of encounter.pulls) {
      if (fight.difficulty !== MYTHIC_PLUS_DIFFICULTY) continue;
      runs.push({
        fightID: fight.id,
        dungeon: { encounterID: encounter.encounterID, name: encounter.name },
        keyLevel: fight.keystoneLevel,
        durationMs: fight.endTime - fight.startTime,
        startTime: fight.startTime,
      });
    }
  }
  return runs.sort((a, b) => a.startTime - b.startTime);
}

export interface OwnRunPlayer {
  actorId: number;
  name: string;
  class?: string;
  spec?: string;
  server?: string;
  region?: string;
}

/**
 * Stage 2: every player of the chosen fight, with a FIGHT-SCOPED class and spec name.
 *
 * Returns them ALL and filters nothing: the endpoint is given no spec to filter by, and showing the
 * whole group lets the client highlight matches and say "no Havoc in this log" honestly.
 */
/** Raw fight-scoped player details, preserving BOTH specs[] and icon so spec matching can pick the
 *  right normalisation path. Reducing to a single spec token here would destroy that (a "Beast
 *  Mastery" from specs[] and a "BeastMastery" from the icon look identical afterwards). */
type RawFightPlayer = { id: number; name: string; server?: string; region?: string; icon?: string; specs?: Array<{ spec?: string }> };

async function fetchFightPlayers(code: string, fightID: number, fresh?: boolean): Promise<RawFightPlayer[]> {
  const res = await wclRequest<PlayerDetailsResult>(PLAYER_DETAILS_QUERY, { code, fightIDs: [fightID] }, { refresh: fresh });
  const buckets = res.reportData.report?.playerDetails?.data?.playerDetails ?? {};
  return Object.values(buckets).flat() as RawFightPlayer[];
}

export async function getOwnRunPlayers(
  code: string,
  fightID: number,
  opts: { fresh?: boolean } = {},
): Promise<OwnRunPlayer[]> {
  return (await fetchFightPlayers(code, fightID, opts.fresh)).map((p) => {
    const icon = fromIcon(p.icon);
    return {
      actorId: p.id,
      name: p.name,
      class: icon.class,
      // Display value for the picker. Matching uses the RAW record (fetchFightPlayers), never this
      // reduced field, so the icon-vs-name normalisation distinction survives.
      spec: p.specs?.[0]?.spec ?? icon.spec,
      server: p.server,
      region: p.region,
    };
  });
}

/**
 * Resolve a pinned own-run into a board row.
 *
 * Validation rejects unless ALL hold: the fight is a keystone run; it belongs to the selected
 * dungeon; the actor was in that fight; and the actor's FIGHT-SCOPED spec matches the selection.
 * Spec is checked against fight-scoped playerDetails and never `ReportMeta`, so a spec-swapper,
 * whose report-wide spec was dropped, still validates correctly.
 */
export async function buildPinnedRow(
  req: {
    code: string;
    fightID: number;
    actorId: number;
    dungeon: number;
    className: string;
    specName: string;
    fresh?: boolean;
  },
): Promise<CompareEntry> {
  const season = await getSeason({ fresh: req.fresh });
  const sel = resolveSelection(season, req);

  const meta = await getReportMeta(req.code, { hydratePlayerScope: false, fresh: req.fresh });
  const encounter = meta.encounters.find((e) => e.encounterID === sel.dungeon.encounterID);
  const fight = encounter?.pulls.find((f) => f.id === req.fightID);
  if (!encounter || !fight) {
    throw new Error(`Fight ${req.fightID} is not a run of ${sel.dungeon.name} in report ${req.code}`);
  }
  if (fight.difficulty !== season.difficultyId) {
    throw new Error(`Fight ${req.fightID} in ${req.code} is not a keystone run`);
  }
  if (!(fight.friendlyPlayers ?? []).includes(req.actorId)) {
    throw new Error(`Actor ${req.actorId} did not take part in fight ${req.fightID} of ${req.code}`);
  }

  // Match on the RAW detail record (both specs[] and icon), not the reduced OwnRunPlayer: for a
  // multiword spec seen only via its icon ("Hunter-BeastMastery"), reconstructing a specs[] value
  // would compare "BeastMastery" against "Beast Mastery" and wrongly reject it.
  const players = await fetchFightPlayers(req.code, req.fightID, req.fresh);
  const me = players.find((p) => p.id === req.actorId);
  if (!me) throw new Error(`Actor ${req.actorId} has no details in fight ${req.fightID} of ${req.code}`);
  if (!playerMatchesSpec(me, sel)) {
    const icon = fromIcon(me.icon);
    throw new Error(
      `Actor ${req.actorId} played ${icon.class ?? '?'}/${me.specs?.[0]?.spec ?? icon.spec ?? '?'} in ` +
        `fight ${req.fightID}, not ${sel.className}/${sel.specName}`,
    );
  }

  const timeline = await buildCooldowns(req.code, meta, encounter, {
    fightIDs: [req.fightID],
    sourceActorId: req.actorId,
    includeEnemies: false,
    includeDeaths: true,
    includeRoles: false,
    fresh: req.fresh,
  });
  const pull = timeline.pulls[0];
  const player = pull?.players[0];
  if (!pull || !player) throw new Error(`No timeline for ${req.code}:${req.fightID}`);

  return {
    rowId: rowId(req.code, req.fightID, req.actorId),
    // `pinned`, so NO rank and NO amount: an own run is usually unranked, and inventing either
    // would be fabricated data.
    source: { kind: 'pinned' },
    run: {
      code: req.code,
      fightID: req.fightID,
      dungeon: sel.dungeon,
      keystone: pull.keystone ?? { level: fight.keystoneLevel ?? 0, affixes: [], result: 'depleted' },
      segments: pull.segments ?? [],
      durationMs: pull.durationMs,
    },
    player,
  };
}
