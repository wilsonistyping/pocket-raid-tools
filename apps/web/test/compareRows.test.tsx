import { describe, it, expect, vi } from 'vitest';
import { render, screen } from '@testing-library/react';
import type { ReactNode } from 'react';
import type { CompareBoard, CompareEntry } from '@raid/core';

// Capture the rows CompareBoardRows hands to Timeline: the JSX mapping seam (uses/deaths/bands/
// startMs) is otherwise unprotected — replacing any with [] would leave the text assertions green.
type CapRow = { id: string | number; uses: unknown[]; deaths?: number[]; bands?: Array<{ key: string | number; name: string; active?: boolean }>; startMs?: number; labelMain: ReactNode; labelSub: ReactNode; onLabelClick?: () => void; labelTitle?: string };
const capturedRows: CapRow[] = [];
// The focus window CompareBoardRows hands Timeline (§6 jump semantics): the segment-focus wiring is
// otherwise invisible to a text assertion.
let capturedFocus: { startMs: number; endMs: number } | null | undefined;
// The shared axis bands (if any). The compare board must pass NONE: a run's pull names on the shared
// axis would read as "everyone's Boss 2" (§6). This captures that they are never supplied.
let capturedAxisBands: unknown;
vi.mock('../src/components/Timeline.js', () => ({
  Timeline: (props: { rows: CapRow[]; focusWindow?: { startMs: number; endMs: number } | null; axisBands?: unknown }) => {
    capturedRows.length = 0;
    capturedRows.push(...props.rows);
    capturedFocus = props.focusWindow;
    capturedAxisBands = props.axisBands;
    return (
      <div data-testid="timeline">
        {props.rows.map((r) => (
          <div key={r.id} data-testid={`tl-row-${r.id}`}>{r.labelMain}{r.labelSub}</div>
        ))}
      </div>
    );
  },
}));

import { fireEvent, cleanup } from '@testing-library/react';
import { compareRowModels, CompareBoardRows, filterUsesByLane, focusWindowOf, elapsedRangeLabel, mergePinnedEntry, runsForDungeon, ownRunPlayerMatches } from '../src/components/CompareView.js';
import { eligibleKit, kitLanes } from '@raid/core';
import type { AbilityDef, CooldownUse, LaneKind } from '@raid/core';
import type { OwnRun, OwnRunPlayer } from '../src/api.js';

// A small DemonHunter/Havoc kit: offensive, a personal defensive, a raid DR, an interrupt, a shared
// (classless) consumable, a hero-tree offensive, and an off-class ability that must be excluded.
const TAX: AbilityDef[] = [
  { id: 191427, name: 'Metamorphosis', category: 'major_dps', class: 'DemonHunter', spec: 'Havoc', icon: 'a' },
  { id: 198589, name: 'Blur', category: 'defensive_personal', class: 'DemonHunter', icon: 'b' },
  { id: 196718, name: 'Darkness', category: 'raid_dr', class: 'DemonHunter', icon: 'c' },
  { id: 183752, name: 'Disrupt', category: 'interrupt', class: 'DemonHunter', icon: 'd' },
  { id: 6262, name: 'Healthstone', category: 'consumable', icon: 'h' }, // classless -> shared onto every spec
  { id: 452497, name: 'Student of Suffering', category: 'major_dps', class: 'DemonHunter', heroSpec: 'FelScarred', icon: 'f' },
  { id: 999, name: 'Frost Nova', category: 'crowd_control', class: 'Mage', icon: 'x' }, // other class -> excluded
];

/**
 * The board's row MAPPING (SPEC-MPLUS-COMPARE §6). The CompareView state-machine tests use empty
 * fixtures, so they would stay green if this mapping were deleted or reordered. These use NON-empty
 * casts/deaths/segments and assert the pure model directly.
 */

const cast = (offsetMs: number, lane: LaneKind = 'offensive', abilityId = 100): CooldownUse => ({
  pullId: 14, actorId: 4, abilityId, abilityName: 'Metamorphosis', category: 'major_dps', lane, offsetMs, icon: 'x',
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

  it('carries the source run code + fightID for drilling into the single-run view', () => {
    const m = compareRowModels(board([entry({ code: 'RPT', rank: 1 })]));
    expect(m[0]!.code).toBe('RPT');
    expect(m[0]!.fightID).toBe(14); // the entry helper's fight id
  });

  it('wires each row label to onDrill with its OWN run, and drops it when onDrill is absent', () => {
    const onDrill = vi.fn();
    render(<CompareBoardRows board={board([entry({ code: 'RPT', rank: 1, name: 'Alpha' })])} onDrill={onDrill} />);
    expect(capturedRows[0]!.labelTitle).toMatch(/Alpha/); // "Open Alpha's run"
    capturedRows[0]!.onLabelClick!();
    expect(onDrill).toHaveBeenCalledWith('RPT', 14);

    cleanup();
    render(<CompareBoardRows board={board([entry({ code: 'RPT', rank: 1 })])} />);
    expect(capturedRows[0]!.onLabelClick).toBeUndefined(); // no handler -> no drill affordance
  });

  it('mergePinnedEntry puts the pin first and dedupes a run that is both pinned and ranked', () => {
    const ranked = board([entry({ code: 'A', rank: 1 }), entry({ code: 'B', rank: 2 })]);
    const pin = entry({ code: 'C', pinned: true });
    const merged = mergePinnedEntry(ranked, pin);
    expect(merged.entries[0]).toBe(pin); // the pin leads
    expect(merged.entries).toHaveLength(3);

    // A pin whose rowId collides with a ranked row (same code:fight:actor) shows ONCE, as the pin.
    const dup = entry({ code: 'A', pinned: true }); // rowId 'A:14:4' matches the ranked A
    const merged2 = mergePinnedEntry(ranked, dup);
    expect(merged2.entries).toHaveLength(2);
    expect(merged2.entries[0]).toBe(dup);
    expect(merged2.entries.filter((e) => e.rowId === 'A:14:4')).toHaveLength(1);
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

describe('eligibleKit (the taxonomy-eligible kit, not observed casts)', () => {
  it('includes class + shared + hero-tree abilities and excludes other classes', () => {
    const kit = eligibleKit(TAX, { className: 'DemonHunter', specName: 'Havoc' });
    const names = kit.map((k) => k.abilityName).sort();
    expect(names).toContain('Blur'); // class defensive
    expect(names).toContain('Healthstone'); // classless shared consumable
    expect(names).toContain('Student of Suffering'); // hero-tree, included UNSCOPED
    expect(names).not.toContain('Frost Nova'); // other class
    expect(kit.find((k) => k.abilityName === 'Student of Suffering')?.heroTree).toBe(true);
  });

  it('normalizes a multiword spec name to the taxonomy token', () => {
    const bm: AbilityDef[] = [{ id: 1, name: 'Bestial Wrath', category: 'major_dps', class: 'Hunter', spec: 'BeastMastery', icon: 'b' }];
    // The picker gives the display form "Beast Mastery"; the taxonomy stores "BeastMastery".
    expect(eligibleKit(bm, { className: 'Hunter', specName: 'Beast Mastery' })).toHaveLength(1);
  });

  it('respects excludeSpecs', () => {
    const tax: AbilityDef[] = [{ id: 1, name: 'Interrupt', category: 'interrupt', class: 'Priest', excludeSpecs: ['Holy'], icon: 'i' }];
    expect(eligibleKit(tax, { className: 'Priest', specName: 'Shadow' })).toHaveLength(1);
    expect(eligibleKit(tax, { className: 'Priest', specName: 'Holy' })).toHaveLength(0);
  });

  it('kitLanes offers every eligible lane in canonical order, regardless of what was cast', () => {
    const kit = eligibleKit(TAX, { className: 'DemonHunter', specName: 'Havoc' });
    // defensive, raid_dr, offensive, consumable, interrupt — offered even if a player pressed none.
    expect(kitLanes(kit)).toEqual(['defensive', 'raid_dr', 'offensive', 'consumable', 'interrupt']);
  });
});

describe('the lane filter (kit-derived, surfaces non-use)', () => {
  it('filterUsesByLane keeps only the active lane; All (null) keeps everything', () => {
    const uses = [cast(1, 'offensive'), cast(2, 'defensive', 2), cast(3, 'defensive', 3)];
    const laneBy = new Map<number, LaneKind>([[2, 'defensive'], [3, 'defensive']]);
    expect(filterUsesByLane(uses, null, laneBy)).toHaveLength(3);
    expect(filterUsesByLane(uses, 'defensive', laneBy)).toHaveLength(2);
    expect(filterUsesByLane(uses, 'healer', laneBy)).toHaveLength(0); // eligible-but-unused -> EMPTY, the finding
  });

  it('matches a cast by its EFFECTIVE (kit) lane, not its raw lane — the override cases', () => {
    // Holy Divine Toll: base major_dps (raw lane offensive) but a Holy healer CD in the kit.
    // Warlock Healthstone: base consumable (raw lane consumable) but a Warlock defensive in the kit.
    const uses = [
      cast(1, 'offensive', 375576), // Divine Toll cast, raw lane offensive
      cast(2, 'consumable', 6262), // Healthstone cast, raw lane consumable
      cast(3, 'offensive', 100), // an ordinary offensive not overridden
    ];
    const laneBy = new Map<number, LaneKind>([[375576, 'healer'], [6262, 'defensive'], [100, 'offensive']]);
    expect(filterUsesByLane(uses, 'healer', laneBy).map((u) => u.abilityId)).toEqual([375576]);
    expect(filterUsesByLane(uses, 'defensive', laneBy).map((u) => u.abilityId)).toEqual([6262]);
    expect(filterUsesByLane(uses, 'offensive', laneBy).map((u) => u.abilityId)).toEqual([100]);
  });

  it('eligibleKit applies the per-spec and per-class category overrides', () => {
    const tax: AbilityDef[] = [
      // Base major_dps, but a Holy healer CD via specCategory.
      { id: 375576, name: 'Divine Toll', category: 'major_dps', class: 'Paladin', specCategory: { Holy: 'healer_cd' }, icon: 'dt' },
      // Classless consumable, but a Warlock defensive via classCategory.
      { id: 6262, name: 'Healthstone', category: 'consumable', classCategory: { Warlock: 'defensive_personal' }, icon: 'h' },
    ];
    const holy = eligibleKit(tax, { className: 'Paladin', specName: 'Holy' });
    expect(holy.find((k) => k.abilityId === 375576)?.lane).toBe('healer'); // specCategory override
    const lock = eligibleKit(tax, { className: 'Warlock', specName: 'Destruction' });
    expect(lock.find((k) => k.abilityId === 6262)?.lane).toBe('defensive'); // classCategory override
  });

  it('isolates an OVERRIDDEN-lane ability end-to-end (Holy Divine Toll into Healer)', () => {
    // A Holy board: kit is derived from board.class/spec + this taxonomy (identity of the rows is
    // irrelevant to lane filtering).
    const holyTax: AbilityDef[] = [
      { id: 375576, name: 'Divine Toll', category: 'major_dps', class: 'Paladin', specCategory: { Holy: 'healer_cd' }, icon: 'dt' },
    ];
    const e = entry({ code: 'A', rank: 1, uses: [] });
    e.player.uses = [cast(1000, 'offensive', 375576)]; // Divine Toll cast, RAW lane offensive
    const b: CompareBoard = { ...board([e]), class: 'Paladin', spec: 'Holy' };

    let active: LaneKind | null = null;
    const props = () => ({ board: b, taxonomy: holyTax, activeLane: active, onLane: (l: LaneKind | null) => (active = l) });
    const { rerender } = render(<CompareBoardRows {...props()} />);
    fireEvent.click(screen.getByRole('button', { name: 'Healer CDs' })); // the lane the override places it in
    rerender(<CompareBoardRows {...props()} />);
    // The Divine Toll cast (raw lane offensive) is KEPT under Healer via the effective mapping.
    expect(capturedRows[0].uses).toHaveLength(1);
  });

  it('offers an eligible lane nobody pressed, and isolating it yields EMPTY rows (the finding)', () => {
    // Both players pressed ONLY offensive casts; the kit still has a Defensive lane.
    const offOnly = (code: string, rank: number) => {
      const e = entry({ code, rank });
      e.player.uses = [cast(1000, 'offensive'), cast(2000, 'offensive')];
      return e;
    };
    let active: LaneKind | null = null;
    const props = () => ({ board: board([offOnly('A', 1), offOnly('B', 2)]), taxonomy: TAX, activeLane: active, onLane: (l: LaneKind | null) => (active = l) });
    const { rerender } = render(<CompareBoardRows {...props()} />);

    // Defensive is OFFERED even though nobody cast one (union-of-observed would have hidden it).
    const defBtn = screen.getByRole('button', { name: 'Defensive' });
    fireEvent.click(defBtn);
    expect(active).toBe('defensive');
    rerender(<CompareBoardRows {...props()} />);

    // Every row is now empty for Defensive — "eligible, nobody used it", the non-use signal.
    expect(capturedRows.every((r) => r.uses.length === 0)).toBe(true);
    // The eligible-kit legend surfaces the ability that was never pressed.
    expect(screen.getByText(/Eligible Defensive:/)).toBeTruthy();
  });

  it('discloses that hero-tree abilities are unscoped', () => {
    render(<CompareBoardRows board={board([entry({ code: 'A', rank: 1 })])} taxonomy={TAX} />);
    expect(screen.getByText(/Hero-tree abilities are shown unscoped/i)).toBeTruthy();
  });

  it('still offers the kit lanes when the board has zero casts', () => {
    // The OPPOSITE of union-of-observed: with a kit, an empty board still offers its lanes.
    render(<CompareBoardRows board={board([entry({ code: 'A', rank: 1 })])} taxonomy={TAX} />);
    expect(screen.getByRole('button', { name: 'All' })).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Defensive' })).toBeTruthy();
  });

  it('drops the lane filter (never the board) when the taxonomy is unavailable', () => {
    render(<CompareBoardRows board={board([entry({ code: 'A', rank: 1 })])} taxonomy={[]} />);
    expect(screen.queryByRole('button', { name: 'All' })).toBeNull();
  });

  it('shows a nonfatal "loading cooldown filters" note while the taxonomy is pending', () => {
    // Pending is distinct from an empty kit: the board renders, no lane buttons yet, a loading note.
    render(<CompareBoardRows board={board([entry({ code: 'A', rank: 1, name: 'Alpha' })])} taxonomy={[]} taxonomyLoading />);
    expect(screen.getByText(/loading cooldown filters/i)).toBeTruthy();
    expect(screen.getByText('Alpha')).toBeTruthy(); // board still rendered
    expect(screen.queryByRole('button', { name: 'All' })).toBeNull(); // no lanes until the kit loads
  });

  it('shows a nonfatal "cooldown filters unavailable" note with retry when the taxonomy FAILED', () => {
    // A load FAILURE is distinct from an empty kit: the board stays usable (rows still render) and a
    // retry is offered, rather than silently presenting "no kit".
    const onRetryTaxonomy = vi.fn();
    render(
      <CompareBoardRows
        board={board([entry({ code: 'A', rank: 1, name: 'Alpha' })])}
        taxonomy={[]}
        taxonomyFailed
        onRetryTaxonomy={onRetryTaxonomy}
      />,
    );
    expect(screen.getByText(/cooldown filters unavailable/i)).toBeTruthy();
    expect(screen.getByText('Alpha')).toBeTruthy(); // board still rendered, not blanked
    fireEvent.click(screen.getByRole('button', { name: /retry/i }));
    expect(onRetryTaxonomy).toHaveBeenCalledTimes(1);
  });
});

describe('own-run entry helpers (§9c)', () => {
  const run = (fightID: number, enc: number): OwnRun =>
    ({ fightID, dungeon: { encounterID: enc, name: `D${enc}` }, keyLevel: 20, durationMs: 1000, startTime: 1 });
  const pl = (o: Partial<OwnRunPlayer>): OwnRunPlayer => ({ actorId: 4, name: 'X', class: 'DemonHunter', spec: 'Havoc', ...o });

  it('runsForDungeon keeps only the selected dungeon (the board is one dungeon)', () => {
    expect(runsForDungeon([run(1, 10658), run(2, 999), run(3, 10658)], 10658).map((r) => r.fightID)).toEqual([1, 3]);
    expect(runsForDungeon([run(2, 999)], 10658)).toEqual([]); // none of this dungeon
  });

  it('ownRunPlayerMatches needs class AND spec; spec compares whitespace-insensitively', () => {
    expect(ownRunPlayerMatches(pl({}), 'DemonHunter', 'Havoc')).toBe(true);
    expect(ownRunPlayerMatches(pl({ spec: 'Vengeance' }), 'DemonHunter', 'Havoc')).toBe(false); // wrong spec
    expect(ownRunPlayerMatches(pl({ class: 'Warrior' }), 'DemonHunter', 'Havoc')).toBe(false); // wrong class
    // Multiword: the picker's "Beast Mastery" vs a fight-scoped "BeastMastery" token.
    expect(ownRunPlayerMatches(pl({ class: 'Hunter', spec: 'BeastMastery' }), 'Hunter', 'Beast Mastery')).toBe(true);
    expect(ownRunPlayerMatches(pl({ spec: undefined }), 'DemonHunter', 'Havoc')).toBe(false); // no spec -> no match
  });
});

describe('segment focus / jump (§6: one global elapsed window, run-start alignment)', () => {
  const mkSeg = (id: number, name: string, boss: boolean, startMs: number, endMs: number) =>
    ({ id, name, boss, encounterID: boss ? 999 : 0, kill: boss, startMs, endMs, enemyActorIds: [] });

  it('focusWindowOf resolves a run-scoped selection to its elapsed window; null (never throws) otherwise', () => {
    const models = compareRowModels(board([entry({ code: 'A', rank: 1, segs: 3 })]));
    const rowId = models[0]!.rowId;
    expect(focusWindowOf(models, null)).toBeNull();
    expect(focusWindowOf(models, { rowId, segId: 2 })).toEqual({ startMs: 1000, endMs: 1500 });
    expect(focusWindowOf(models, { rowId, segId: 999 })).toBeNull(); // stale segId -> null
    expect(focusWindowOf(models, { rowId: 'gone', segId: 2 })).toBeNull(); // stale run -> null
  });

  it('elapsedRangeLabel names the window in elapsed time, never a pull name', () => {
    expect(elapsedRangeLabel({ startMs: 250000, endMs: 362000 })).toBe('4:10 to 6:02 elapsed');
  });

  it('the rail lists runs -> pulls; picking a pull sets ONE elapsed window across all rows and toggles off', () => {
    const a = entry({ code: 'A', rank: 1, name: 'Alpha', segs: 1 });
    a.run.segments = [mkSeg(1, 'Ick', true, 0, 120000), mkSeg(2, 'Dread pack', false, 250000, 362000)];
    const b = entry({ code: 'B', rank: 2, name: 'Beta', segs: 1 });
    b.run.segments = [mkSeg(1, 'Trench', true, 0, 90000)];
    render(<CompareBoardRows board={board([a, b])} />);

    expect(capturedFocus == null).toBe(true);
    // The shared axis is never given pull-name bands (that would read as "everyone's Boss 2").
    expect(capturedAxisBands).toBeUndefined();
    // Pulls are hidden until their run is expanded (accordion rail).
    expect(screen.queryByRole('button', { name: /Dread pack/ })).toBeNull();

    // Expand Alpha, pick its trash pull (250000–362000).
    fireEvent.click(screen.getByRole('button', { name: /Alpha/ }));
    fireEvent.click(screen.getByRole('button', { name: /Dread pack/ }));
    expect(capturedFocus).toEqual({ startMs: 250000, endMs: 362000 });
    expect(screen.getByText('4:10 to 6:02 elapsed')).toBeTruthy(); // elapsed-only focus label
    expect(capturedAxisBands).toBeUndefined(); // still no shared-axis pull names

    // Only Alpha's focused band lights up; Beta's bands are never active (no cross-row mislabel).
    expect(capturedRows[0]!.bands?.find((bd) => bd.key === 2)?.active).toBe(true);
    expect(capturedRows[0]!.bands?.find((bd) => bd.key === 1)?.active).toBe(false);
    expect(capturedRows[1]!.bands?.every((bd) => !bd.active)).toBe(true);

    // Re-clicking the focused pull returns to the full run.
    fireEvent.click(screen.getByRole('button', { name: /Dread pack/ }));
    expect(capturedFocus == null).toBe(true);
  });

  it('"Full run" clears an active focus', () => {
    const a = entry({ code: 'A', rank: 1, name: 'Alpha', segs: 1 });
    a.run.segments = [mkSeg(1, 'Ick', true, 0, 120000)];
    render(<CompareBoardRows board={board([a])} />);
    fireEvent.click(screen.getByRole('button', { name: /Alpha/ }));
    fireEvent.click(screen.getByRole('button', { name: /Ick/ }));
    expect(capturedFocus).toEqual({ startMs: 0, endMs: 120000 });
    fireEvent.click(screen.getByRole('button', { name: /full run/i }));
    expect(capturedFocus == null).toBe(true);
  });

  it('omits a run with no segments from the rail', () => {
    const a = entry({ code: 'A', rank: 1, name: 'Alpha', segs: 0 }); // no segments
    render(<CompareBoardRows board={board([a])} />);
    expect(screen.queryByLabelText('Focus a segment window')).toBeNull();
  });
});
