import { describe, it, expect } from 'vitest';
import {
  deriveBossAbilities,
  explainDerivation,
  castRate,
  DEFAULT_MAX_CAST_RATE,
  type EnemyCastRow,
} from '@raid/core';

const MIN = 60_000;
const row = (p: Partial<EnemyCastRow> & Pick<EnemyCastRow, 'spellId' | 'name' | 'casts'>): EnemyCastRow => ({
  icon: 'icon',
  sourceName: 'Boss',
  sourceInstances: 1,
  ...p,
});

const base = { maxCastRate: DEFAULT_MAX_CAST_RATE, sampledDurationMs: 5 * MIN, playerSpellIds: new Set<number>() };

describe('castRate', () => {
  it('normalizes by distinct source instances, not just by duration', () => {
    // The worked example from the spec. Same cast total, opposite verdicts: 20 adds casting once
    // each is a mechanic; one boss casting 20 times is a tick effect.
    const manyAdds = row({ spellId: 1, name: 'Gravebound Advance', casts: 20, sourceInstances: 20 });
    const oneBoss = row({ spellId: 2, name: 'Lingering Frost', casts: 20, sourceInstances: 1 });
    expect(castRate(manyAdds, 5 * MIN)).toBeCloseTo(0.2);
    expect(castRate(oneBoss, 5 * MIN)).toBeCloseTo(4);
    expect(castRate(manyAdds, 5 * MIN)).toBeLessThan(castRate(oneBoss, 5 * MIN));
  });

  it('treats a zero-length sample as all-filler rather than dividing by zero', () => {
    expect(castRate(row({ spellId: 1, name: 'x', casts: 1 }), 0)).toBe(Number.POSITIVE_INFINITY);
  });
});

describe('hard filters', () => {
  it('drops developer placeholders', () => {
    // `[DNT] Murloc Wave` is a real unshipped spell seen on Nymrissa.
    const out = deriveBossAbilities([row({ spellId: 1, name: '[DNT] Murloc Wave', casts: 1 })], base);
    expect(out).toEqual([]);
  });

  it('drops melee by exact name, so abilities containing the word survive', () => {
    const out = deriveBossAbilities(
      [row({ spellId: 1, name: 'Melee', casts: 1 }), row({ spellId: 2, name: 'Melee Frenzy', casts: 1 })],
      base,
    );
    expect(out.map((a) => a.spellId)).toEqual([2]);
  });

  it('drops player spells by taxonomy id, not by source name', () => {
    // Anti-Magic Zone appeared under an `Environment` source in every encounter sampled. Dropping
    // by source name instead would also drop real Environment mechanics like Caustic Globule.
    const rows = [
      row({ spellId: 145629, name: 'Anti-Magic Zone', casts: 2, sourceName: 'Environment' }),
      row({ spellId: 1289201, name: 'Caustic Globule', casts: 2, sourceName: 'Environment' }),
    ];
    const out = deriveBossAbilities(rows, { ...base, playerSpellIds: new Set([145629]) });
    expect(out.map((a) => a.name)).toEqual(['Caustic Globule']);
  });

  it('drops an Environment player EFFECT id by name, which the id set cannot see', () => {
    // The real leak: the taxonomy knows Anti-Magic Zone as 51052 (the cast), but WCL logs the
    // Environment-sourced effect as 145629, so `playerSpellIds` never matched it.
    const rows = [
      row({ spellId: 145629, name: 'Anti-Magic Zone', casts: 2, sourceName: 'Environment' }),
      row({ spellId: 1289201, name: 'Caustic Globule', casts: 2, sourceName: 'Environment' }),
    ];
    const out = deriveBossAbilities(rows, {
      ...base,
      playerSpellIds: new Set([51052]),
      playerSpellNames: new Set(['anti-magic zone']),
    });
    expect(out.map((a) => a.name)).toEqual(['Caustic Globule']);
  });

  it('keeps a boss ability that shares a player ability name but has an NPC source', () => {
    // Zul'jan casts a boss ability literally named Guillotine, which is also a Warlock spell.
    const rows = [row({ spellId: 1283485, name: 'Guillotine', casts: 5, sourceName: "Zul'jan" })];
    const out = deriveBossAbilities(rows, { ...base, playerSpellNames: new Set(['guillotine']) });
    expect(out.map((a) => a.spellId)).toEqual([1283485]);
  });
});

describe('deriveBossAbilities', () => {
  it('keeps mechanics and drops tick effects at the calibrated threshold', () => {
    const rows = [
      row({ spellId: 1, name: 'Ritual Burn', casts: 367 }),
      row({ spellId: 2, name: 'Possession Barrage', casts: 3 }),
    ];
    expect(deriveBossAbilities(rows, base).map((a) => a.name)).toEqual(['Possession Barrage']);
  });

  it('keeps sibling ids of one mechanic, because the timeline matches casts by id', () => {
    const rows = [
      row({ spellId: 1285681, name: 'Soulcoil Ignition', casts: 2 }),
      row({ spellId: 1293664, name: 'Soulcoil Ignition', casts: 2 }),
    ];
    expect(deriveBossAbilities(rows, base)).toHaveLength(2);
  });

  it('never emits durationSec, which a cast count cannot support', () => {
    const out = deriveBossAbilities([row({ spellId: 1, name: 'Abyssal Rain', casts: 6 })], base);
    expect(out[0]).not.toHaveProperty('durationSec');
  });

  it('orders by ascending cast rate, most mechanic-like first', () => {
    const rows = [
      row({ spellId: 1, name: 'frequent', casts: 15 }),
      row({ spellId: 2, name: 'rare', casts: 1 }),
    ];
    expect(deriveBossAbilities(rows, base).map((a) => a.name)).toEqual(['rare', 'frequent']);
  });
});

describe('explainDerivation', () => {
  it('reports a reason for every reject so calibration is auditable', () => {
    const rows = [
      row({ spellId: 1, name: '[DNT] test', casts: 1 }),
      row({ spellId: 2, name: 'Melee', casts: 1 }),
      row({ spellId: 3, name: 'Divine Toll', casts: 1 }),
      row({ spellId: 4, name: 'tick', casts: 300 }),
      row({ spellId: 5, name: 'real', casts: 2 }),
    ];
    const v = explainDerivation(rows, { ...base, playerSpellIds: new Set([3]) });
    expect(v.map((x) => x.reason)).toEqual(['placeholder', 'melee', 'player-spell', 'rate', undefined]);
  });
});
