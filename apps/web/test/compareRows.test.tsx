import { describe, it, expect, vi } from 'vitest';
import { render, screen } from '@testing-library/react';
import type { ReactNode } from 'react';
import type { CompareBoard, CompareEntry } from '@raid/core';

// Capture the rows CompareBoardRows hands to Timeline: the JSX mapping seam (uses/deaths/bands/
// startMs) is otherwise unprotected — replacing any with [] would leave the text assertions green.
const capturedRows: Array<{ id: string | number; uses: unknown[]; deaths?: number[]; bands?: unknown[]; startMs?: number; labelMain: ReactNode; labelSub: ReactNode }> = [];
vi.mock('../src/components/Timeline.js', () => ({
  Timeline: (props: { rows: typeof capturedRows }) => {
    capturedRows.length = 0;
    capturedRows.push(...props.rows);
    return (
      <div data-testid="timeline">
        {props.rows.map((r) => (
          <div key={r.id} data-testid={`tl-row-${r.id}`}>{r.labelMain}{r.labelSub}</div>
        ))}
      </div>
    );
  },
}));

import { fireEvent } from '@testing-library/react';
import { compareRowModels, CompareBoardRows, presentLanes, filterUsesByLane } from '../src/components/CompareView.js';
import type { CooldownUse, LaneKind } from '@raid/core';

/**
 * The board's row MAPPING (SPEC-MPLUS-COMPARE §6). The CompareView state-machine tests use empty
 * fixtures, so they would stay green if this mapping were deleted or reordered. These use NON-empty
 * casts/deaths/segments and assert the pure model directly.
 */

const cast = (offsetMs: number, lane: LaneKind = 'offensive'): CooldownUse => ({
  pullId: 14, actorId: 4, abilityId: 100, abilityName: 'Metamorphosis', category: 'major_dps', lane, offsetMs, icon: 'x',
});
const segment = (id: number, boss: boolean, startMs: number, endMs: number) => ({ id, name: boss ? 'Ick' : 'Dread pack', boss, encounterID: boss ? 999 : 0, kill: boss, startMs, endMs, enemyActorIds: [] });

function entry(o: {
  code: string; rank?: number; name?: string; server?: string | null; region?: string; level?: number;
  result?: 'timed' | 'over' | 'depleted'; bonus?: number; amount?: number; metric?: 'dps' | 'hps';
  startTime?: number; pinned?: boolean; uses?: number[]; deaths?: number[]; segs?: number;
}): CompareEntry {
  const uses = (o.uses ?? []).map(cast);
  const segments = Array.from({ length: o.segs ?? 0 }, (_, i) => segment(i + 1, i % 2 === 0, i * 1000, i * 1000 + 500));
  const run = {
    code: o.code, fightID: 14, dungeon: { encounterID: 10658, name: 'Pit of Saron' },
    keystone: { level: o.level ?? 23, affixes: [], result: o.result ?? 'timed', bonus: o.bonus }, segments, durationMs: 1_700_000,
  };
  const player = { actorId: 4, name: o.name ?? 'Tyz', class: 'DemonHunter', spec: 'Havoc', uses, deaths: o.deaths };
  // `server: null` models a missing realm (incomplete identity); default is a full realm so ordinary
  // repeats group.
  const server = o.server === null ? undefined : (o.server ?? 'Silvermoon');
  return o.pinned
    ? { rowId: `${o.code}:14:4`, source: { kind: 'pinned' }, run, player }
    : { rowId: `${o.code}:14:4`, source: { kind: 'ranked', ranking: { code: o.code, fightID: 14, rank: o.rank ?? 1, keyLevel: o.level ?? 23, character: { name: o.name ?? 'Tyz', server, region: o.region ?? 'EU', class: 'DemonHunter', spec: 'Havoc' }, amount: o.amount ?? 250000, metric: o.metric ?? 'dps', startTime: o.startTime } }, run, player };
}

const board = (entries: CompareEntry[], metric: 'dps' | 'hps' = 'dps'): CompareBoard => ({
  dungeon: { encounterID: 10658, name: 'Pit of Saron' }, class: 'DemonHunter', spec: 'Havoc', metric,
  season: { zoneId: 47, name: 'Mythic+ Season 1', difficultyId: 10 }, entries,
  scan: { loaded: entries.length, skipped: [], rowsScanned: 100, candidatesResolved: entries.length, predictedPointsSpent: 25, hasMorePages: true, stoppedBy: 'satisfied' },
});

describe('compareRowModels mapping', () => {
  it('carries each row\'s OWN casts, deaths, and segments (not a shared or empty set)', () => {
    const m = compareRowModels(board([entry({ code: 'A', uses: [1000, 2000], deaths: [500], segs: 3 })]));
    expect(m[0].uses.map((u) => u.offsetMs)).toEqual([1000, 2000]);
    expect(m[0].deaths).toEqual([500]);
    expect(m[0].segments).toHaveLength(3);
    expect(m[0].segments[0].boss).toBe(true); // boss/trash flag preserved for the band treatment
  });

  it('surfaces the keystone RESULT and the NAMED metric value', () => {
    const [timed, depleted] = compareRowModels(
      board([entry({ code: 'A', rank: 1, result: 'timed', bonus: 2, amount: 268000 }), entry({ code: 'B', rank: 2, result: 'depleted', name: 'X' })]),
    );
    expect(timed.resultLabel).toBe('Timed +2');
    expect(timed.metric).toBe('dps');
    expect(timed.amount).toBe(268000);
    expect(depleted.resultLabel).toBe('Depleted');
  });

  it('preserves WCL rank order and sorts a pinned run to the top', () => {
    const m = compareRowModels(board([
      entry({ code: 'B', rank: 2, name: 'B' }),
      entry({ code: 'A', rank: 1, name: 'A' }),
      entry({ code: 'P', pinned: true, name: 'Me' }),
    ]));
    expect(m.map((x) => x.name)).toEqual(['Me', 'A', 'B']); // pinned, then rank 1, then rank 2
    expect(m[0].pinned).toBe(true);
    expect(m[0].rank).toBeUndefined(); // a pinned run carries no rank/amount
    expect(m[0].amount).toBeUndefined();
  });

  it('disambiguates a REPEATED character by run start time, unique characters by rank alone', () => {
    const m = compareRowModels(board([
      entry({ code: 'A', rank: 1, name: 'Tyz', startTime: 1_783_500_000_000 }),
      entry({ code: 'B', rank: 2, name: 'Tyz', startTime: 1_783_400_000_000 }), // same character, other run
      entry({ code: 'C', rank: 3, name: 'Solo', startTime: 1_783_500_000_000 }),
    ]));
    const byName = (n: string) => m.filter((x) => x.name === n);
    const tyz = byName('Tyz');
    expect(tyz.every((x) => x.disambig != null)).toBe(true); // both repeats get a stamp
    expect(tyz[0].disambig).not.toBe(tyz[1].disambig); // and the stamps differ
    expect(byName('Solo')[0].disambig).toBeUndefined(); // unique -> rank carries identity
  });

  it('falls back to rank (no disambig) when a repeat has no start time', () => {
    const m = compareRowModels(board([
      entry({ code: 'A', rank: 1, name: 'Tyz' }), // no startTime
      entry({ code: 'B', rank: 2, name: 'Tyz' }),
    ]));
    expect(m.every((x) => x.disambig === undefined)).toBe(true);
    expect(m.map((x) => x.rank)).toEqual([1, 2]); // rank still distinguishes them
  });

  it('does NOT treat cross-realm namesakes as repeats (name alone is not identity)', () => {
    const m = compareRowModels(board([
      entry({ code: 'A', rank: 1, name: 'Tyz', server: 'Silvermoon', startTime: 1_783_500_000_000 }),
      entry({ code: 'B', rank: 2, name: 'Tyz', server: 'Draenor', startTime: 1_783_400_000_000 }), // different person
    ]));
    expect(m.every((x) => x.disambig === undefined)).toBe(true); // different characters, no disambiguation
  });

  it('does not group a repeat whose identity is incomplete (missing realm) — falls back to rank', () => {
    const m = compareRowModels(board([
      entry({ code: 'A', rank: 1, name: 'Tyz', server: null, startTime: 1_783_500_000_000 }),
      entry({ code: 'B', rank: 2, name: 'Tyz', server: null, startTime: 1_783_400_000_000 }),
    ]));
    expect(m.every((x) => x.disambig === undefined)).toBe(true);
  });

  it('degrades to rank (no throw) when a repeated character has an out-of-range start time', () => {
    // The parser only checks startTime > 0, so a corrupt value must not crash the whole board.
    const huge = 1e16; // beyond JS's ±8.64e15 ms date range -> Invalid Date
    expect(() =>
      compareRowModels(board([
        entry({ code: 'A', rank: 1, name: 'Tyz', startTime: huge }),
        entry({ code: 'B', rank: 2, name: 'Tyz', startTime: huge }),
      ])),
    ).not.toThrow();
    const m = compareRowModels(board([
      entry({ code: 'A', rank: 1, name: 'Tyz', startTime: huge }),
      entry({ code: 'B', rank: 2, name: 'Tyz', startTime: huge }),
    ]));
    expect(m.every((x) => x.disambig === undefined)).toBe(true); // fell back to rank
  });
});

describe('the rendered board (real component, non-empty fixture)', () => {
  it('shows the ranking-order caption naming the metric, and each row\'s result chip + named value', () => {
    render(
      <CompareBoardRows
        board={board([entry({ code: 'A', rank: 1, result: 'timed', bonus: 1, amount: 268000, metric: 'hps', segs: 2, uses: [1000] })], 'hps')}
      />,
    );
    expect(screen.getByText(/WCL ranking order \(key level, then HPS\)/)).toBeTruthy();
    expect(screen.getByText(/elapsed from each run's start/i)).toBeTruthy();
    expect(screen.getByText('Timed')).toBeTruthy(); // the result chip is in the real row label
    expect(screen.getByText(/268k HPS/)).toBeTruthy(); // named metric value, not a bare number
  });

  it('renders one row per entry with the class-colored player name', () => {
    render(
      <CompareBoardRows board={board([entry({ code: 'A', rank: 1, name: 'Alpha' }), entry({ code: 'B', rank: 2, name: 'Beta' })])} />,
    );
    expect(screen.getByText('Alpha')).toBeTruthy();
    expect(screen.getByText('Beta')).toBeTruthy();
  });

  it('hands Timeline the row\'s OWN casts, deaths and bands, run-start aligned', () => {
    // The second mapping seam: replacing uses/deaths/bands with [] here would pass every text
    // assertion above. This inspects the actual props CompareBoardRows gives Timeline.
    render(
      <CompareBoardRows board={board([entry({ code: 'A', rank: 1, result: 'timed', uses: [1000, 2000, 3000], deaths: [500], segs: 3 })])} />,
    );
    expect(capturedRows).toHaveLength(1);
    const row = capturedRows[0];
    expect(row.uses).toHaveLength(3); // the player's casts, not an empty set
    expect(row.deaths).toEqual([500]);
    expect(row.bands).toHaveLength(3); // one band per segment
    expect(row.startMs).toBe(0); // run-start aligned
  });

  it('renders the result chip in the result COLOR', () => {
    render(<CompareBoardRows board={board([entry({ code: 'A', rank: 1, result: 'depleted' })])} />);
    const chip = screen.getByText('Depleted');
    // keystoneResultColor('depleted') is the gray progress token.
    expect(chip.getAttribute('style')).toContain('var(--pct-gray)');
  });
});

describe('the lane filter (isolate a category across all rows)', () => {
  const mixed = (code: string, rank: number) => {
    const e = entry({ code, rank });
    e.player.uses = [cast(1000, 'offensive'), cast(2000, 'defensive'), cast(3000, 'defensive'), cast(4000, 'interrupt')];
    return e;
  };

  it('presentLanes returns only the lanes actually cast, in canonical order', () => {
    const lanes = presentLanes([{ uses: [cast(1, 'interrupt'), cast(2, 'defensive'), cast(3, 'offensive')] }]);
    // LANES order is defensive, external, raid_dr, healer, offensive, ..., interrupt, ...
    expect(lanes).toEqual(['defensive', 'offensive', 'interrupt']);
  });

  it('filterUsesByLane keeps only the active lane; All (null) keeps everything', () => {
    const uses = [cast(1, 'offensive'), cast(2, 'defensive'), cast(3, 'defensive')];
    expect(filterUsesByLane(uses, null, ['offensive', 'defensive'])).toHaveLength(3);
    expect(filterUsesByLane(uses, 'defensive', ['offensive', 'defensive'])).toHaveLength(2);
    // A lane not present on this board reads as All, never a blank isolate.
    expect(filterUsesByLane(uses, 'healer', ['offensive', 'defensive'])).toHaveLength(3);
  });

  it('clicking a lane isolates it across the board rows handed to Timeline', () => {
    let active: LaneKind | null = null;
    const { rerender } = render(
      <CompareBoardRows
        board={board([mixed('A', 1), mixed('B', 2)])}
        activeLane={active}
        onLane={(l) => (active = l)}
      />,
    );
    // Both rows start with all 4 casts.
    expect(capturedRows.every((r) => r.uses.length === 4)).toBe(true);

    // Isolate Defensive. The bar is single-select; clicking calls onLane, which the parent applies.
    fireEvent.click(screen.getByRole('button', { name: 'Defensive' }));
    expect(active).toBe('defensive');
    rerender(
      <CompareBoardRows board={board([mixed('A', 1), mixed('B', 2)])} activeLane={active} onLane={(l) => (active = l)} />,
    );
    // Every row now shows ONLY its two defensive casts — the isolate is board-wide.
    expect(capturedRows.every((r) => r.uses.length === 2)).toBe(true);
    expect(capturedRows.every((r) => (r.uses as CooldownUse[]).every((u) => u.lane === 'defensive'))).toBe(true);
  });

  it('offers no lane bar when there are no casts to filter', () => {
    render(<CompareBoardRows board={board([entry({ code: 'A', rank: 1 })])} />); // no uses
    expect(screen.queryByRole('button', { name: 'All' })).toBeNull();
  });
});
