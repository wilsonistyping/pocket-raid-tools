import { describe, it, expect } from 'vitest';
import { resolvePlayerDetails } from '@raid/core';

/**
 * WCL `playerDetails` lists a role-swapper once per role bucket. Shape copied from the cached
 * response for QxhvCpGFWrPL64Rg (2026-10-16): actor 130 healed 43 fights as Preservation and ran
 * one Augmentation key at the end of the night. Reading the buckets in order and keeping the last
 * row turned them into "Dps · Augmentation Evoker".
 */
const ROLE_SWAP_NIGHT = {
  tanks: [{ id: 7, icon: 'Paladin-Protection', specs: [{ spec: 'Protection', count: 44 }] }],
  healers: [
    { id: 130, icon: 'Evoker-Preservation', specs: [{ spec: 'Preservation', count: 43 }] },
    { id: 12, icon: 'Priest-Holy', specs: [{ spec: 'Holy', count: 44 }] },
  ],
  dps: [
    { id: 130, icon: 'Evoker-Augmentation', specs: [{ spec: 'Augmentation', count: 1 }] },
    { id: 31, icon: 'Mage-Frost', specs: [{ spec: 'Frost', count: 44 }] },
  ],
};

describe('resolvePlayerDetails', () => {
  it('gives a role-swapper the role they played in most fights, not the last bucket', () => {
    const players = resolvePlayerDetails(ROLE_SWAP_NIGHT);
    expect(players.get(130)?.role).toBe('healer');
  });

  it('treats specs split across role buckets as a spec swap (class-only, comments.md #21)', () => {
    const players = resolvePlayerDetails(ROLE_SWAP_NIGHT);
    expect(players.get(130)?.spec).toBeUndefined();
    expect(players.get(130)?.entries).toHaveLength(2);
  });

  it('leaves single-role players unchanged', () => {
    const players = resolvePlayerDetails(ROLE_SWAP_NIGHT);
    expect(players.get(7)).toMatchObject({ role: 'tank', spec: 'Protection' });
    expect(players.get(12)).toMatchObject({ role: 'healer', spec: 'Holy' });
    expect(players.get(31)).toMatchObject({ role: 'dps', spec: 'Frost' });
  });

  it('keeps the earlier bucket on a tie (tank, then healer, then dps)', () => {
    // One encounter of the same night: Ruby Life Pools, run once as each spec.
    const players = resolvePlayerDetails({
      healers: [{ id: 130, icon: 'Evoker-Preservation', specs: [{ spec: 'Preservation', count: 1 }] }],
      dps: [{ id: 130, icon: 'Evoker-Augmentation', specs: [{ spec: 'Augmentation', count: 1 }] }],
    });
    expect(players.get(130)?.role).toBe('healer');
  });

  it('falls back to the icon spec when a row carries no specs', () => {
    const players = resolvePlayerDetails({ dps: [{ id: 5, icon: 'Death Knight-Unholy' }] });
    expect(players.get(5)).toMatchObject({ role: 'dps', spec: 'Unholy' });
  });

  it('tolerates a missing payload', () => {
    expect(resolvePlayerDetails(undefined).size).toBe(0);
  });
});
