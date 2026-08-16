import { describe, it, expect } from 'vitest';
import {
  liveEncounterID,
  tierForEncounter,
  bossAbilitiesFor,
  phaseLabel,
  PTR_ENCOUNTER_ID_OFFSET,
  MIDNIGHT_S1,
  VENOMOUS_ABYSS,
} from '@raid/core';

/**
 * The tier registry's whole job is that curation seeded from PTR logs keeps matching once a tier
 * goes live, WITHOUT rewriting unrelated encounter ids that merely happen to be large.
 */
describe('liveEncounterID', () => {
  it('folds a PTR id onto its live twin for curated encounters', () => {
    // Verified against real PTR report fights (see tiers.ts).
    expect(liveEncounterID(53470)).toBe(3470); // Nek'zali the Soulcoiler
    expect(liveEncounterID(53420)).toBe(3420); // Sszorak
    expect(liveEncounterID(53183)).toBe(3183); // Midnight Falls, archived tier
    expect(liveEncounterID(53306)).toBe(3306); // non-contiguous live id
  });

  it('leaves live ids untouched', () => {
    expect(liveEncounterID(3470)).toBe(3470);
    expect(liveEncounterID(3183)).toBe(3183);
  });

  it('does NOT rewrite large ids that are not offset PTR ids', () => {
    // Real live keystone encounter ids. A blanket `id - 50000` would corrupt every one of these.
    for (const id of [62923, 111877, 162526, 411753, 112521, 61762]) {
      expect(liveEncounterID(id)).toBe(id);
    }
  });

  it('only rewrites ids whose live twin is actually curated', () => {
    const uncurated = 99_999 + PTR_ENCOUNTER_ID_OFFSET;
    expect(liveEncounterID(uncurated)).toBe(uncurated);
  });
});

describe('tier registry', () => {
  it('keeps the Season 1 tier archived but still resolvable', () => {
    expect(MIDNIGHT_S1.status).toBe('archived');
    expect(tierForEncounter(3183)?.key).toBe('midnight-s1');
  });

  it('marks The Venomous Abyss active and resolves it from a PTR id', () => {
    expect(VENOMOUS_ABYSS.status).toBe('active');
    expect(tierForEncounter(53470)?.key).toBe('venomous-abyss');
  });
});

describe('curation survives the archive boundary', () => {
  it('still serves boss abilities for the archived tier', () => {
    // The point of archiving: old reports lose nothing.
    expect(bossAbilitiesFor(3183).length).toBeGreaterThan(0);
    expect(bossAbilitiesFor(3159).length).toBeGreaterThan(0);
  });

  it('still serves archived phase-label overrides', () => {
    expect(phaseLabel(3183, 2)).toBe('I1');
    expect(phaseLabel(3183, 3)).toBe('P2');
  });

  it('serves the same curation for a live id and its PTR id', () => {
    expect(bossAbilitiesFor(53470)).toEqual(bossAbilitiesFor(3470));
    expect(bossAbilitiesFor(53470).length).toBeGreaterThan(0);
    expect(phaseLabel(53183, 2)).toBe(phaseLabel(3183, 2));
  });

  it('falls back to an empty whitelist for encounters with no pulls sampled yet', () => {
    expect(bossAbilitiesFor(3445)).toEqual([]); // Entombed Sentinels
    expect(bossAbilitiesFor(3492)).toEqual([]); // Ula'tek
  });

  it('treats the Nymrissa Lair as a full member of the active tier', () => {
    // A one-boss instance is still a Season 2 boss: same tier, same curation, no special casing.
    expect(tierForEncounter(3379)?.key).toBe('venomous-abyss');
    expect(bossAbilitiesFor(3379).length).toBeGreaterThan(0);
  });
});
