import { describe, it, expect, beforeEach, vi } from 'vitest';
import { readFileSync, mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

/**
 * The compare board end to end, with a stubbed wclRequest (docs/SPEC-MPLUS-COMPARE.md §5).
 *
 * The contracts that fail QUIETLY are the ones tested hardest: a board that silently truncates, a
 * skip that is not backfilled, a duplicate UI key, and cost spent before it was reserved.
 */

process.env.CACHE_DB_PATH = join(mkdtempSync(join(tmpdir(), 'prt-board-')), 'test.sqlite');

vi.mock('../../src/wcl/client.js', () => ({
  wclRequest: vi.fn(),
  isCached: vi.fn(() => false),
}));

const { wclRequest, isCached } = await import('../../src/wcl/client.js');
const { buildCompareBoard, candidateCap, resolveActorFast, MAX_N } = await import(
  '../../src/services/mplusCompare.js'
);
const { MPLUS_SEASON_QUERY, MPLUS_CLASSES_QUERY, DUNGEON_RANKINGS_QUERY, REPORT_QUERY, AFFIXES_QUERY, PLAYER_DETAILS_QUERY, EVENTS_BY_ACTOR_QUERY } =
  await import('../../src/wcl/queries.js');

const fixtures = fileURLToPath(new URL('../fixtures/wcl/', import.meta.url));
const load = <T>(n: string): T => JSON.parse(readFileSync(`${fixtures}${n}.json`, 'utf8')) as T;

const seasonZones = load<{ zones: unknown[] }>('season-zones');
const classes = load<{ classes: unknown[] }>('classes');
const report = load<{ fights: Array<{ id: number }> }>('report-query');
const casts = load<Array<{ sourceID: number; fight: number }>>('casts-fight-scoped');

const DUNGEON = 10658;
const FIGHT = 4;
const mock = vi.mocked(wclRequest);
const cachedMock = vi.mocked(isCached);

/** A ranking row for a character the report-query fixture actually contains. */
const rankRow = (o: Partial<{ name: string; code: string; fightID: number; bracket: number; amount: number; server: unknown }> = {}) => ({
  name: o.name ?? 'Aeliniel', // actor 4, DemonHunter, in fight 4
  class: 'DemonHunter',
  spec: 'Havoc',
  amount: o.amount ?? 250_000,
  bracketData: o.bracket ?? 23,
  hardModeLevel: o.bracket ?? 23,
  duration: 1_700_000,
  startTime: 1_783_000_000_000,
  report: { code: o.code ?? 'FIXTURECODE00', fightID: o.fightID ?? FIGHT, startTime: 1 },
  server: 'server' in o ? o.server : { id: 1, name: 'Ravenhold', region: 'EU' },
});

const page = (rows: unknown[], hasMorePages = false) => ({ page: 1, hasMorePages, count: rows.length, rankings: rows });

/**
 * A report double with TWO Demon Hunters.
 *
 * The captured report has exactly one (actor 4), so "two same-spec players share one run" has no
 * natural fixture — the same gap as the cross-realm collision. Recast the Rogue (actor 5) as a DH
 * rather than pretend the capture contains something it does not.
 */
const twoDhReport = {
  ...report,
  masterData: {
    ...(report as unknown as { masterData: { actors: Array<Record<string, unknown>> } }).masterData,
    actors: (report as unknown as { masterData: { actors: Array<Record<string, unknown>> } }).masterData.actors.map((a) =>
      a.id === 5 ? { ...a, name: 'Emberlyn', subType: 'DemonHunter' } : a,
    ),
  },
};

interface StubOpts {
  rows?: unknown[];
  failCodes?: Record<string, string>;
  reportDoc?: unknown;
}
function stub({ rows = [rankRow()], failCodes = {}, reportDoc = report }: StubOpts = {}) {
  mock.mockImplementation(async (query: string, variables: Record<string, unknown>) => {
    if (query === MPLUS_SEASON_QUERY) return { worldData: { zones: seasonZones.zones } };
    if (query === MPLUS_CLASSES_QUERY) return { gameData: { classes: classes.classes } };
    if (query === DUNGEON_RANKINGS_QUERY) {
      return { worldData: { encounter: { id: DUNGEON, name: 'Pit of Saron', characterRankings: page(rows) } } };
    }
    if (query === REPORT_QUERY) {
      const code = String(variables.code);
      const boom = failCodes[code];
      if (boom) throw new Error(boom);
      return { reportData: { report: reportDoc } };
    }
    if (query === AFFIXES_QUERY) return { gameData: { affixes: [{ id: 9, name: 'Tyrannical', icon: 'a.jpg' }] } };
    if (query === PLAYER_DETAILS_QUERY) {
      return {
        reportData: {
          report: {
            playerDetails: {
              data: {
                playerDetails: {
                  dps: [
                    { id: 4, name: 'Aeliniel', server: 'Ravenhold', region: 'EU', icon: 'DemonHunter-Havoc', specs: [{ spec: 'Havoc', count: 1 }] },
                  ],
                },
              },
            },
          },
        },
      };
    }
    if (query === EVENTS_BY_ACTOR_QUERY) {
      const data = variables.dataType === 'Deaths' ? [] : casts.filter((e) => e.sourceID === variables.sourceID);
      return { reportData: { report: { events: { data, nextPageTimestamp: null } } } };
    }
    throw new Error(`unstubbed query: ${query.slice(0, 40)}`);
  });
}

const request = {
  dungeon: DUNGEON,
  className: 'DemonHunter',
  specName: 'Havoc',
  metric: 'dps' as const,
  n: 5,
};

beforeEach(() => {
  mock.mockReset();
  cachedMock.mockReturnValue(false);
  stub();
});

describe('buildCompareBoard', () => {
  it('builds a row per ranked player, in WCL order, with no other players', async () => {
    // Two separate attempts by the one DH the fixture contains: different reports, one character.
    stub({ rows: [rankRow({ amount: 300 }), rankRow({ code: 'C2', amount: 200 })] });
    const board = await buildCompareBoard({ ...request, n: 2 });

    expect(board.entries).toHaveLength(2);
    expect(board.entries.map((e) => (e.source as { kind: 'ranked'; ranking: { rank: number } }).ranking.rank)).toEqual([1, 2]);
    expect(board.season.zoneId).toBe(47);
    expect(board.scan.stoppedBy).toBe('satisfied');
    // One player per row, and the run's identity intact.
    for (const e of board.entries) {
      expect(e.player).toBeTruthy();
      expect(e.run.fightID).toBe(FIGHT);
      expect(e.run.segments.length).toBeGreaterThan(0);
    }
  });

  it('never issues playerDetails when actor resolution is unambiguous', async () => {
    await buildCompareBoard(request);
    expect(mock.mock.calls.filter(([q]) => q === PLAYER_DETAILS_QUERY)).toHaveLength(0);
  });

  it('falls back to playerDetails on a ZERO fast-path match, not only on ambiguity', async () => {
    // masterData names the character differently than the ranking (name+class finds nobody), but
    // fight-scoped playerDetails resolves them by name + server/region. The spec requires the
    // fallback whenever the fast-path count is not exactly one, which includes zero.
    mock.mockImplementation(async (query: string, variables: Record<string, unknown>) => {
      if (query === MPLUS_SEASON_QUERY) return { worldData: { zones: seasonZones.zones } };
      if (query === MPLUS_CLASSES_QUERY) return { gameData: { classes: classes.classes } };
      if (query === DUNGEON_RANKINGS_QUERY) {
        return { worldData: { encounter: { id: DUNGEON, name: 'd', characterRankings: page([rankRow({ name: 'RenamedInLog' })]) } } };
      }
      if (query === REPORT_QUERY) return { reportData: { report } }; // no actor named "RenamedInLog"
      if (query === AFFIXES_QUERY) return { gameData: { affixes: [{ id: 9, name: 'Tyrannical', icon: 'a.jpg' }] } };
      if (query === PLAYER_DETAILS_QUERY) {
        // But playerDetails knows actor 4 by that name, on the ranking's server/region.
        return { reportData: { report: { playerDetails: { data: { playerDetails: { dps: [{ id: 4, name: 'RenamedInLog', server: 'Ravenhold', region: 'EU', icon: 'DemonHunter-Havoc', specs: [{ spec: 'Havoc', count: 1 }] }] } } } } } };
      }
      if (query === EVENTS_BY_ACTOR_QUERY) {
        return { reportData: { report: { events: { data: variables.dataType === 'Deaths' ? [] : casts.map((e) => ({ ...e, sourceID: variables.sourceID })), nextPageTimestamp: null } } } };
      }
      throw new Error(`unstubbed: ${query.slice(0, 40)}`);
    });

    const board = await buildCompareBoard({ ...request, n: 1 });
    expect(board.entries).toHaveLength(1);
    expect(board.entries[0].player.actorId).toBe(4);
    expect(mock.mock.calls.filter(([q]) => q === PLAYER_DETAILS_QUERY).length).toBe(1);
  });

  it('scopes events to one fight and one actor', async () => {
    await buildCompareBoard(request);
    const events = mock.mock.calls.filter(([q]) => q === EVENTS_BY_ACTOR_QUERY);
    expect(events).toHaveLength(2); // casts + deaths, nothing else
    for (const [, vars] of events) {
      expect((vars as { fightIDs: number[] }).fightIDs).toEqual([FIGHT]);
      expect((vars as { sourceID: number }).sourceID).toBe(4);
    }
  });

  it('stops at n even when more candidates exist', async () => {
    stub({ rows: [rankRow(), rankRow({ code: 'C2' }), rankRow({ code: 'C3' })] });
    const board = await buildCompareBoard({ ...request, n: 1 });
    expect(board.entries).toHaveLength(1);
    expect(board.scan.stoppedBy).toBe('satisfied');
  });

  it('BACKFILLS past a dead report rather than returning a short board', async () => {
    // One private report must cost a row, not the board.
    stub({
      rows: [rankRow({ code: 'PRIVATE' }), rankRow({ code: 'FIXTURECODE00' })],
      failCodes: { PRIVATE: 'Report not found or not accessible: PRIVATE' },
    });
    const board = await buildCompareBoard({ ...request, n: 1 });

    expect(board.entries).toHaveLength(1); // backfilled to a full board
    expect(board.scan.skipped.some((s) => s.reason === 'private' && s.code === 'PRIVATE')).toBe(true);
  });

  it('one dead report never fails the board', async () => {
    stub({ rows: [rankRow({ code: 'BOOM' })], failCodes: { BOOM: 'kaboom' } });
    const board = await buildCompareBoard({ ...request, n: 1 });
    expect(board.entries).toHaveLength(0);
    expect(board.scan.skipped.some((s) => s.reason === 'fetch_failed')).toBe(true);
  });

  it('reports hidden ranking rows as skips', async () => {
    stub({ rows: [{ ...rankRow(), hidden: true, report: { code: 'a:XYZ', fightID: 1, startTime: 1 } }, rankRow()] });
    const board = await buildCompareBoard({ ...request, n: 1 });
    expect(board.scan.skipped.some((s) => s.reason === 'hidden')).toBe(true);
    expect(board.entries).toHaveLength(1); // and it backfilled past it
  });

  it('surfaces a skip for a fight that is not a run of the selected dungeon', async () => {
    stub({ rows: [rankRow({ fightID: 999 })] });
    const board = await buildCompareBoard({ ...request, n: 1 });
    expect(board.scan.skipped[0].reason).toBe('fetch_failed');
    expect(board.scan.skipped[0].detail).toMatch(/not a run/i);
  });

  it('classifies an archived report as archived, distinct from private', async () => {
    stub({ rows: [rankRow({ code: 'OLD' })], failCodes: { OLD: 'This report has been archived' } });
    const board = await buildCompareBoard({ ...request, n: 1 });
    expect(board.scan.skipped.some((s) => s.reason === 'archived')).toBe(true);
    expect(board.scan.skipped.some((s) => s.reason === 'private')).toBe(false);
  });

  it('emits same-bracket observations as telemetry, keeping both rows', async () => {
    // One character, one bracket, two different reports: dedupeRankings preserves both and flags the
    // pair; the board must surface it (a real occurrence would otherwise vanish silently).
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    stub({
      rows: [rankRow({ name: 'Aeliniel', code: 'R1' }), rankRow({ name: 'Aeliniel', code: 'R2' })],
    });
    await buildCompareBoard({ ...request, n: 2 });
    expect(warn.mock.calls.some(([m]) => /same-bracket/.test(String(m)))).toBe(true);
    warn.mockRestore();
  });
});

describe('the two dedupe boundaries, on a real board', () => {
  it('two unidentifiable rows resolving to ONE actor yield ONE entry and no duplicate key', async () => {
    // Boundary 1 preserves them (no realm => cannot prove they are one person). Resolution then
    // PROVES both are actor 4 of fight 4, so boundary 2 collapses them. Without the second
    // boundary the client would receive two rows with an identical React key.
    stub({ rows: [rankRow({ server: undefined }), rankRow({ server: undefined, amount: 100 })] });
    const board = await buildCompareBoard({ ...request, n: 5 });

    expect(board.entries).toHaveLength(1);
    const keys = board.entries.map((e) => e.rowId);
    expect(new Set(keys).size).toBe(keys.length);
    expect(keys[0]).toBe('FIXTURECODE00:4:4');
  });

  it('a collapsed duplicate does NOT count toward n: the board backfills past it', async () => {
    // The step-6 bug: dedupe ran AFTER slicing to n, so [dupA, dupA, distinctB] with n=2 took the
    // first two, collapsed them to one, and returned a SHORT board of one. Dedupe now participates
    // in collection, so a duplicate rowId keeps the loop backfilling to a real n rows.
    stub({
      rows: [
        rankRow({ server: undefined, code: 'FIXTURECODE00' }), // resolves to actor 4
        rankRow({ server: undefined, code: 'FIXTURECODE00', amount: 100 }), // SAME actor 4 -> dup
        rankRow({ name: 'Emberlyn', code: 'FIXTURECODE00' }), // the OTHER DH (actor 5) -> backfill
      ],
      reportDoc: twoDhReport,
    });
    const board = await buildCompareBoard({ ...request, n: 2 });

    expect(board.entries).toHaveLength(2); // NOT 1: it backfilled past the collapsed duplicate
    expect(new Set(board.entries.map((e) => e.rowId)).size).toBe(2);
  });

  it('keeps the BETTER-ranked entry for a duplicate, even when it completes later', async () => {
    // rank 1 resolves the SLOW way (name absent from masterData -> playerDetails fallback); rank 2
    // resolves fast. Both are the same actor 4, so the same rowId. Out of order, rank 2 completes
    // first and writes; the loop must then REPLACE it with the lower-ranked rank 1, not keep whoever
    // finished first.
    mock.mockImplementation(async (query: string, variables: Record<string, unknown>) => {
      if (query === MPLUS_SEASON_QUERY) return { worldData: { zones: seasonZones.zones } };
      if (query === MPLUS_CLASSES_QUERY) return { gameData: { classes: classes.classes } };
      if (query === DUNGEON_RANKINGS_QUERY) {
        return { worldData: { encounter: { id: DUNGEON, name: 'd', characterRankings: page([
          rankRow({ name: 'SlowRenamed', code: 'FIXTURECODE00' }), // rank 1 -> fallback
          rankRow({ name: 'Aeliniel', code: 'FIXTURECODE00' }), // rank 2 -> fast
        ]) } } };
      }
      if (query === REPORT_QUERY) return { reportData: { report } };
      if (query === AFFIXES_QUERY) return { gameData: { affixes: [{ id: 9, name: 'Tyrannical', icon: 'a.jpg' }] } };
      if (query === PLAYER_DETAILS_QUERY) {
        return { reportData: { report: { playerDetails: { data: { playerDetails: { dps: [{ id: 4, name: 'SlowRenamed', server: 'Ravenhold', region: 'EU', icon: 'DemonHunter-Havoc', specs: [{ spec: 'Havoc', count: 1 }] }] } } } } } };
      }
      if (query === EVENTS_BY_ACTOR_QUERY) {
        return { reportData: { report: { events: { data: variables.dataType === 'Deaths' ? [] : casts.map((e) => ({ ...e, sourceID: variables.sourceID })), nextPageTimestamp: null } } } };
      }
      throw new Error(`unstubbed: ${query.slice(0, 40)}`);
    });

    const board = await buildCompareBoard({ ...request, n: 1 });
    expect(board.entries).toHaveLength(1);
    const ranking = (board.entries[0].source as { kind: 'ranked'; ranking: { rank: number; character: { name: string } } }).ranking;
    expect(ranking.rank).toBe(1); // the better-ranked one won, not whoever completed first
    expect(ranking.character.name).toBe('SlowRenamed');
  });

  it('rejects a fallback match of a DIFFERENT class, even with the same name and realm', async () => {
    // A zero fast-path match searches the whole roster, so name+realm alone could bind a same-named
    // player of another class. playerDetails names actor 1 the same but as a Shaman: it must NOT
    // resolve to a Havoc DH board.
    mock.mockImplementation(async (query: string) => {
      if (query === MPLUS_SEASON_QUERY) return { worldData: { zones: seasonZones.zones } };
      if (query === MPLUS_CLASSES_QUERY) return { gameData: { classes: classes.classes } };
      if (query === DUNGEON_RANKINGS_QUERY) return { worldData: { encounter: { id: DUNGEON, name: 'd', characterRankings: page([rankRow({ name: 'Doppel' })]) } } };
      if (query === REPORT_QUERY) return { reportData: { report } };
      if (query === AFFIXES_QUERY) return { gameData: { affixes: [] } };
      if (query === PLAYER_DETAILS_QUERY) {
        return { reportData: { report: { playerDetails: { data: { playerDetails: { healers: [{ id: 1, name: 'Doppel', server: 'Ravenhold', region: 'EU', icon: 'Shaman-Restoration', specs: [{ spec: 'Restoration', count: 1 }] }] } } } } } };
      }
      throw new Error(`unstubbed: ${query.slice(0, 40)}`);
    });
    const board = await buildCompareBoard({ ...request, n: 1 });
    expect(board.entries).toHaveLength(0);
    expect(board.scan.skipped.some((s) => s.reason === 'no_actor')).toBe(true);
  });

  it('a candidate that TIMES OUT is skipped as a timeout', async () => {
    // Basic behaviour only. The load-bearing "no NESTED fetch after timeout" proof (event page 2,
    // the affix join) needs the real wclRequest path and lives in board-gate.test.ts: with a mocked
    // wclRequest here, the never-resolving first fetch gives the orphan no chance to schedule more.
    let eventCalls = 0;
    mock.mockImplementation(async (query: string) => {
      if (query === MPLUS_SEASON_QUERY) return { worldData: { zones: seasonZones.zones } };
      if (query === MPLUS_CLASSES_QUERY) return { gameData: { classes: classes.classes } };
      if (query === DUNGEON_RANKINGS_QUERY) return { worldData: { encounter: { id: DUNGEON, name: 'd', characterRankings: page([rankRow()]) } } };
      if (query === REPORT_QUERY) return { reportData: { report } };
      if (query === AFFIXES_QUERY) return { gameData: { affixes: [] } };
      if (query === EVENTS_BY_ACTOR_QUERY) {
        eventCalls++;
        return new Promise(() => {}); // never resolves -> the candidate times out
      }
      throw new Error(`unstubbed: ${query.slice(0, 40)}`);
    });

    const board = await buildCompareBoard({ ...request, n: 1, candidateTimeoutMs: 20 });
    expect(board.entries).toHaveLength(0);
    expect(board.scan.skipped.some((s) => s.reason === 'timeout')).toBe(true);
    // buildCooldowns fires casts + deaths concurrently, so at most those; the checkpoint prevents a
    // NEW candidate from re-scheduling. The point: it did not keep issuing events after timing out.
    await new Promise((r) => setTimeout(r, 40));
    expect(eventCalls).toBeLessThanOrEqual(2);
  });

  it('two DIFFERENT same-spec players in one run stay two rows', async () => {
    stub({ rows: [rankRow({ name: 'Aeliniel' }), rankRow({ name: 'Emberlyn' })], reportDoc: twoDhReport });
    const board = await buildCompareBoard({ ...request, n: 5 });
    expect(board.entries).toHaveLength(2);
    expect(new Set(board.entries.map((e) => e.rowId)).size).toBe(2);
    // Same report and fight, different actors: a run reference is not a row identity.
    expect(board.entries[0].run.code).toBe(board.entries[1].run.code);
    expect(board.entries[0].run.fightID).toBe(board.entries[1].run.fightID);
  });
});

describe('bounds are enforced and reported honestly', () => {
  it('candidateCap derives from n, so weight(n) is not constant', () => {
    expect(candidateCap(1)).toBe(7);
    expect(candidateCap(10)).toBe(25);
    expect(candidateCap(25)).toBe(40);
    expect(candidateCap(1)).toBeLessThan(candidateCap(25)); // the property that matters
  });

  // The COST cap (reserve-before-spend) is a property of the board gate inside wclRequest, so it is
  // tested through the real request path in board-gate.test.ts, not here where wclRequest is mocked
  // and the gate never charges.

  it('stops at the candidate cap when every candidate is unusable', async () => {
    // 60 candidates that all fail resolution: the board resolves up to the candidate cap and then
    // stops, saying candidate_cap rather than exhausted (there were more rows) or satisfied.
    const rows = Array.from({ length: 60 }, (_, i) => rankRow({ code: `C${i}` }));
    const failCodes = Object.fromEntries(rows.map((_, i) => [`C${i}`, 'kaboom']));
    stub({ rows, failCodes });

    const board = await buildCompareBoard({ ...request, n: MAX_N });

    expect(board.scan.stoppedBy).toBe('candidate_cap');
    expect(board.scan.candidatesResolved).toBe(candidateCap(MAX_N));
  });

  it('returns a partial, honest board when the deadline passes', async () => {
    const rows = Array.from({ length: 10 }, (_, i) => rankRow({ code: `C${i}` }));
    stub({ rows });
    let t = 0;
    const board = await buildCompareBoard({ ...request, n: 10, now: () => (t += 20_000) });
    expect(board.scan.stoppedBy).toBe('deadline');
    expect(board.entries.length).toBeLessThan(10); // partial, and it says why
  });

  // Season-is-null-on-early-stop needs the REAL gate to interrupt discovery (a mocked wclRequest
  // lets getSeason finish regardless of abort), so it lives in board-gate.test.ts.

  it('a disconnected client schedules no candidate work', async () => {
    // Candidate scheduling stops. The stronger contract (a pre-aborted board issues ZERO WCL calls,
    // including season and rankings) needs the real gate and lives in board-gate.test.ts.
    const rows = Array.from({ length: 10 }, (_, i) => rankRow({ code: `C${i}` }));
    stub({ rows });
    const ac = new AbortController();
    ac.abort();
    const board = await buildCompareBoard({ ...request, n: 10, signal: ac.signal });
    expect(board.entries).toHaveLength(0);
    expect(board.scan.stoppedBy).toBe('aborted');
    expect(mock.mock.calls.filter(([q]) => q === REPORT_QUERY)).toHaveLength(0);
  });

  it('reports the scan window instead of a leaderboard total, which does not exist', async () => {
    const board = await buildCompareBoard(request);
    expect(board.scan.rowsScanned).toBeGreaterThan(0);
    expect(board.scan).toHaveProperty('hasMorePages');
    expect(board.scan).not.toHaveProperty('total');
  });
});

describe('resolveActorFast', () => {
  const actors = [
    { id: 4, name: 'Aeliniel', type: 'Player', subType: 'DemonHunter' },
    { id: 5, name: 'Aeliniel', type: 'Player', subType: 'DemonHunter' }, // cross-realm namesake
    { id: 6, name: 'Bramblewick', type: 'Player', subType: 'Warrior' },
  ] as never[];
  const fight = { friendlyPlayers: [4, 5, 6] } as never;
  const character = { name: 'Bramblewick', class: 'Warrior', spec: 'Arms' } as never;

  it('resolves a unique name+class match from data already fetched', () => {
    expect(resolveActorFast(actors, fight, character)).toEqual({ kind: 'ok', actorId: 6 });
  });

  it('reports ambiguity rather than picking one', () => {
    const dh = { name: 'Aeliniel', class: 'DemonHunter', spec: 'Havoc' } as never;
    expect(resolveActorFast(actors, fight, dh)).toEqual({ kind: 'ambiguous', ids: [4, 5] });
  });

  it('ignores actors who were not in the fight', () => {
    expect(resolveActorFast(actors, { friendlyPlayers: [4, 5] } as never, character)).toEqual({ kind: 'none' });
  });
});
