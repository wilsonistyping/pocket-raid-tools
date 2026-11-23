import { describe, it, expect, beforeEach, vi } from 'vitest';
import { mkdtempSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { resolveWavesWindow, soakMark, ULATEK_REVIEW } from '@raid/core';
import type { ReviewEggLoss, ReviewPullSummary } from '@raid/core';

/**
 * The review service against sanitized real captures of report knHDMChY7Rd3JbcQ (8 Mythic pulls;
 * docs/SPEC-ULATEK-REVIEW.md "Build slices" acceptance). WCL is replaced by a stand-in that answers
 * from the fixtures and paginates like the real API. Times in comments are seconds from pull start.
 */

process.env.CACHE_DB_PATH = join(mkdtempSync(join(tmpdir(), 'prt-review-')), 'test.sqlite');

vi.mock('../../src/wcl/client.js', () => ({
  wclRequest: vi.fn(),
  isCached: vi.fn(() => false),
}));

const { wclRequest } = await import('../../src/wcl/client.js');
const queries = await import('../../src/wcl/queries.js');
const { REPORT_QUERY, REVIEW_EVENTS_QUERY } = queries;
const { weightOf } = await import('../../src/wcl/upstream.js');
const { getReviewIndex, getReviewWindow, reviewIndexFilter, stageTwoFilter, ReviewUnavailableError } =
  await import('../../src/services/review.js');
const { CODE, ENCOUNTER, MYTHIC, indexRows, loadReport, serveReviewEvents } = await import('./ulatekFixtures.js');
type FixtureReport = ReturnType<typeof loadReport>;

const mock = vi.mocked(wclRequest);
let report: FixtureReport;
let pages: { index?: number; window?: number } = {};

beforeEach(() => {
  report = loadReport();
  pages = {};
  mock.mockReset();
  mock.mockImplementation(async (query: string, variables: Record<string, unknown> = {}) => {
    if (query === REPORT_QUERY) return { reportData: { report } };
    if (query === REVIEW_EVENTS_QUERY) return serveReviewEvents(variables, pages);
    throw new Error(`unexpected query: ${query.slice(0, 60)}`);
  });
});

const pull = (pulls: ReviewPullSummary[], id: number) => pulls.find((p) => p.pullId === id)!;
const count = (losses: ReviewEggLoss[], cause: string) => losses.filter((l) => l.cause === cause).length;
/** Raw (x, y, facing) of a cast mark, back in event units, for comparing with the log. */
const raw = (m: { x?: number; y?: number; heading?: number }) =>
  [Math.round(m.x! * 100), Math.round(m.y! * 100), Math.round(-m.heading! * 100)].join(',');

describe('review index', () => {
  it('pull 2: one bump cluster at 129.23 s, two victims, each the other partner', async () => {
    const idx = await getReviewIndex(CODE, ENCOUNTER, MYTHIC, false);
    const bumps = pull(idx.pulls, 2).eggLosses.filter((l) => l.cause === 'bump');
    expect(bumps.map((b) => [b.t, b.actorId, b.partnerId, b.derived])).toEqual([
      [129226, 14, 9, undefined],
      [129256, 9, 14, undefined],
    ]);
    // Their Splash rows are 37 ms apart (one cluster).
    const splash = indexRows['2']!.filter((e) => e.abilityGameID === 1307635 && e.type === 'damage' && !e.tick);
    expect(splash.map((e) => e.targetID)).toEqual([14, 9]);
    expect(splash[1]!.timestamp - splash[0]!.timestamp).toBe(37);
  });

  it('pull 2: four wave losses over the whole pull', async () => {
    // The spec's "four wave losses": 118.68 s (wave hit 12 ms after the removal, killed) plus the
    // three the probe window held.
    const idx = await getReviewIndex(CODE, ENCOUNTER, MYTHIC, false);
    const losses = pull(idx.pulls, 2).eggLosses;
    expect(losses.filter((l) => l.cause === 'wave').map((l) => [l.t, l.actorId])).toEqual([
      [118676, 17],
      [122914, 19],
      [129357, 5],
      [129787, 1],
    ]);
    expect([count(losses, 'soak'), count(losses, 'wave'), count(losses, 'bump'), count(losses, 'death')]).toEqual([8, 4, 2, 2]);
  });

  it('pull 5: bumps at 133.74 s and 134.15 s; a wave hit that killed is a wave loss', async () => {
    const idx = await getReviewIndex(CODE, ENCOUNTER, MYTHIC, false);
    const losses = pull(idx.pulls, 5).eggLosses;
    expect(losses.filter((l) => l.cause === 'bump').map((l) => [l.t, l.actorId, l.partnerId])).toEqual([
      [133738, 14, 3], // partner 116 ms away: the 120 ms bound is inclusive
      [133852, 3, 14],
      [134165, 9, 14], // partner had already lost its Shell 409 ms earlier
    ]);
    expect(losses.find((l) => l.actorId === 19 && l.t === 134352)).toMatchObject({ cause: 'wave' });
  });

  it('pull 6: a Coil impact with Soul Constrictor 55 ms late reads as two soaks and a Coil death', async () => {
    // Whole pull (the live index response). Within the old 50 ms window these three were `unknown`.
    const idx = await getReviewIndex(CODE, ENCOUNTER, MYTHIC, false);
    const losses = pull(idx.pulls, 6).eggLosses;
    expect(losses.filter((l) => l.t >= 134_100 && l.t <= 134_120).map((l) => [l.t, l.actorId, l.cause])).toEqual([
      [134114, 3, 'soak'],
      [134115, 5, 'soak'],
      // Coils hit at +85 ms and killed (death at +89 ms): a death at a Coil impact, like pull 7 at 350.44 s.
      [134115, 14, 'death'],
    ]);
    expect(losses).toHaveLength(16);
    expect([count(losses, 'soak'), count(losses, 'wave'), count(losses, 'death'), count(losses, 'unknown')]).toEqual([10, 2, 4, 0]);
  });

  it('pulls 7 and 8: 39 carries each, no bump; 23 and 24 soaks, 15 hand-ins, one death in f7', async () => {
    const idx = await getReviewIndex(CODE, ENCOUNTER, MYTHIC, false);
    for (const [id, soaks, deaths] of [[7, 23, 1], [8, 24, 0]] as const) {
      const losses = pull(idx.pulls, id).eggLosses;
      const carries = indexRows[String(id)]!.filter((e) => e.abilityGameID === 1307612 && e.type === 'applydebuff');
      expect(carries).toHaveLength(39);
      expect(losses).toHaveLength(39);
      expect(count(losses, 'bump')).toBe(0);
      expect(count(losses, 'soak')).toBe(soaks);
      expect(count(losses, 'handIn')).toBe(15);
      expect(count(losses, 'death')).toBe(deaths);
      expect(count(losses, 'unknown')).toBe(0);
      expect(losses.some((l) => l.partnerId != null)).toBe(false); // no close pass is flagged
    }
    expect(pull(idx.pulls, 7).eggLosses.find((l) => l.cause === 'death')).toEqual({ t: 350442, actorId: 21, cause: 'death' });
  });

  it('Stage One has 8 bursts of 2 casts in pulls 7 and 8, with bursts 4 to 6 at the logged points', async () => {
    const idx = await getReviewIndex(CODE, ENCOUNTER, MYTHIC, false);
    const expected = [
      ['3960,159316,-359', '5483,155329,-315'],
      ['-9,160976,-404', '3850,151439,-272'],
      ['-3954,159287,-517', '-5585,155360,-565'],
    ];
    const times: Record<number, number[]> = { 7: [115.6, 125.7, 132.2], 8: [115.9, 126.0, 131.6] };
    for (const id of [7, 8]) {
      const p = pull(idx.pulls, id);
      const stageTwo = p.phases.find((ph) => ph.id === 2)!.offsetMs;
      const stageOne = p.waveBursts.filter((b) => b.t < stageTwo);
      expect(stageOne.map((b) => b.index)).toEqual([1, 2, 3, 4, 5, 6, 7, 8]);
      expect(stageOne.every((b) => b.casts.length === 2)).toBe(true);
      const window = stageOne.slice(3, 6);
      expect(window.map((b) => b.casts.map(raw).sort())).toEqual(expected.map((e) => [...e].sort()));
      window.forEach((b, i) => expect(b.t / 1000).toBeCloseTo(times[id]![i]!, 0));
      for (const c of window.flatMap((b) => b.casts)) expect(c).toMatchObject({ kind: 'emitterCast', abilityId: 1298570 });
    }
  });

  it('lists boss and tail casts as positioned anchors; the boss resurfaces on the side opposite the emitters', async () => {
    const idx = await getReviewIndex(CODE, ENCOUNTER, MYTHIC, false);
    const resurface = (id: number) =>
      pull(idx.pulls, id).anchors.find((m) => m.kind === 'bossCast' && m.abilityId === 1319282 && m.t > 100_000)!;
    for (const id of [7, 8]) {
      expect(resurface(id)).toMatchObject({ actorId: 24, x: -45.54, y: 1552.83, heading: 6.27 });
    }
    expect(resurface(1)).toMatchObject({ x: 45.95, y: 1553.27, heading: 3.23 }); // a layout-A pull

    const p7 = pull(idx.pulls, 7).anchors;
    expect(p7.map((m) => m.t)).toEqual([...p7.map((m) => m.t)].sort((a, b) => a - b));
    expect(p7.filter((m) => m.kind === 'tailCast').map((m) => m.abilityId)).toEqual([1308927, 1311807, 1311807, 1308927]);
    // The Stage Three boss wave cast 1292211 is included.
    expect(p7.some((m) => m.kind === 'bossCast' && m.abilityId === 1292211)).toBe(true);
    expect(p7.every((m) => m.x != null && m.y != null && m.heading != null)).toBe(true);
  });

  it('computes layouts from geometry: pulls 1, 3, 5, 6 are A and pulls 2, 4, 7, 8 are B', async () => {
    const idx = await getReviewIndex(CODE, ENCOUNTER, MYTHIC, false);
    const letter = (id: number) => pull(idx.pulls, id).waveBursts[0]!.layout;
    expect(letter(1)).toBe('A');
    expect(letter(2)).toBe('B');
    expect([3, 5, 6].map(letter)).toEqual(['A', 'A', 'A']);
    expect([4, 7, 8].map(letter)).toEqual(['B', 'B', 'B']);
    for (const p of idx.pulls) expect(new Set(p.waveBursts.map((b) => b.layout)).size).toBe(1);
  });

  it('gives a layout the same letter whatever the pull order in the report', async () => {
    // Only the layout-B pulls: under first-appearance lettering pull 7 would have become 'A'.
    report.fights = report.fights.filter((f) => f.id === 7 || f.id === 8);
    const idx = await getReviewIndex(CODE, ENCOUNTER, MYTHIC, false);
    expect(idx.pulls.map((p) => p.waveBursts[0]!.layout)).toEqual(['B', 'B']);
  });

  it('carries the waves window bounds the window route uses, and none for a pull that never reaches it', async () => {
    // Synthetic: pull 1 cut at 100 s, before the boss wave cast that opens the window.
    const p1 = report.fights.find((f) => f.id === 1)!;
    p1.endTime = p1.startTime + 100_000;
    const idx = await getReviewIndex(CODE, ENCOUNTER, MYTHIC, false);
    expect(pull(idx.pulls, 7).wavesWindow).toEqual({ startMs: 105866, endMs: 138485, burstIndexes: [4, 5, 6] });
    expect(pull(idx.pulls, 8).wavesWindow?.burstIndexes).toEqual([4, 5, 6]);
    expect(pull(idx.pulls, 1).wavesWindow).toBeUndefined();
    const w = await getReviewWindow(CODE, ENCOUNTER, 7, 'waves', undefined, MYTHIC, false);
    expect([w.startMs, w.endMs]).toEqual([105866, 138485]);
    expect(w.mapID).toBe(2610);
  });

  it('Stage Two runs 174.0 to 318.9 s in pull 7, named from the report', async () => {
    const idx = await getReviewIndex(CODE, ENCOUNTER, MYTHIC, false);
    const phases = pull(idx.pulls, 7).phases;
    expect(phases.find((p) => p.id === 2)).toEqual({ id: 2, name: 'Stage Two: Children of the Doomscale', offsetMs: 174019 });
    expect(phases.find((p) => p.id === 3)!.offsetMs).toBe(318929);
    // Mirrors the timeline: the pull-start transition (Stage One) is not listed.
    expect(phases.some((p) => p.id === 1)).toBe(false);
  });

  it('lists every pull, complete, with the built tools', async () => {
    const idx = await getReviewIndex(CODE, ENCOUNTER, MYTHIC, false);
    expect(idx).toMatchObject({ encounterID: 3492, tools: ['waves', 'eggLosses', 'stageTwo'] });
    expect(idx.pulls.map((p) => p.pullId)).toEqual([1, 2, 3, 4, 5, 6, 7, 8]);
    expect(idx.pulls.every((p) => p.complete)).toBe(true);
  });

  it('flags a pull whose fetch hit the page cap instead of truncating it silently', async () => {
    pages = { index: 100 };
    const idx = await getReviewIndex(CODE, ENCOUNTER, MYTHIC, false, { maxPages: 1 });
    expect(pull(idx.pulls, 7).complete).toBe(false); // 918 rows, 100 per page
    expect(pull(idx.pulls, 1).complete).toBe(true); // 50 rows fit in one page
  });

  it('refuses a non-Mythic difficulty and a non-review encounter', async () => {
    await expect(getReviewIndex(CODE, ENCOUNTER, 4, false)).rejects.toBeInstanceOf(ReviewUnavailableError);
    await expect(getReviewIndex(CODE, 3470, MYTHIC, false)).rejects.toBeInstanceOf(ReviewUnavailableError);
  });
});

describe('second Coils set', () => {
  it('lands at about 134.5 and 137.3 s in pulls 7 and 8', () => {
    for (const id of [7, 8]) {
      const fight = report.fights.find((f) => f.id === id)!;
      const win = resolveWavesWindow(indexRows[String(id)]!, ULATEK_REVIEW, fight)!;
      const t = win.coils.map((e) => (e.timestamp - fight.startTime) / 1000);
      expect(t).toHaveLength(2);
      expect(Math.abs(t[0]! - 134.5)).toBeLessThan(0.3);
      expect(Math.abs(t[1]! - 137.3)).toBeLessThan(0.3);
    }
  });
});

describe('soak impact', () => {
  const marks = (id: number) => {
    const fight = report.fights.find((f) => f.id === id)!;
    const rows = indexRows[String(id)]!;
    return rows
      .filter((e) => e.type === 'cast' && e.abilityGameID === 1299010)
      .slice(0, 4)
      .map((c) => soakMark(rows, ULATEK_REVIEW, c, fight.startTime));
  };
  const at = (m: { x?: number; y?: number }) => [Number(m.x!.toFixed(2)), Number(m.y!.toFixed(2))];

  it('places both Stage One sets at the constricted players, 16 to 25 yd from the Coil cast point', () => {
    // Pull 8 (layout B) and pull 6 (layout A); the cast points are the same fixed spots in both.
    expect(marks(8).map(at)).toEqual([[27.51, 1543.35], [21.81, 1566.07], [-9.32, 1530.54], [10.48, 1531.82]]);
    expect(marks(6).slice(0, 3).map(at)).toEqual([[26.96, 1542.97], [20.9, 1564.2], [-11.36, 1527.59]]);
    for (const m of [...marks(8), ...marks(6).slice(0, 3)]) {
      expect(m.derived).toBe(true);
      const d = Math.hypot(m.x! - m.npcX!, m.y! - m.npcY!);
      expect(d).toBeGreaterThan(15);
      expect(d).toBeLessThan(26);
    }
  });

  it('stays at the logged cast point, not derived, when no constricted player is positioned', () => {
    // Pull 6, 137.34 s: no Soul Constrictor row follows this cast.
    const last = marks(6)[3]!;
    expect(last).toMatchObject({ t: 137342, x: 19.89, y: 1509.56 });
    expect(last.derived).toBeUndefined();
    expect(last.npcX).toBeUndefined();
  });
});

describe('waves window', () => {
  it('resolves pull 7 from anchor events: three bursts, two soak points, every player tracked', async () => {
    const w = await getReviewWindow(CODE, ENCOUNTER, 7, 'waves', undefined, MYTHIC, false);
    // Opens 1 s before the begincast (106.866 s) of the boss wave cast that precedes burst 4.
    expect(w).toMatchObject({ tool: 'waves', pullId: 7, startMs: 105866, endMs: 138485, complete: true });

    const casts = w.marks.filter((m) => m.kind === 'emitterCast');
    expect(casts).toHaveLength(6);

    // The boss resurfacing and the tail casts inside the window, positioned and facing.
    const anchors = w.marks.filter((m) => m.kind === 'bossCast' || m.kind === 'tailCast');
    expect(anchors.map((m) => [m.kind, m.abilityId, m.t])).toEqual([
      ['tailCast', 1311807, 112881],
      ['bossCast', 1319282, 112892],
      ['tailCast', 1308927, 126904],
    ]);
    expect(anchors.every((m) => m.x != null && m.y != null && m.heading != null)).toBe(true);
    expect(casts.every((m) => m.x != null && m.y != null && m.heading != null)).toBe(true);

    const soaks = w.marks.filter((m) => m.kind === 'soak');
    expect(soaks.map((m) => m.t)).toEqual([134623, 137485]);
    // The mark is the estimated impact (centroid of the Soul Constrictor targets), the Coil NPC's
    // logged cast position rides along as npcX/npcY.
    expect(soaks.map((m) => [m.npcX, m.npcY, m.derived])).toEqual([
      [-17.45, 1510.08, true],
      [19.89, 1509.56, true],
    ]);
    expect(soaks[0]!.x).toBeCloseTo(-8.14, 2);
    expect(soaks[0]!.y).toBeCloseTo(1528.37, 2);
    expect(soaks[1]!.x).toBeCloseTo(10.01, 2);
    expect(soaks[1]!.y).toBeCloseTo(1531.44, 2);

    const hits = w.marks.filter((m) => m.kind === 'waveHit');
    expect(hits.length).toBeGreaterThan(0);
    expect(hits.every((m) => m.t >= w.startMs && m.t <= w.endMs && m.x != null)).toBe(true);
    expect(w.marks.map((m) => m.t)).toEqual([...w.marks.map((m) => m.t)].sort((a, b) => a - b));

    const fight = report.fights.find((f) => f.id === 7)!;
    expect(w.tracks).toHaveLength(fight.friendlyPlayers.length);
    expect(w.tracks.every((t) => t.kind === 'player' && t.class)).toBe(true);
    const samples = w.tracks.flatMap((t) => t.segments.flat());
    expect(samples.length).toBeGreaterThan(0);
    expect(samples.every((s) => s.t >= w.startMs && s.t <= w.endMs)).toBe(true);
    for (const s of samples) {
      expect(s.x).toBeGreaterThanOrEqual(w.bounds.minX);
      expect(s.x).toBeLessThanOrEqual(w.bounds.maxX);
      expect(s.y).toBeGreaterThanOrEqual(w.bounds.minY);
      expect(s.y).toBeLessThanOrEqual(w.bounds.maxY);
    }
  });

  it('says who carries an egg: 9 carriers at burst 4 (115.6 s) in pull 7, earlier starts kept', async () => {
    const w = await getReviewWindow(CODE, ENCOUNTER, 7, 'waves', undefined, MYTHIC, false);
    const shell = w.marks.filter((m) => m.kind === 'shellOn' || m.kind === 'shellOff');
    expect(shell.every((m) => m.abilityId === 1307612)).toBe(true);
    const carryingAt = (t: number) => {
      const on = new Set<number>();
      for (const m of shell) if (m.t <= t) (m.kind === 'shellOn' ? on.add(m.actorId!) : on.delete(m.actorId!));
      return [...on].sort((a, b) => a - b);
    };
    expect(carryingAt(115_595)).toEqual([1, 3, 5, 9, 11, 14, 17, 19, 21]);
    // Carries that began before the window keep their true time.
    expect(shell.some((m) => m.kind === 'shellOn' && m.t < w.startMs)).toBe(true);
    // Every loss inside the window carries the index's cause; the Coils at 134.6 s hatch eggs.
    const offs = shell.filter((m) => m.kind === 'shellOff');
    expect(offs.length).toBeGreaterThan(0);
    expect(offs.every((m) => m.cause === 'soak' && m.t >= w.startMs && m.t <= w.endMs)).toBe(true);
  });

  it('labels the wave-front model as measured, the same on every window', async () => {
    const model = { speedYps: 9.57, leadYards: 14.9, maxYards: 87, derived: true };
    expect((await getReviewWindow(CODE, ENCOUNTER, 7, 'waves', undefined, MYTHIC, false)).waveModel).toEqual(model);
    expect((await getReviewWindow(CODE, ENCOUNTER, 2, 'eggLosses', 0, MYTHIC, false)).waveModel).toEqual(model);
    expect((await getReviewWindow(CODE, ENCOUNTER, 7, 'stageTwo', undefined, MYTHIC, false)).waveModel).toEqual(model);
  });

  it('asks WCL for the window only: unfiltered, bounded by the resolved start and end', async () => {
    await getReviewWindow(CODE, ENCOUNTER, 7, 'waves', undefined, MYTHIC, false);
    const fight = report.fights.find((f) => f.id === 7)!;
    const calls = mock.mock.calls.filter(([q]) => q === REVIEW_EVENTS_QUERY).map(([, v]) => v as Record<string, unknown>);
    expect(calls).toContainEqual({ code: CODE, start: fight.startTime, end: fight.endTime, fightIDs: [7], filter: reviewIndexFilter(ULATEK_REVIEW) });
    expect(calls).toContainEqual({ code: CODE, start: fight.startTime + 105866, end: fight.startTime + 138485, fightIDs: [7], filter: null });
  });

  it('is incomplete when the pull ends inside the window (synthetic: pull 7 cut at 136 s)', async () => {
    // No real pull of this report ends inside the window, so the fixture's end time is cut here.
    const fight = report.fights.find((f) => f.id === 7)!;
    fight.endTime = fight.startTime + 136_000;
    const w = await getReviewWindow(CODE, ENCOUNTER, 7, 'waves', undefined, MYTHIC, false);
    expect(w.complete).toBe(false);
    expect(w.endMs).toBe(136_000);
    expect(w.marks.filter((m) => m.kind === 'soak')).toHaveLength(1);
  });

  it('is incomplete when the window query hits its page cap', async () => {
    // Only the unfiltered window query pages here (the trimmed window holds 477 rows, 100 per page),
    // so the flag can only come from the window cap, not from the anchor fetch.
    pages = { window: 100 };
    const capped = await getReviewWindow(CODE, ENCOUNTER, 7, 'waves', undefined, MYTHIC, false, { maxPages: 1 });
    expect(capped.complete).toBe(false);
    // Control: same page size, default cap, all five pages read.
    const full = await getReviewWindow(CODE, ENCOUNTER, 7, 'waves', undefined, MYTHIC, false);
    expect(full.complete).toBe(true);
  });

  it('404s unknown tools, missing bumps and pulls that never reach Stage Two', async () => {
    for (const n of [0, 1, undefined]) {
      // Pulls 7 and 8 have no bump: every n is a 404.
      await expect(getReviewWindow(CODE, ENCOUNTER, 7, 'eggLosses', n, MYTHIC, false)).rejects.toBeInstanceOf(ReviewUnavailableError);
      await expect(getReviewWindow(CODE, ENCOUNTER, 8, 'eggLosses', n, MYTHIC, false)).rejects.toBeInstanceOf(ReviewUnavailableError);
    }
    await expect(getReviewWindow(CODE, ENCOUNTER, 2, 'eggLosses', 1, MYTHIC, false)).rejects.toBeInstanceOf(ReviewUnavailableError);
    for (const id of [2, 3, 4, 5, 6]) {
      // These pulls never reach Stage Two.
      await expect(getReviewWindow(CODE, ENCOUNTER, id, 'stageTwo', undefined, MYTHIC, false)).rejects.toBeInstanceOf(ReviewUnavailableError);
    }
    await expect(getReviewWindow(CODE, ENCOUNTER, 7, 'replay', undefined, MYTHIC, false)).rejects.toBeInstanceOf(ReviewUnavailableError);
    await expect(getReviewWindow(CODE, ENCOUNTER, 99, 'waves', undefined, MYTHIC, false)).rejects.toBeInstanceOf(ReviewUnavailableError);
  });
});

describe('egg losses window', () => {
  it('lists bump clusters per pull: one in pull 2, two in pull 5, none in pulls 7 and 8', async () => {
    const idx = await getReviewIndex(CODE, ENCOUNTER, MYTHIC, false);
    expect(pull(idx.pulls, 2).bumps).toEqual([{ n: 0, t: 129233, victims: [14, 9], partnerDerived: false }]);
    expect(pull(idx.pulls, 5).bumps).toEqual([
      { n: 0, t: 133739, victims: [14, 3], partnerDerived: false },
      { n: 1, t: 134147, victims: [14, 9], partnerDerived: false },
    ]);
    expect(pull(idx.pulls, 7).bumps).toEqual([]);
    expect(pull(idx.pulls, 8).bumps).toEqual([]);
  });

  it('pull 2 n=0: 5 s before the first Splash to 1 s after the last, victims 3.9 yd apart on the rows', async () => {
    const w = await getReviewWindow(CODE, ENCOUNTER, 2, 'eggLosses', 0, MYTHIC, false);
    expect(w).toMatchObject({ tool: 'eggLosses', pullId: 2, startMs: 124233, endMs: 130270, complete: true, mapID: 2610 });
    const bumps = w.marks.filter((m) => m.kind === 'bump');
    expect(bumps.map((m) => [m.t, m.actorId])).toEqual([
      [129233, 14],
      [129270, 9],
    ]);
    expect(Math.hypot(bumps[0]!.x! - bumps[1]!.x!, bumps[0]!.y! - bumps[1]!.y!)).toBeCloseTo(3.94, 2);
    // Closest approach before the Splash rows, interpolated within each player's own samples.
    expect(w.pairs).toEqual([{ a: 14, b: 9, t: 128806, yards: 0.59, staleMs: 105, derived: true }]);
    expect(w.tracks.every((t) => t.kind === 'player')).toBe(true);
  });

  it('pull 2 n=0: who carries, with true earlier starts, and the losses with their causes', async () => {
    const w = await getReviewWindow(CODE, ENCOUNTER, 2, 'eggLosses', 0, MYTHIC, false);
    const offs = w.marks.filter((m) => m.kind === 'shellOff');
    expect(offs.map((m) => [m.t, m.actorId, m.cause])).toEqual([
      [129226, 14, 'bump'],
      [129256, 9, 'bump'],
      [129357, 5, 'wave'],
      [129787, 1, 'wave'],
    ]);
    const ons = w.marks.filter((m) => m.kind === 'shellOn');
    expect(ons.every((m) => m.t < w.startMs)).toBe(true); // every carrier picked up before the window
    expect(ons.map((m) => m.actorId)).toEqual(expect.arrayContaining([14, 9, 5, 1]));
  });

  it('pull 2 n=0: draws casts from up to 12 s before the window, other context only inside it', async () => {
    const w = await getReviewWindow(CODE, ENCOUNTER, 2, 'eggLosses', 0, MYTHIC, false);
    const emitters = w.marks.filter((m) => m.kind === 'emitterCast');
    expect(emitters.length).toBeGreaterThan(0);
    expect(emitters.every((m) => m.t >= w.startMs - 12_000 && m.t <= w.endMs)).toBe(true);
    expect(emitters.some((m) => m.t < w.startMs)).toBe(true);
    for (const kind of ['waveHit', 'bump', 'death', 'tailCast', 'bossCast'] as const) {
      expect(w.marks.filter((m) => m.kind === kind).every((m) => m.t >= w.startMs && m.t <= w.endMs), kind).toBe(true);
    }
  });

  it('pull 5: two clusters, each with its own pair', async () => {
    const first = await getReviewWindow(CODE, ENCOUNTER, 5, 'eggLosses', 0, MYTHIC, false);
    const second = await getReviewWindow(CODE, ENCOUNTER, 5, 'eggLosses', 1, MYTHIC, false);
    expect([first.startMs, first.endMs]).toEqual([128739, 134855]);
    expect([second.startMs, second.endMs]).toEqual([129147, 135167]);
    expect(first.pairs).toEqual([{ a: 14, b: 3, t: 133437, yards: 1.14, staleMs: 28, derived: true }]);
    expect(second.pairs).toEqual([{ a: 14, b: 9, t: 133801, yards: 0.68, staleMs: 18, derived: true }]);
  });
});

describe('stage two window', () => {
  const stageTwo = () => getReviewWindow(CODE, ENCOUNTER, 7, 'stageTwo', undefined, MYTHIC, false);

  it('spans phase 2 of pull 7, from one filtered query over exactly that span', async () => {
    const w = await stageTwo();
    expect(w).toMatchObject({ tool: 'stageTwo', pullId: 7, startMs: 174019, endMs: 318929, complete: true, mapID: 2610 });
    const fight = report.fights.find((f) => f.id === 7)!;
    const calls = mock.mock.calls.filter(([q]) => q === REVIEW_EVENTS_QUERY).map(([, v]) => v as Record<string, unknown>);
    expect(calls).toContainEqual({
      code: CODE,
      start: fight.startTime + 174019,
      end: fight.startTime + 318929,
      fightIDs: [7],
      filter: stageTwoFilter(ULATEK_REVIEW, ['Blightscale Spawn', 'Blightscale Spawn', 'Blightscale Spawn']),
    });
  });

  it('carries: 15 Noxious Shell and 4 Doomscale Shell inside the window', async () => {
    const w = await stageTwo();
    const n = (kind: string, ability: number) => w.marks.filter((m) => m.kind === kind && m.abilityId === ability).length;
    expect([n('shellOn', 1307612), n('shellOff', 1307612)]).toEqual([15, 15]);
    expect([n('shellOn', 1300312), n('shellOff', 1300312)]).toEqual([4, 4]);
    expect(w.marks.filter((m) => m.kind === 'shellOff' && m.abilityId === 1307612).every((m) => m.cause === 'handIn')).toBe(true);
  });

  it('every player has a track, thinned to at most one sample per 250 ms, and dense where kept', async () => {
    const w = await stageTwo();
    const players = w.tracks.filter((t) => t.kind === 'player');
    expect(players).toHaveLength(20);
    const allGaps: number[] = [];
    for (const t of players) {
      const samples = t.segments.flat();
      expect(samples.length, t.name).toBeGreaterThan(0);
      const buckets = samples.map((s) => Math.floor(s.t / 250));
      expect(new Set(buckets).size, t.name).toBe(buckets.length);
      // The fixture keeps the service's own rate from 200 to 206 s (README).
      const dense = samples.filter((s) => s.t >= 200_000 && s.t < 206_000);
      allGaps.push(...dense.slice(1).map((s, i) => s.t - dense[i]!.t));
    }
    // Over the whole phase, live, every player's median spacing is at most 296 ms; a 6 s slice is
    // too short to hold each player to that, so the slice is checked across players.
    allGaps.sort((a, b) => a - b);
    expect(allGaps[Math.floor(allGaps.length / 2)]!).toBeLessThanOrEqual(300);
  });

  it('egg tracks keyed by gameID and instance, with shield progress against a max read from the data', async () => {
    const w = await stageTwo();
    const eggs = w.tracks.filter((t) => t.kind === 'npc');
    expect(eggs).toHaveLength(17);
    expect(eggs.every((t) => t.gameID === 268121 && t.name === 'Blightscale Spawn' && t.instance != null)).toBe(true);
    expect(new Set(eggs.map((t) => t.instance)).size).toBe(17);
    expect(eggs.every((t) => t.segments.flat().every((s) => s.hp != null && s.maxHp != null))).toBe(true);

    const shield = w.marks.filter((m) => m.kind === 'eggShield');
    expect(new Set(shield.map((m) => m.instance))).toEqual(new Set([14, 16])); // the fixture keeps two eggs' absorbs
    expect(shield.every((m) => m.max === 4_618_191 && m.gameID === 268121)).toBe(true);
    for (const inst of [14, 16]) {
      const values = shield.filter((m) => m.instance === inst).map((m) => m.value!);
      expect(values).toEqual([...values].sort((a, b) => a - b));
      expect(values[values.length - 1]).toBe(4_618_191);
    }
  });

  it('links a pickup to an egg only when exactly one egg is eligible, flagged derived', async () => {
    const w = await stageTwo();
    const ons = w.marks.filter((m) => m.kind === 'shellOn' && m.abilityId === 1307612);
    // Strict: an egg already linked to an earlier pickup still counts, so 6 of 15 link.
    expect(ons.map((m) => m.eggInstance ?? null)).toEqual([null, 4, null, null, null, 18, 15, null, 14, null, null, 3, null, null, 17]);
    expect(ons.filter((m) => m.eggInstance != null).every((m) => m.derived === true && m.eggGameID === 268121)).toBe(true);
  });

  it('pull 1 ends inside Stage Two: the window runs to the pull end and is incomplete', async () => {
    const w = await getReviewWindow(CODE, ENCOUNTER, 1, 'stageTwo', undefined, MYTHIC, false);
    expect(w).toMatchObject({ startMs: 174097, endMs: 194485, complete: false });
  });
});

describe('query shape', () => {
  it('asks for resources in the review query and nowhere else', () => {
    const source = readFileSync(fileURLToPath(new URL('../../src/wcl/queries.ts', import.meta.url)), 'utf8');
    expect(source.match(/includeResources/g)?.length).toBeGreaterThan(0);
    for (const [name, value] of Object.entries(queries)) {
      if (typeof value !== 'string') continue;
      expect(value.includes('includeResources'), name).toBe(name === 'REVIEW_EVENTS_QUERY');
    }
    expect(REVIEW_EVENTS_QUERY).toMatch(/filterExpression: \$filter/);
    expect(REVIEW_EVENTS_QUERY).toMatch(/startTime: \$start/);
  });

  it('charges the measured weight for the review query', () => {
    expect(weightOf(REVIEW_EVENTS_QUERY)).toBe(2);
  });
});
