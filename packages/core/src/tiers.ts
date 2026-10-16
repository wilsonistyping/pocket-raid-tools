/**
 * Tier registry: which WCL zones/encounters belong to which raid tier, and whether that tier is
 * still under active development.
 *
 * Two jobs:
 *
 * 1. **Archive boundary.** Curated per-encounter data (boss abilities, phase labels, no-fault death
 *    mechanics) accumulates per tier and is never deleted, because a report from any tier must keep
 *    rendering exactly as it did the day it was logged. `status` records which tier we are actively
 *    building for; it does not gate lookups.
 *
 * 2. **PTR id normalization.** WCL mirrors every raid zone into a PTR/beta twin whose encounter ids
 *    are the live ids plus a fixed offset, so curation seeded from PTR logs would silently stop
 *    matching the moment real logs land. `liveEncounterID` folds a PTR id back onto its live twin.
 *
 * Everything here is sourced from WCL `worldData` at a known date, never from model memory
 * (CLAUDE.md). Encounter ORDER is deliberately not recorded: WCL lists a zone's encounters in an
 * order that does not track pull order (zone 46 interleaves three separate raids), so any ordering
 * has to come from the loaded report.
 */

/**
 * WCL's PTR/beta encounter ids are the live ids plus exactly 50,000.
 *
 * VERIFIED 2026-08-16 two ways, not inferred: zone 48 / 51 / 54 mirror zone 46 / 50 / 53 id-for-id
 * (3176 -> 53176, 3159 -> 53159, 3470 -> 53470, including the non-contiguous 3306 -> 53306), and
 * real PTR report fights carry the offset ids (report MyHmVwLj8ncbpxvW reports encounterID 53470
 * for Nek'zali, whose live id is 3470).
 */
export const PTR_ENCOUNTER_ID_OFFSET = 50_000;

export type TierStatus = 'active' | 'archived';

export interface TierDef {
  /** Stable internal key. */
  key: string;
  /** Display name of the content. */
  name: string;
  /** Live WCL zone id(s). */
  zoneIds: number[];
  /** The PTR/beta mirror zone id(s), when one exists. */
  ptrZoneIds: number[];
  status: TierStatus;
  /** Live WCL encounterIDs, keyed to name. Not in pull order (see module note). */
  encounters: Record<number, string>;
  /** Why this tier is in the state it is in. */
  note?: string;
}

/**
 * Midnight Season 1. ARCHIVED 2026-08-16: feature work stopped when patch 12.1 (Curse of Ula'tek)
 * shipped. The curated data for these encounters stays live forever so old reports keep every
 * feature they had; only new development moves on.
 */
export const MIDNIGHT_S1: TierDef = {
  key: 'midnight-s1',
  name: 'Voidspire / Dream Rift / March on Qual’Danas',
  zoneIds: [46, 50],
  ptrZoneIds: [48, 51],
  status: 'archived',
  note: 'Archived 2026-08-16 (patch 12.1). Data retained so existing reports keep full functionality.',
  encounters: {
    3159: 'Rotmire', // zone 50, Sporefall (lair)
    3176: 'Imperator Averzian',
    3177: 'Vorasius',
    3178: 'Vaelgor & Ezzorak',
    3179: 'Fallen-King Salhadaar',
    3180: 'Lightblinded Vanguard',
    3181: 'Crown of the Cosmos',
    3182: 'Belo’ren, Child of Al’ar',
    3183: 'Midnight Falls', // L'ura
    3306: 'Chimaerus, the Undreamt God',
  },
};

/**
 * Midnight Season 2, patch 12.1 "Curse of Ula'tek". The ACTIVE tier.
 *
 * Zone 53 is the live zone and 54 its PTR mirror.
 *
 * 3379 Nymrissa Wavecaller is a full member of this tier, treated no differently from the eight
 * bosses of the main instance. It is a Lair, which is simply a one-boss raid instance with its own
 * difficulty scaling (Rotmire filled the same role last tier), and WCL files it under zone 53. The
 * one fact that matters to the code below is that it has no PTR twin: it opened live first, so its
 * curation is seeded from live logs and no offset id maps onto it.
 */
export const VENOMOUS_ABYSS: TierDef = {
  key: 'venomous-abyss',
  name: 'The Venomous Abyss',
  zoneIds: [53],
  ptrZoneIds: [54],
  status: 'active',
  encounters: {
    3379: 'Nymrissa Wavecaller', // Lair (one-boss instance); no PTR twin
    3420: 'Sszorak',
    3421: 'The Twin Fangs',
    3429: 'The Coiled Altar',
    3445: 'Entombed Sentinels',
    3455: 'Vashnik the Malignant',
    3470: 'Nek’zali the Soulcoiler',
    3492: 'Ula’tek',
    3497: 'The Lost Explorers',
    // Verified 2026-10-16: worldData.zone(id: 53).encounters lists 3513 Kith'ix (tenth entry,
    // after the nine above), and report FZdJWm3GTL1RBAxj has a Heroic kill of it (fight 23).
    // Query: apps/server/scripts/check-zone-encounters.ts. No boss-row or phase curation yet.
    3513: 'Kith’ix',
  },
};

/** Newest first. */
export const TIERS: TierDef[] = [VENOMOUS_ABYSS, MIDNIGHT_S1];

/** Every live encounterID we curate data for, across all tiers. */
const CURATED_ENCOUNTER_IDS = new Set<number>(
  TIERS.flatMap((t) => Object.keys(t.encounters).map(Number)),
);

/**
 * Fold a PTR/beta encounterID onto its live twin so curation seeded from PTR logs keeps matching
 * once the tier goes live.
 *
 * Deliberately conservative: it only rewrites an id whose live twin is an encounter we actually
 * curate. A blanket `id > 50000 ? id - offset : id` would corrupt unrelated ids that are simply
 * large, which WCL hands out freely for keystone encounters (62923, 111877, 162526, 411753 are all
 * real live dungeon ids and none of them is an offset PTR id).
 */
export function liveEncounterID(encounterID: number): number {
  const live = encounterID - PTR_ENCOUNTER_ID_OFFSET;
  return CURATED_ENCOUNTER_IDS.has(live) ? live : encounterID;
}

/** The tier an encounter belongs to, accepting either a live or a PTR id. */
export function tierForEncounter(encounterID: number): TierDef | undefined {
  const live = liveEncounterID(encounterID);
  return TIERS.find((t) => live in t.encounters);
}
