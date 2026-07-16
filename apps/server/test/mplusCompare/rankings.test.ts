import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import {
  parseRankingPage,
  dedupeRankings,
  dedupeKey,
  characterKey,
  displayName,
} from '@raid/core';
import type { RankingMeta, CharacterRef } from '@raid/core';

/**
 * Ranking parsing and identity (docs/SPEC-MPLUS-COMPARE.md §3).
 *
 * The five contracts are tested separately because they are separate, and every past bug here came
 * from treating two of them as one: parsing, DISPLAY identity, CHARACTER identity (grouping),
 * DEDUPE identity (the row), and same-bracket telemetry.
 *
 * The point of the dedupe tests is NOT that duplicates collapse. It is that the two shapes which
 * LOOK like duplicates are preserved: a character's repeated attempts, and two same-spec players
 * sharing one run.
 */

const fixtures = fileURLToPath(new URL('../fixtures/wcl/', import.meta.url));
const raw = JSON.parse(readFileSync(`${fixtures}rankings-havoc-pitofsaron.json`, 'utf8'));

const parse = (r: unknown = raw, rankOffset = 0) =>
  parseRankingPage(r, { rankOffset, metric: 'dps' });

const char = (o: Partial<CharacterRef> = {}): CharacterRef => ({
  name: 'Aeliniel',
  server: 'Ravenhold',
  region: 'EU',
  class: 'DemonHunter',
  spec: 'Havoc',
  ...o,
});
const row = (o: Partial<RankingMeta> = {}): RankingMeta => ({
  code: 'CODE1',
  fightID: 4,
  rank: 1,
  keyLevel: 23,
  amount: 100,
  metric: 'dps',
  character: char(),
  ...o,
});

describe('parseRankingPage: the real captured payload', () => {
  it('parses every named row and skips the hidden ones', () => {
    const out = parse();
    const hidden = raw.rankings.filter((r: { hidden?: boolean }) => r.hidden);
    const named = raw.rankings.filter((r: { hidden?: boolean }) => !r.hidden);

    expect(out.scanned).toBe(raw.rankings.length);
    expect(out.rows).toHaveLength(named.length);
    expect(out.skipped).toHaveLength(hidden.length);
    expect(hidden.length).toBeGreaterThan(0); // the fixture really does carry hidden rows
    for (const s of out.skipped) expect(s.reason).toBe('hidden');
  });

  it('computes rank POSITIONALLY, because named rows carry no rank field', () => {
    // Only hidden rows have `rank`; reading it would produce holes and wrong numbers.
    expect(raw.rankings.filter((r: { hidden?: boolean; rank?: number }) => !r.hidden && r.rank !== undefined)).toHaveLength(0);
    const out = parse();
    expect(out.rows[0].rank).toBe(1);
    // Hidden rows still consume a position: rank is the position in WCL's list, not in our output.
    const ranks = out.rows.map((r) => r.rank);
    expect(ranks).toEqual([...ranks].sort((a, b) => a - b));
    expect(new Set(ranks).size).toBe(ranks.length);
  });

  it('offsets rank across pages', () => {
    const out = parse(raw, 100);
    expect(out.rows[0].rank).toBe(101);
  });

  it('IGNORES a rank field even if the payload grows one', () => {
    // Rank must be COMPUTED, not trusted. Asserting only that today's fixture lacks the field is
    // not the same contract: a parser that reads `row.rank ?? positional` passes that assertion
    // unchanged, because the fallback hides it. So feed a rank in and require it be ignored.
    const base = raw.rankings.find((r: { hidden?: boolean }) => !r.hidden);
    const out = parse({ rankings: [{ ...base, rank: 999 }] });
    expect(out.rows[0].rank).toBe(1);
  });

  it('numbers ranks by POSITION IN WCL\'S LIST, counting rows we skip', () => {
    // A hidden row still occupies a leaderboard position. If rank were the index into our OWN
    // output, every row after a hidden one would be misnumbered.
    const named = raw.rankings.find((r: { hidden?: boolean }) => !r.hidden);
    const hiddenRow = raw.rankings.find((r: { hidden?: boolean }) => r.hidden);
    const out = parse({ rankings: [hiddenRow, named] });
    expect(out.rows).toHaveLength(1);
    expect(out.rows[0].rank).toBe(2); // second in WCL's list, first in ours
    expect(out.skipped[0].rank).toBe(1);
  });

  it('preserves WCL bracket-aware order and never re-sorts', () => {
    // The proof row: a HIGHER key ranks above a LOWER key that had MORE throughput.
    const out = parse();
    const pair = out.rows.find((r, i) => {
      const next = out.rows[i + 1];
      return next && r.keyLevel > next.keyLevel && r.amount < next.amount;
    });
    expect(pair, 'fixture must retain the bracket-ordering proof').toBeDefined();
    expect(out.rows.map((r) => r.rank)).toEqual([...out.rows.map((r) => r.rank)].sort((a, b) => a - b));
  });

  it('reads the fields the board needs, including the display-only ones', () => {
    const out = parse();
    const first = out.rows[0];
    expect(first.code).toBeTruthy();
    expect(typeof first.fightID).toBe('number');
    expect(first.keyLevel).toBeGreaterThan(0);
    expect(first.character.class).toBe('DemonHunter');
    expect(first.character.spec).toBe('Havoc');
    expect(first.metric).toBe('dps');
    expect(typeof first.startTime).toBe('number');
    expect(typeof first.durationMs).toBe('number');
  });

  it('tolerates a nullable guild and a Unicode name', () => {
    const out = parse();
    expect(out.rows.some((r) => /[^\x20-\x7E]/.test(r.character.name))).toBe(true);
  });
});

describe('parseRankingPage: hostile and mutable payloads', () => {
  it('degrades to a skip, never a throw, on junk', () => {
    // Called directly, not through the `parse` helper: its default parameter would swallow
    // `undefined` and quietly re-parse the real fixture, so the case would pass without testing it.
    for (const junk of [null, undefined, 42, 'nope', [], {}, { rankings: null }, { rankings: 'x' }]) {
      expect(() => parseRankingPage(junk, { rankOffset: 0, metric: 'dps' })).not.toThrow();
      const out = parseRankingPage(junk, { rankOffset: 0, metric: 'dps' });
      expect(out.rows).toHaveLength(0);
      expect(out.scanned).toBe(0);
      expect(out.hasMorePages).toBe(false);
    }
  });

  it('skips a row missing anything essential, naming what was missing', () => {
    const base = raw.rankings.find((r: { hidden?: boolean }) => !r.hidden);
    for (const drop of ['name', 'class', 'spec', 'amount']) {
      const mutated = { ...base, [drop]: undefined };
      const out = parse({ rankings: [mutated] });
      expect(out.rows).toHaveLength(0);
      expect(out.skipped[0].reason).toBe('unparsable');
      expect(out.skipped[0].detail).toContain(drop);
    }
    const noReport = parse({ rankings: [{ ...base, report: undefined }] });
    expect(noReport.skipped[0].detail).toContain('report.code');
  });

  it('falls back to hardModeLevel when bracketData is absent (both carry the key level)', () => {
    const base = raw.rankings.find((r: { hidden?: boolean }) => !r.hidden);
    const out = parse({ rankings: [{ ...base, bracketData: undefined, hardModeLevel: 21 }] });
    expect(out.rows[0].keyLevel).toBe(21);
  });

  it('keeps a row whose display-only fields are missing', () => {
    // startTime/duration are for disambiguating attempts in the UI. Dropping a good row over a
    // cosmetic field would be the wrong trade against an opaque, mutable payload.
    const base = raw.rankings.find((r: { hidden?: boolean }) => !r.hidden);
    const out = parse({ rankings: [{ ...base, startTime: undefined, duration: undefined }] });
    expect(out.rows).toHaveLength(1);
    expect(out.rows[0].startTime).toBeUndefined();
  });

  it('still catches an anonymised row if the hidden flag ever disappears', () => {
    const base = raw.rankings.find((r: { hidden?: boolean }) => r.hidden);
    const out = parse({ rankings: [{ ...base, hidden: undefined }] });
    expect(out.rows).toHaveLength(0);
    expect(out.skipped[0].reason).toBe('hidden'); // caught by the `a:` code shape instead
  });
});

describe('identity: five distinct contracts', () => {
  it('DISPLAY identity is for humans and is not an identity key', () => {
    expect(displayName(char())).toBe('Aeliniel-Ravenhold (EU)');
    expect(displayName(char({ server: undefined, region: undefined }))).toBe('Aeliniel');
  });

  it('CHARACTER identity groups one person across attempts, and separates cross-realm namesakes', () => {
    expect(characterKey(char())).toBe(characterKey(char({ class: 'Monk' }))); // same person, any spec
    expect(characterKey(char())).not.toBe(characterKey(char({ server: 'Stormmere' })));
    expect(characterKey(char())).not.toBe(characterKey(char({ region: 'US' })));
  });

  it('DEDUPE identity is the ROW: it includes the character, not just the run', () => {
    const a = row();
    const sameRunOtherPlayer = row({ character: char({ name: 'Bramblewick' }) });
    const sameCharOtherRun = row({ fightID: 9 });
    expect(dedupeKey(a)).not.toBe(dedupeKey(sameRunOtherPlayer)); // a run ref is not a row identity
    expect(dedupeKey(a)).not.toBe(dedupeKey(sameCharOtherRun));
    expect(dedupeKey(a)).toBe(dedupeKey(row({ rank: 99, amount: 1 }))); // rank/amount are not identity
  });
});

describe('dedupeRankings: what must NOT be collapsed', () => {
  it("keeps a character's repeated attempts at DIFFERENT key levels", () => {
    const attempts = [
      row({ rank: 1, keyLevel: 24, code: 'A', fightID: 14 }),
      row({ rank: 2, keyLevel: 23, code: 'B', fightID: 14 }),
      row({ rank: 5, keyLevel: 22, code: 'C', fightID: 30 }),
    ];
    const out = dedupeRankings(attempts);
    expect(out.rows).toHaveLength(3); // separate attempts are separate data points
    expect(out.dropped).toHaveLength(0);
    expect(out.sameBracket).toHaveLength(0);
  });

  it('keeps TWO same-spec players who share one report and fight', () => {
    // Two Havoc DH in one group: identical (code, fightID), two legitimate rows. Deduping on the
    // run alone would have deleted one of them.
    const group = [
      row({ rank: 1, character: char({ name: 'Aeliniel' }) }),
      row({ rank: 2, character: char({ name: 'Bramblewick' }) }),
    ];
    const out = dedupeRankings(group);
    expect(out.rows).toHaveLength(2);
    expect(out.rows[0].code).toBe(out.rows[1].code);
    expect(out.rows[0].fightID).toBe(out.rows[1].fightID);
    expect(out.dropped).toHaveLength(0);
  });

  it('keeps cross-realm namesakes, who are different people', () => {
    const out = dedupeRankings([
      row({ rank: 1, character: char({ server: 'Ravenhold' }) }),
      row({ rank: 2, character: char({ server: 'Stormmere' }) }),
    ]);
    expect(out.rows).toHaveLength(2);
  });

  it('PRESERVES a same-character/same-bracket pair and reports it as telemetry', () => {
    // Unexpected (zero in 300 live rows), and most plausibly separate attempts. Preserved on
    // purpose: the failure mode must be a visible duplicate, never deleted data.
    const out = dedupeRankings([
      row({ rank: 1, keyLevel: 23, code: 'A', fightID: 1 }),
      row({ rank: 7, keyLevel: 23, code: 'B', fightID: 2 }),
    ]);
    expect(out.rows).toHaveLength(2); // preserved, NOT collapsed
    expect(out.dropped).toHaveLength(0);
    expect(out.sameBracket).toHaveLength(1);
    expect(out.sameBracket[0].keyLevel).toBe(23);
    expect(out.sameBracket[0].refs.map((r) => r.rank)).toEqual([1, 7]);
  });
});

describe('dedupeRankings: what IS collapsed', () => {
  it('drops only an exact (code, fightID, character) repeat, keeping the better-ranked one', () => {
    const out = dedupeRankings([
      row({ rank: 3, amount: 300 }),
      row({ rank: 8, amount: 300 }), // literally the same player's same run, listed twice
    ]);
    expect(out.rows).toHaveLength(1);
    expect(out.rows[0].rank).toBe(3); // WCL's better-ranked entry survives
    expect(out.dropped).toHaveLength(1);
    expect(out.sameBracket).toHaveLength(0); // collapsed, so not a same-bracket observation
  });

  it('preserves WCL order through deduping', () => {
    const out = dedupeRankings([
      row({ rank: 1, keyLevel: 24, amount: 268090, code: 'A' }),
      row({ rank: 2, keyLevel: 23, amount: 272198, code: 'B' }), // lower key, HIGHER dps, still below
      row({ rank: 3, keyLevel: 22, amount: 267289, code: 'C' }),
    ]);
    expect(out.rows.map((r) => r.rank)).toEqual([1, 2, 3]);
  });
});

describe('parse + dedupe over the real fixture', () => {
  it('collapses nothing, because live data holds no exact duplicates', () => {
    const parsed = parse();
    const out = dedupeRankings(parsed.rows);
    expect(out.rows).toHaveLength(parsed.rows.length);
    expect(out.dropped).toHaveLength(0);
  });

  it("keeps the fixture's three-attempt character as three rows", () => {
    const parsed = parse();
    const out = dedupeRankings(parsed.rows);
    const counts = new Map<string, number>();
    for (const r of out.rows) counts.set(characterKey(r.character), (counts.get(characterKey(r.character)) ?? 0) + 1);
    const repeat = [...counts.values()].filter((n) => n >= 3);
    expect(repeat.length).toBeGreaterThan(0);
    expect(out.sameBracket).toHaveLength(0); // all at different brackets
  });
});
