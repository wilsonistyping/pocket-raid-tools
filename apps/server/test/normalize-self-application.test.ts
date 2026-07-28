import { describe, expect, it } from 'vitest';
import { normalizeCasts } from '@raid/core';
import type { AbilityDef, WclEvent } from '@raid/core';

/**
 * A press that buffs an ally AND its caster logs one cast event per recipient, so the caster's row
 * would show two markers at the same millisecond. Observed on Power Infusion in report
 * tHWrbwRdF68JxNLG (Fox -> Zhangku at 5.83s, Fox -> Fox at 5.84s).
 */

const PI: AbilityDef = { id: 10060, name: 'Power Infusion', category: 'utility', class: 'Priest' };
const BARKSKIN: AbilityDef = { id: 22812, name: 'Barkskin', category: 'defensive_personal', class: 'Druid' };
const DEATH_GRIP: AbilityDef = { id: 49576, name: 'Death Grip', category: 'taunt', class: 'DeathKnight' };

const BY_ID = new Map([PI, BARKSKIN, DEATH_GRIP].map((d) => [d.id, d]));
const resolve = (id: number): AbilityDef | undefined => BY_ID.get(id);

const PULL_START = 1_000_000;

const cast = (abilityGameID: number, sourceID: number, targetID: number, atMs: number): WclEvent => ({
  type: 'cast',
  timestamp: PULL_START + atMs,
  abilityGameID,
  sourceID,
  targetID,
});

const run = (events: WclEvent[]) => normalizeCasts(events, { pullId: 1, pullStart: PULL_START, resolve });

describe('normalizeCasts: self-application folding', () => {
  it('drops the self rider and keeps the ally-targeted marker', () => {
    const uses = run([cast(PI.id, 5, 9, 5830), cast(PI.id, 5, 5, 5840)]);
    expect(uses).toHaveLength(1);
    expect(uses[0]).toMatchObject({ abilityName: 'Power Infusion', actorId: 5, targetId: 9 });
  });

  it('folds regardless of which order the two events arrive in', () => {
    const uses = run([cast(PI.id, 5, 5, 5830), cast(PI.id, 5, 9, 5840)]);
    expect(uses.map((u) => u.targetId)).toEqual([9]);
  });

  it('folds each press independently across a pull', () => {
    const uses = run([
      cast(PI.id, 5, 9, 5830),
      cast(PI.id, 5, 5, 5840),
      cast(PI.id, 5, 9, 131_950),
      cast(PI.id, 5, 5, 131_960),
    ]);
    expect(uses.map((u) => u.offsetMs)).toEqual([5830, 131_950]);
  });

  it('keeps both priests when two cast at once', () => {
    const uses = run([
      cast(PI.id, 5, 9, 4630),
      cast(PI.id, 5, 5, 4650),
      cast(PI.id, 7, 12, 4630),
      cast(PI.id, 7, 7, 4650),
    ]);
    expect(uses.map((u) => [u.actorId, u.targetId])).toEqual([
      [5, 9],
      [7, 12],
    ]);
  });

  it('keeps a plain self-cast that has no ally-targeted sibling', () => {
    const uses = run([cast(BARKSKIN.id, 5, 5, 3000)]);
    expect(uses).toHaveLength(1);
    expect(uses[0]).toMatchObject({ abilityName: 'Barkskin', targetId: 5 });
  });

  it('keeps a self-cast alongside an unrelated ability landing at the same instant', () => {
    const uses = run([cast(BARKSKIN.id, 5, 5, 3000), cast(PI.id, 5, 9, 3005)]);
    expect(uses).toHaveLength(2);
  });

  it('keeps two real casts on different targets outside the window', () => {
    // Death Grip on two adds ~1.2s apart: genuinely two presses, neither is a self rider.
    const uses = run([cast(DEATH_GRIP.id, 5, 20, 4000), cast(DEATH_GRIP.id, 5, 21, 5200)]);
    expect(uses).toHaveLength(2);
  });

  it('keeps a self-targeted cast whose ally-targeted sibling is outside the window', () => {
    const uses = run([cast(PI.id, 5, 9, 4000), cast(PI.id, 5, 5, 4400)]);
    expect(uses).toHaveLength(2);
  });
});
