/**
 * Shared domain types for raid-analyst.
 *
 * These model the slice of the Warcraft Logs v2 GraphQL API we consume, plus the
 * normalized shapes the frontend renders. WCL event JSON is loosely typed (the API
 * returns `events.data` as opaque JSON), so we keep a permissive `WclEvent` and narrow
 * into normalized shapes in `normalize.ts`.
 */

/** How an ability is used tactically. Drives timeline color/grouping. */
export type AbilityCategory =
  | 'defensive_personal' // self-cast survival CD (Shield Wall, Barkskin, Icebound Fortitude)
  | 'defensive_external' // cast on an ally (Pain Suppression, Blessing of Sacrifice)
  | 'immunity' // full or near-full immunity (Divine Shield, Ice Block, Aspect of the Turtle)
  | 'raid_cd' // raid-wide mitigation/healing CD (Rallying Cry, Spirit Link, Barrier)
  | 'major_dps' // major offensive cooldown (Avatar, Combustion, Metamorphosis)
  | 'movement' // mobility (Blink, Heroic Leap, Roll)
  | 'interrupt' // kick/counterspell
  | 'dispel' // offensive/defensive dispel
  | 'utility' // everything else worth tracking (Battle Rez, Bloodlust, taunts, CC)
  | 'custom' // user-added via spell search, deliberately left uncategorized for now
  | 'other';

/** The broad lanes the v1 timeline groups categories into. */
export type LaneKind = 'defensive' | 'offensive' | 'utility' | 'custom';

export const CATEGORY_TO_LANE: Record<AbilityCategory, LaneKind> = {
  defensive_personal: 'defensive',
  defensive_external: 'defensive',
  immunity: 'defensive',
  raid_cd: 'defensive',
  major_dps: 'offensive',
  movement: 'utility',
  interrupt: 'utility',
  dispel: 'utility',
  utility: 'utility',
  custom: 'custom',
  other: 'utility',
};

/** A tracked ability in the taxonomy (seed lives in taxonomy.ts; editable at runtime). */
export interface AbilityDef {
  id: number; // WCL abilityGameID (== in-game spellID)
  name: string;
  category: AbilityCategory;
  /** Class token (e.g. "Warrior") when class-specific; omitted for shared/racials/items. */
  class?: string;
  /** Nominal cooldown in seconds, for "was it available" reasoning. Optional. */
  cooldownSec?: number;
  /** Buff/effect duration in seconds, for drawing active windows. Optional. */
  durationSec?: number;
  /**
   * WoW icon slug (e.g. "spell_holy_divineshield"), matching Blizzard/WCL icon naming.
   * Rendered from the Wowhead CDN; the UI falls back to a colored badge if missing/404.
   */
  icon?: string;
}

/**
 * A spell looked up from a trusted external database (Wowhead) by id or name — the result
 * the M1.5 "add ability" search shows you to pick from. Identity (name/icon) comes from
 * Wowhead, never the assistant's training memory (spec §7).
 */
export interface SpellCandidate {
  id: number; // in-game spellID
  name: string;
  icon?: string;
  /** Short flavor/description text from Wowhead, to help disambiguate same-named spells. */
  description?: string;
}

/** A combat role, used to group the roster (tanks / healers / dps). */
export type Role = 'tank' | 'healer' | 'dps';

// ---------------------------------------------------------------------------
// WCL report shapes (subset we query)
// ---------------------------------------------------------------------------

export type ActorType = 'Player' | 'Pet' | 'NPC' | 'Boss' | string;

export interface Actor {
  id: number;
  name: string;
  type: ActorType;
  /** Class token for players (from subType), e.g. "Paladin". */
  subType?: string;
  /** Pet/guardian owner id when type === "Pet". */
  petOwner?: number | null;
}

/** A single fight = one pull (or a trash segment). Many pulls share an encounterID. */
export interface Fight {
  id: number;
  encounterID: number;
  name: string;
  kill: boolean | null;
  /** Best boss % remaining (lower is better; 0 on a kill). */
  fightPercentage: number | null;
  /** ms relative to report start. */
  startTime: number;
  endTime: number;
  difficulty: number | null;
  /** Actor ids of friendly players present in this fight. */
  friendlyPlayers: number[];
  /** Boss phase transitions; `id` is the phase number (1 = pull start). */
  phaseTransitions?: Array<{ id: number; startTime: number }>;
}

/** All pulls of one encounter within a report, in chronological order. */
export interface EncounterGroup {
  encounterID: number;
  name: string;
  pulls: Fight[];
}

/** An ability as named/iconed by WCL itself (always current for the report's patch). */
export interface ReportAbility {
  gameID: number;
  name?: string;
  /** Icon slug without file extension, ready for the Wowhead CDN. */
  icon?: string;
}

export interface ReportMeta {
  code: string;
  title: string;
  /** Epoch ms of report start; event timestamps are offsets from this. */
  startTime: number;
  endTime: number;
  actors: Actor[];
  /** Ability names/icons straight from WCL masterData — current, overrides seed cosmetics. */
  abilities: ReportAbility[];
  encounters: EncounterGroup[];
}

// ---------------------------------------------------------------------------
// Raw + normalized events
// ---------------------------------------------------------------------------

/** Loose shape of an entry in `report.events.data` (fields vary by event type). */
export interface WclEvent {
  timestamp: number;
  type: string;
  sourceID?: number;
  targetID?: number;
  abilityGameID?: number;
  fight?: number;
  amount?: number;
  unmitigatedAmount?: number;
  absorbed?: number;
  overkill?: number;
  hitType?: number;
  x?: number;
  y?: number;
  mapID?: number;
  [key: string]: unknown;
}

/** A normalized cooldown/ability usage, ready for the timeline. */
export interface CooldownUse {
  pullId: number;
  actorId: number;
  abilityId: number;
  abilityName: string;
  category: AbilityCategory;
  lane: LaneKind;
  /** ms from the start of this pull. */
  offsetMs: number;
  /** Buff window length in ms, if the ability has a known duration. */
  durationMs?: number;
  /** WoW icon slug for rendering. */
  icon?: string;
}

/** One player's uses within a single pull. */
export interface PlayerPullTimeline {
  actorId: number;
  name: string;
  class?: string;
  role?: Role;
  uses: CooldownUse[];
  /** ms offsets at which this player died during the pull (for death markers). */
  deaths?: number[];
}

/** A boss phase transition within a pull. */
export interface PhaseMarker {
  name: string; // e.g. "P2", "Intermission"
  offsetMs: number;
}

/** A single pull within the encounter timeline. */
export interface TimelinePull {
  pullId: number;
  pullNumber: number;
  label: string; // e.g. "Pull 3 — Wipe (42%)" or "Pull 7 — Kill"
  kill: boolean | null;
  fightPercentage: number | null;
  durationMs: number;
  phases: PhaseMarker[];
  players: PlayerPullTimeline[];
}

/** The v1 payload: every player's cooldown usage across every pull of an encounter. */
export interface EncounterCooldownTimeline {
  encounterID: number;
  encounterName: string;
  pulls: TimelinePull[];
}
