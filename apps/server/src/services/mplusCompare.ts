import { dedupeEntries, rowId, MYTHIC_PLUS_DIFFICULTY } from '@raid/core';
import type {
  CompareBoard,
  CompareEntry,
  CompareMetric,
  CompareRunMeta,
  CharacterRef,
  RankingMeta,
  ScanStop,
  SkippedReason,
  SkippedRow,
  ReportMeta,
  Actor,
  Fight,
} from '@raid/core';
import { isCached } from '../wcl/client.js';
import { REPORT_QUERY, AFFIXES_QUERY, PLAYER_DETAILS_QUERY } from '../wcl/queries.js';
import { wclRequest } from '../wcl/client.js';
import { getReportMeta } from './report.js';
import { buildCooldowns } from './cooldowns.js';
import { getSeason, resolveSelection } from './mplusSeason.js';
import { scanRankings } from './mplusRankings.js';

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

/** Predicted, rounded-up point costs (Phase 0 measured). Never undercharge. */
const W_RANKINGS_PAGE = 1;
const W_REPORT = 2; // measured 1.01
const W_AFFIXES = 2; // one global cache key
const W_EVENTS_PAGE = 1; // measured 1 per page
const W_PLAYER_DETAILS = 3; // measured 2.01

/** Reserve-before-spend. The cap BOUNDS the worst case; it is not an arithmetic claim. */
class Budget {
  spent = 0;
  constructor(private readonly cap: number) {}
  /** Take `points` if they fit. False means "do not schedule this work at all". */
  reserve(points: number): boolean {
    if (this.spent + points > this.cap) return false;
    this.spent += points;
    return true;
  }
}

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
  const all = Object.values(buckets).flat();
  const ids = new Set(candidateIds);
  const matches = all.filter(
    (p) =>
      ids.has(p.id) &&
      p.name === character.name &&
      (character.server == null || p.server === character.server) &&
      (character.region == null || p.region === character.region),
  );
  return matches.length === 1 ? { kind: 'ok', actorId: matches[0]!.id } : { kind: 'none' };
}

// ---- Row building -----------------------------------------------------------

function classify(err: unknown): { reason: SkippedReason; detail: string } {
  const msg = err instanceof Error ? err.message : String(err);
  if (/not found or not accessible/i.test(msg)) return { reason: 'private', detail: msg };
  if (/timed out|aborted|timeout/i.test(msg)) return { reason: 'timeout', detail: msg };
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
  opts: { fresh?: boolean; budget: Budget } = { budget: new Budget(Infinity) },
): Promise<{ ok: true; entry: CompareEntry } | { ok: false; reason: SkippedReason; detail: string }> {
  const { code, fightID } = ranked;
  const meta = await getReportMeta(code, { hydratePlayerScope: false, fresh: opts.fresh });

  const encounter = meta.encounters.find((e) => e.encounterID === dungeon.encounterID);
  const fight = encounter?.pulls.find((f) => f.id === fightID);
  if (!encounter || !fight) {
    return { ok: false, reason: 'fetch_failed', detail: `fight ${fightID} is not a run of ${dungeon.name} in ${code}` };
  }
  if (fight.difficulty !== MYTHIC_PLUS_DIFFICULTY) {
    return { ok: false, reason: 'fetch_failed', detail: `fight ${fightID} in ${code} is not a keystone run` };
  }

  let resolution = resolveActorFast(meta.actors, fight, ranked.character);
  if (resolution.kind === 'ambiguous') {
    // Only now do we pay for playerDetails.
    if (!opts.budget.reserve(W_PLAYER_DETAILS)) {
      return { ok: false, reason: 'fetch_failed', detail: 'cost cap reached before actor disambiguation' };
    }
    resolution = await resolveActorViaPlayerDetails(code, fightID, ranked.character, resolution.ids, opts.fresh ?? false);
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

// ---- The board --------------------------------------------------------------

export async function buildCompareBoard(req: CompareRequest): Promise<CompareBoard> {
  const now = req.now ?? (() => Date.now());
  const n = Math.min(Math.max(req.n, 1), MAX_N);
  const deadline = now() + BOARD_DEADLINE_MS;
  const budget = new Budget(MAX_BOARD_POINTS);

  const season = await getSeason({ fresh: req.fresh });
  const sel = resolveSelection(season, req);

  // AFFIXES is one global cache key, so it is reserved once per board and only when cold.
  if (!isCached(AFFIXES_QUERY, {})) budget.reserve(W_AFFIXES);

  const cap = candidateCap(n);
  const scan = await scanRankings(
    {
      encounterID: sel.dungeon.encounterID,
      className: sel.className,
      specName: sel.specName,
      metric: req.metric,
      difficultyId: season.difficultyId,
    },
    {
      want: cap,
      maxRowsScanned: MAX_ROWS_SCANNED,
      fresh: req.fresh,
      reserve: (p) => budget.reserve(p * W_RANKINGS_PAGE),
    },
  );

  const skipped: SkippedRow[] = [...scan.skipped];
  const collected: Array<{ rank: number; entry: CompareEntry }> = [];
  let stoppedBy: ScanStop = 'exhausted';
  let candidatesResolved = 0;
  let cursor = 0;

  const done = () => collected.length >= n;

  /** Predicted cost of resolving this candidate. A cached report debits 0 for its metadata. */
  const predict = (code: string) =>
    (isCached(REPORT_QUERY, { code }) ? 0 : W_REPORT) + W_EVENTS_PAGE * 2; // casts + deaths

  async function worker(): Promise<void> {
    for (;;) {
      if (done()) {
        stoppedBy = 'satisfied';
        return;
      }
      // A caller that walked away stops SCHEDULING. In-flight work is never cancelled: WCL bills on
      // execution, so aborting a socket refunds nothing (spec §5).
      if (req.signal?.aborted) return;
      if (now() > deadline) {
        stoppedBy = 'deadline';
        return;
      }
      if (candidatesResolved >= cap) {
        stoppedBy = 'candidate_cap';
        return;
      }
      const ranked = scan.rows[cursor++];
      if (!ranked) return; // leaderboard exhausted; backfill has nothing left

      if (!budget.reserve(predict(ranked.code))) {
        stoppedBy = 'cost_cap';
        return;
      }
      candidatesResolved++;

      try {
        const built = await withTimeout(
          buildRankedRow(ranked, sel.dungeon, { fresh: req.fresh, budget }),
          CANDIDATE_TIMEOUT_MS,
          `${ranked.code}:${ranked.fightID}`,
        );
        if (built.ok) collected.push({ rank: ranked.rank, entry: built.entry });
        else skipped.push({ rank: ranked.rank, code: ranked.code, fightID: ranked.fightID, reason: built.reason, detail: built.detail });
      } catch (err) {
        // One dead report never fails the board: it is a skip, and the loop BACKFILLS.
        const { reason, detail } = classify(err);
        skipped.push({ rank: ranked.rank, code: ranked.code, fightID: ranked.fightID, reason, detail });
      }
    }
  }

  await Promise.allSettled(Array.from({ length: Math.min(CONCURRENCY, cap) }, () => worker()));

  // WCL's order, restored: workers finish out of order, and rank IS WCL's order.
  collected.sort((a, b) => a.rank - b.rank);

  // The SECOND dedupe boundary. Boundary 1 preserved candidates it could not identify; resolution
  // has now PROVEN which are the same actor, so a duplicate rowId collapses here rather than
  // reaching the client (spec §3).
  const final = dedupeEntries(collected.slice(0, n).map((c) => c.entry));

  return {
    dungeon: sel.dungeon,
    class: sel.className,
    spec: sel.specName,
    metric: req.metric,
    season: { zoneId: season.zoneId, name: season.name, difficultyId: season.difficultyId },
    entries: final.entries,
    scan: {
      loaded: final.entries.length,
      skipped,
      rowsScanned: scan.rowsScanned,
      candidatesResolved,
      predictedPointsSpent: budget.spent,
      hasMorePages: scan.hasMorePages,
      stoppedBy: done() ? 'satisfied' : stoppedBy,
    },
  };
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
  if (icon.class && icon.class !== want.className) return false;
  const direct = p.specs?.[0]?.spec;
  if (direct) return direct === want.specName;
  return icon.spec != null && icon.spec === stripSpaces(want.specName);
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
export async function getOwnRunPlayers(
  code: string,
  fightID: number,
  opts: { fresh?: boolean } = {},
): Promise<OwnRunPlayer[]> {
  const res = await wclRequest<PlayerDetailsResult>(
    PLAYER_DETAILS_QUERY,
    { code, fightIDs: [fightID] },
    { refresh: opts.fresh },
  );
  const buckets = res.reportData.report?.playerDetails?.data?.playerDetails ?? {};
  return Object.values(buckets)
    .flat()
    .map((p) => {
      const withSpecs = p as typeof p & { specs?: Array<{ spec?: string }> };
      const icon = fromIcon(p.icon);
      return {
        actorId: p.id,
        name: p.name,
        class: icon.class,
        spec: withSpecs.specs?.[0]?.spec ?? icon.spec,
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

  const players = await getOwnRunPlayers(req.code, req.fightID, { fresh: req.fresh });
  const me = players.find((p) => p.actorId === req.actorId);
  if (!me) throw new Error(`Actor ${req.actorId} has no details in fight ${req.fightID} of ${req.code}`);
  if (!playerMatchesSpec({ specs: me.spec ? [{ spec: me.spec }] : [], icon: `${me.class}-${me.spec}` }, sel)) {
    throw new Error(
      `Actor ${req.actorId} played ${me.class}/${me.spec} in fight ${req.fightID}, not ${sel.className}/${sel.specName}`,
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
