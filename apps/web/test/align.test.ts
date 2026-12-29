// @vitest-environment node

import { describe, expect, it } from 'vitest';
import type { DamageTakenMark, PhaseMarker } from '@raid/core';
import { alignedRow, alignToPhase, bossReference, comparePulls, phaseOptions, pullTime } from '../src/align.js';

const phase = (id: number, name: string, offsetMs: number): PhaseMarker => ({ id, name, offsetMs });

// Coiled Altar. Only the final boss cast of each pull is needed to check the reference row.
const altar = [
  { pullId: 37, durationMs: 188556, phases: [phase(2, 'P2', 128474)], bossUses: [{ offsetMs: 184131 }] },
  { pullId: 38, durationMs: 85009, phases: [], bossUses: [{ offsetMs: 77013 }] },
  {
    pullId: 39, durationMs: 407987, bossUses: [{ offsetMs: 395270 }],
    phases: [phase(2, 'P2', 100733), phase(3, 'I1', 203182), phase(4, 'P3', 241263)],
  },
  {
    pullId: 40, durationMs: 405933, bossUses: [{ offsetMs: 397186 }],
    phases: [phase(2, 'P2', 99313), phase(3, 'I1', 199924), phase(4, 'P3', 239022)],
  },
];

describe('phase alignment', () => {
  it('uses pull time when only one pull was attended, even with a previous phase selection', () => {
    const pulls = altar.map((p) => ({ ...p, players: p.pullId === 39 ? [{ actorId: 138 }] : [] }));
    const single = comparePulls(pulls, 138, '2:1');
    expect(single.options).toEqual([]);
    expect(single.alignment).toBeNull();
    expect(single.visible).toEqual([pulls[2]]);
    expect(single.maxMs).toBe(407987);
  });

  it('compares attended pulls, including empty ones, before aligning and choosing a boss reference', () => {
    const pulls = altar.map((p) => ({ ...p, players: p.pullId === 39 ? [] : [{ actorId: 138, marks: [] }] }));
    const all = comparePulls(pulls, 138, null);
    expect(all.visible.map((p) => p.pullId)).toEqual([37, 38, 40]);
    expect(all.maxMs).toBe(405933);
    const p2 = comparePulls(pulls, 138, '2:1');
    expect(p2.visible.map((p) => p.pullId)).toEqual([37, 40]);
    expect(p2.alignment).toMatchObject({ total: 3, aligned: 2 });
    expect(bossReference(p2.visible, p2.alignment)?.pullId).toBe(40);
    expect(comparePulls(pulls, 138, 'missing').visible).toEqual(all.visible);
    expect(comparePulls(pulls, null, null).visible).toEqual(pulls);
  });
  it('drops unreached pulls and shifts every player event and phase by the same amount', () => {
    const p2 = alignToPhase(altar, 2)!;
    expect(p2.deltas).toEqual(new Map([[37, 0], [39, 27741], [40, 29161]]));
    expect(p2.maxMs).toBe(435728);
    const cast = { offsetMs: 401632, durationMs: 10000, targetId: 138 };
    const row = alignedRow(altar[2]!, p2, [cast], [197822, 382018]);
    expect(row.startMs).toBe(27741);
    expect(row.durationMs).toBe(p2.maxMs);
    expect(row.phases.map((p) => p.offsetMs)).toEqual([128474, 230923, 269004]);
    expect(row.deaths).toEqual([225563, 409759]);
    expect(row.uses[0]!.offsetMs).toBe(429373);
    expect(pullTime(row.uses[0]!, row.startMs)).toEqual(cast);
    expect(alignedRow(altar[2]!, null, [cast]).uses[0]!.offsetMs).toBe(401632);
    expect(alignToPhase(altar, 5)).toBeNull();
  });

  it('preserves both ends of a Coalesced Venom window and the later fatal hit’s death link', () => {
    type Hit = Pick<DamageTakenMark, 'offsetMs' | 'durationMs' | 'hitCount' | 'deathOffsetMs'>;
    const pair: Hit = { offsetMs: 397774, durationMs: 701, hitCount: 2 };
    const lethal: Hit = { offsetMs: 407511, hitCount: 1, deathOffsetMs: 407511 };
    const row = alignedRow(altar[2]!, alignToPhase(altar, 2), [pair, lethal], [407511]);
    const mark = row.uses[0]!;
    expect(mark.offsetMs).toBe(425515);
    expect(mark.offsetMs + mark.durationMs!).toBe(426216);
    expect(row.uses[1]!.offsetMs).toBe(435252);
    expect(row.deaths).toEqual([435252]);
    expect(row.uses[1]!.deathOffsetMs).toBe(407511);
    expect(pullTime(mark, row.startMs)).toEqual(pair);
  });

  it('takes the boss row from the latest shifted end with casts, even if a different pull is longer', () => {
    expect(bossReference(altar, null)?.pullId).toBe(39);
    const intermission = alignToPhase(altar, 3)!;
    expect(intermission.anchor).toEqual(phase(3, 'I1', 203182));
    const ref = bossReference(altar, intermission)!;
    expect(ref.pullId).toBe(40);
    const boss = alignedRow(ref, intermission, ref.bossUses);
    expect(boss.durationMs).toBe(409191);
    expect(boss.uses[0]!.offsetMs).toBe(400444);
    expect(boss.phases[1]).toEqual(intermission.anchor);
    expect(bossReference([altar[2]!, { ...ref, bossUses: [] }], intermission)?.pullId).toBe(39);
    expect(bossReference(altar.slice(0, 2), intermission)).toBeUndefined();
  });

  it('aligns each Entombed Sentinels cycle separately, even with a skipped return or early wipe', () => {
    const full = {
      pullId: 12, durationMs: 339396,
      phases: [
        phase(2, 'I1', 46969), phase(1, 'P1', 60964), phase(2, 'I1', 151405),
        phase(1, 'P1', 167452), phase(2, 'I1', 261284), phase(1, 'P1', 276429),
      ],
    };
    const skipped = { pullId: 13, durationMs: 151400, phases: [phase(2, 'I1', 46000), phase(2, 'I1', 151400)] };
    const wipe = { pullId: 14, durationMs: 151404, phases: full.phases.slice(0, 2) };
    const pulls = [skipped, wipe, full];
    const options = phaseOptions(pulls);
    expect(options.map((o) => o.name)).toEqual(['I1 #1', 'P1 #2', 'I1 #2', 'P1 #3', 'I1 #3', 'P1 #4']);
    const second = options[2]!;
    expect(second.key).toBe(phaseOptions([skipped])[1]!.key);
    const alignment = alignToPhase(pulls, second)!;
    expect(alignment.anchor).toEqual(phase(2, 'I1 #2', 151405));
    expect(alignment.deltas).toEqual(new Map([[13, 5], [12, 0]]));
    expect(alignToPhase([wipe], second)).toBeNull();
  });
});
