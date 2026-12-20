/**
 * Shared domain types for Pocket Raid Tools (PRT).
 *
 * These model the slice of the Warcraft Logs v2 GraphQL API we consume, plus the
 * normalized shapes the frontend renders. WCL event JSON is loosely typed (the API
 * returns `events.data` as opaque JSON), so we keep a permissive `WclEvent` and narrow
 * into normalized shapes in `normalize.ts`.
 */

/** How an ability is used tactically. Drives timeline color/grouping. */
export type AbilityCategory =
  | 'defensive_personal' // self-cast survival CD (Shield Wall, Barkskin, Icebound Fortitude)
  | 'defensive_external' // cast on an ally (Pain Suppression, Blessing of Sacrifice) — the Externals section
  | 'immunity' // full or near-full immunity (Divine Shield, Ice Block, Aspect of the Turtle)
  | 'raid_dr' // group damage reduction (Rallying Cry, Anti-Magic Zone, Darkness, Zephyr, Aura Mastery)
  | 'healer_cd' // healer throughput/raid-heal cooldown (Divine Hymn, Tranquility, Revival, Rewind)
  | 'major_dps' // major offensive (DPS) cooldown (Avatar, Combustion, Metamorphosis)
  | 'movement' // personal mobility (Blink, Heroic Leap, Roll) — a Utility sub-group (#32)
  | 'raid_movement' // group mobility granted to allies (Stampeding Roar, Wind Rush Totem, Time Spiral): a Utility sub-group
  | 'interrupt' // kick/counterspell
  | 'dispel' // offensive/defensive dispel — a Utility sub-group (#32)
  | 'crowd_control' // CC on enemies (stuns, fears, roots, knockbacks) — a Utility sub-group (#32)
  | 'taunt' // taunts / threat grips (Taunt, Hand of Reckoning, Death Grip) — a Utility sub-group (#32)
  | 'battle_rez' // combat resurrection (Rebirth, Raise Ally, Soulstone): a Utility sub-group
  | 'lust' // the 30% haste raid buff, any source (Bloodlust, Time Warp, Primal Rage): a Utility sub-group
  | 'rotational' // fires on cooldown as part of a rotation, not as a decision (Fire Breath, Dream
  // Breath, Thunder Focus Tea). Worth having available, too frequent to show by default, so this is
  // the one category that starts hidden (see DEFAULT_HIDDEN_CATEGORIES): a Utility sub-group
  | 'consumable' // pots / healthstones (health pot, power pot, Healthstone) — its own section (#30)
  | 'trinket' // on-use trinket presses, class-less, per tier (docs/SPEC-TRINKETS.md); never overlaid uncast
  | 'utility' // misc utility worth tracking (Battle Rez, Bloodlust, Innervate) — the Utility "Misc" sub-group
  | 'custom' // user-added via spell search, deliberately left uncategorized for now
  | 'other';

/** The broad lanes the v1 timeline groups categories into (each a toggleable filter section). */
export type LaneKind =
  | 'defensive' // personal defensives + immunities
  | 'external' // externals cast on an ally
  | 'raid_dr' // group damage-reduction cooldowns
  | 'healer' // healer cooldowns
  | 'offensive' // DPS cooldowns
  | 'consumable' // pots / healthstones
  | 'trinket' // on-use trinkets; folded into the Cooldowns tab
  | 'interrupt'
  | 'utility'
  | 'custom';

export const CATEGORY_TO_LANE: Record<AbilityCategory, LaneKind> = {
  defensive_personal: 'defensive',
  immunity: 'defensive',
  defensive_external: 'external',
  raid_dr: 'raid_dr',
  healer_cd: 'healer',
  major_dps: 'offensive',
  consumable: 'consumable',
  trinket: 'trinket',
  movement: 'utility',
  raid_movement: 'utility',
  interrupt: 'interrupt',
  dispel: 'utility',
  crowd_control: 'utility',
  taunt: 'utility',
  battle_rez: 'utility',
  lust: 'utility',
  rotational: 'utility',
  utility: 'utility',
  custom: 'custom',
  other: 'utility',
};

/**
 * Sub-groups within the Utility lane, in display order (#32). Each is a top-level toggle inside the
 * expanded Utility lane: enabling one (e.g. "Dispels") flips every ability of that category across
 * all classes. `other` folds into Misc alongside `utility`.
 */
export const UTILITY_SUBTYPES: Array<{ category: AbilityCategory; label: string }> = [
  { category: 'crowd_control', label: 'Crowd Control' },
  { category: 'movement', label: 'Movement' },
  { category: 'raid_movement', label: 'Raid Movement' },
  { category: 'dispel', label: 'Dispels' },
  { category: 'taunt', label: 'Taunts' },
  { category: 'battle_rez', label: 'Battle Rez' },
  { category: 'lust', label: 'Lust' },
  { category: 'rotational', label: 'Rotational' },
  { category: 'utility', label: 'Misc' },
];

/**
 * Categories whose abilities start hidden, so entering a tab doesn't bury the tactical casts under
 * rotational noise. The group still lists them dimmed, one click from visible: the filter stays
 * fully in view, nothing is silently dropped.
 *
 * Measured on report tHWrbwRdF68JxNLG (37 pulls, 97 min of combat): Dream Breath fired 4.0x per
 * minute per caster, Thunder Focus Tea 2.6x, Fire Breath 1.6x, against 0.5x for Stampeding Roar and
 * 0.1x for Rebirth. Fire Breath alone put 456 markers on that one encounter.
 */
export const DEFAULT_HIDDEN_CATEGORIES: ReadonlySet<AbilityCategory> = new Set<AbilityCategory>([
  'rotational',
]);

/** A tracked ability in the taxonomy (seed lives in taxonomy.ts; editable at runtime). */
export interface AbilityDef {
  id: number; // WCL abilityGameID (== in-game spellID)
  name: string;
  category: AbilityCategory;
  /** Class token (e.g. "Warrior") when class-specific; omitted for shared/racials/items. */
  class?: string;
  /**
   * Spec token (e.g. "Feral", "Guardian") when the ability belongs to a single spec — e.g. the
   * per-spec Incarnations. Omitted for class-wide abilities. Scopes the player-header kit so a
   * spec only sees its own version.
   */
  spec?: string;
  /**
   * Specs to *exclude* from a class-wide ability's kit (the inverse of `spec`). For abilities most
   * specs share but one or two should not see — e.g. interrupts hidden from a class's healer spec
   * (Rebuke off Holy, Spear Hand Strike off Mistweaver). Mutually exclusive with `spec` in practice.
   */
  excludeSpecs?: string[];
  /**
   * Hero-talent requirement: a hero-spec token (e.g. "ConduitOfTheCelestials") when the ability is
   * only available to players in that hero-talent tree. In the full-kit overlay it is an AND-gate on
   * top of the class/spec rules: when the player's hero spec is KNOWN (captured from WCL talents) the
   * ability shows only if it matches; when unknown (older logs without talent data) the gate is
   * skipped and the class/spec rules (e.g. {@link excludeSpecs}) approximate it. Scoped per
   * {@link Actor.heroSpec}. See `HERO_SPECS` for the curated trees + detection.
   */
  heroSpec?: string;
  /**
   * Per-spec category override: when a spell's tactical role differs by spec, remap its category for
   * those specs (e.g. Divine Toll is a DPS cooldown for Ret/Prot but a healer cooldown for Holy).
   * The base `category` applies to any spec not listed here.
   */
  specCategory?: Record<string, AbilityCategory>;
  /**
   * Per-class category override (the class-token analogue of {@link specCategory}). For a shared
   * (class-less) ability whose role differs for one class — e.g. Healthstone is a `consumable` for
   * everyone but a `defensive_personal` for Warlocks, who make it (#30). `specCategory` wins over
   * this; both fall back to the base `category`.
   */
  classCategory?: Record<string, AbilityCategory>;
  /**
   * Other spell ids that fold into this one entry — different rarities/qualities/variants of the same
   * thing that should share a single marker, icon, and filter toggle (function over type, #30). E.g.
   * one "Health Potion" entry catches every health-potion item id. Casts of an alias resolve to this
   * def (its `id`/name/icon win, with no WCL-masterData cosmetic override, so the fold holds), and the
   * cast query is widened to include the alias ids.
   */
  aliases?: number[];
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

/** An item's rich Wowhead tooltip — the M4.0 gear table's name + hover card. */
export interface ItemTooltip {
  id: number; // in-game itemID
  name: string;
  /** Wowhead quality index (used for the tooltip only; chrome stays grayscale). */
  quality?: number;
  icon?: string;
  /** Wowhead's tooltip HTML (a self-contained `<table>` block). */
  tooltip: string;
}

/** A spell's rich Wowhead tooltip, rendered in the interactive filter-lane tooltip (comments.md #14). */
export interface SpellTooltip {
  id: number; // in-game spellID
  name: string;
  icon?: string;
  /** Wowhead's tooltip HTML (a self-contained `<table>` block) — injected into the floating tooltip. */
  tooltip: string;
}

/** A combat role, used to group the roster (tanks / healers / dps). */
export type Role = 'tank' | 'healer' | 'dps';

// ---------------------------------------------------------------------------
// Recent reports (history of opened logs) — comments.md #18
// ---------------------------------------------------------------------------

/**
 * A previously-opened report, persisted server-side so the history survives across devices for
 * the small team. Display fields are denormalized at open time so the recents list paints with
 * no extra WCL call (honoring the overview-first, <100ms landing).
 */
export interface RecentReport {
  code: string;
  title: string;
  /** Guild that uploaded the report, when known (populated once guild capture lands). */
  guildName?: string;
  /** WCL zone/raid name, when known. */
  zoneName?: string;
  /** Epoch ms of the report's bounds. */
  startTime: number;
  endTime: number;
  bossCount: number;
  pullCount: number;
  killCount: number;
  /** Epoch ms the report was last opened in the app — drives recents ordering. */
  lastOpenedAt: number;
}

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
  /**
   * Spec name across the report (e.g. "Blood", "BeastMastery"), from WCL playerDetails. Spaces
   * are stripped so it composes with the class token as a `Class-Spec` key. Undefined when the
   * player ran multiple specs in the report, so the UI falls back to the class icon.
   */
  spec?: string;
  /**
   * Hero-talent tree token (e.g. "ConduitOfTheCelestials"), detected from the player's WCL talent
   * loadout (`combatantInfo.talents`) via `HERO_SPECS`. Undefined when the log carries no talent
   * data or the player runs no recognized hero tree — callers then fall back to class/spec scoping.
   */
  heroSpec?: string;
  /**
   * WCL's curated per-NPC icon as a Wowhead CDN slug (from the actor `icon` field's
   * `custom-icon-*` form). Only notable enemies have one; undefined for players, pets, and
   * mobs WCL left on the generic "NPC" placeholder.
   */
  iconSlug?: string;
  /** Pet/guardian owner id when type === "Pet". */
  petOwner?: number | null;
  /**
   * In-game creature/npc id for NPC/Boss actors (WCL masterData `gameID`). Report actor
   * `id` is what events carry as sourceID; `gameID` is what filterExpressions match on
   * (`source.id in (...)` — verified live 2026-07-09, SPEC-MPLUS §3).
   */
  gameID?: number | null;
}

/** WCL difficulty id for a Mythic+ keystone run (verified live 2026-07-09). */
export const MYTHIC_PLUS_DIFFICULTY = 10;

/**
 * One segment of a keystone run, straight off WCL `fight.dungeonPulls`: a trash pack
 * (encounterID 0, named after its notable mob) or a boss (journal encounterID).
 * Times are report-relative ms, same basis as the parent fight.
 */
export interface DungeonPull {
  id: number;
  encounterID: number;
  name: string;
  kill: boolean | null;
  startTime: number;
  endTime: number;
  /** The pull's full mob roster, from WCL `dungeonPulls[].enemyNPCs` (may be absent on odd uploads). */
  enemyNPCs?: DungeonPullNPC[] | null;
}

/**
 * One creature of a dungeon pull's roster (WCL `ReportDungeonPullNPC`). Instance ids are
 * per-creature counters across the run; the min..max range spans the instances present in
 * this pull, so `max - min + 1` is the pull's head-count for that creature.
 */
export interface DungeonPullNPC {
  /** In-game creature id (same id space as `Actor.gameID`). */
  gameID: number;
  minimumInstanceID?: number | null;
  maximumInstanceID?: number | null;
}

/** A single fight = one pull (or a trash segment). Many pulls share an encounterID. */
export interface Fight {
  id: number;
  /** Only false certifies that WCL has received the entire fight. */
  inProgress?: boolean | null;
  encounterID: number;
  name: string;
  kill: boolean | null;
  /**
   * WCL's phase-weighted overall fight progress remaining (lower is better; 0 on a kill).
   * On multi-phase fights this is NOT the boss's HP — use `bossPercentage` for that.
   */
  fightPercentage: number | null;
  /**
   * The boss's actual health % when the fight ended — what the WCL site shows per pull.
   * Diverges from `fightPercentage` on phase-weighted fights (e.g. a boss that resets to
   * 100% in its final phase). Optional: absent on fixtures/caches fetched before this field.
   */
  bossPercentage?: number | null;
  /** ms relative to report start. */
  startTime: number;
  endTime: number;
  difficulty: number | null;
  /** Actor ids of friendly players present in this fight. */
  friendlyPlayers: number[];
  /** Boss phase transitions; `id` is the phase number (1 = pull start). Absent on M+ runs. */
  phaseTransitions?: Array<{ id: number; startTime: number }>;
  /** Keystone level for an M+ run (difficulty 10); absent otherwise. */
  keystoneLevel?: number;
  /** WCL affix ids for the run (names/icons joined server-side from gameData). */
  keystoneAffixes?: number[];
  /** Timer result: 1..3 when the key was timed (+1/+2/+3); null/absent when not. */
  keystoneBonus?: number;
  /** Clear time in ms for a completed run; absent when depleted/abandoned. */
  keystoneTime?: number;
  /** The dungeon zone name from `fight.gameZone` (e.g. "Pit of Saron"). */
  gameZoneName?: string;
  /** The run's pack/boss segments (M+ only; may be sparse on odd uploads). */
  dungeonPulls?: DungeonPull[];
}

/**
 * All pulls of one encounter AT ONE DIFFICULTY within a report, in chronological order. WCL gives
 * every difficulty of a boss the same encounterID, so a report that kills Heroic then progs Mythic
 * holds two groups with one encounterID; `(encounterID, difficulty)` is the group's identity.
 */
export interface EncounterGroup {
  encounterID: number;
  /** WCL difficulty id shared by every pull in the group (null only when WCL omits it). */
  difficulty: number | null;
  name: string;
  /** 'dungeon' when the pulls are Mythic+ keystone runs (difficulty 10); 'raid' otherwise. */
  kind: 'raid' | 'dungeon';
  pulls: Fight[];
}

/** An ability as named/iconed by WCL itself (always current for the report's patch). */
export interface ReportAbility {
  gameID: number;
  name?: string;
  /** Icon slug without file extension, ready for the Wowhead CDN. */
  icon?: string;
}

/** The guild that uploaded a report (when it was a guild upload, not a personal log). */
export interface GuildRef {
  id: number;
  name: string;
  /** WCL server slug + region slug — the keys needed to query the guild's reports. */
  serverSlug?: string;
  serverRegion?: string;
}

/** A guild captured from an opened report, for the guild picker (extends GuildRef with recency). */
export interface Guild extends GuildRef {
  /** Epoch ms the guild was last seen on an opened report. */
  lastSeenAt: number;
  /** Linked guilds surface their latest public reports on the landing page. */
  linked?: boolean;
}

/** One public report in a guild's report list (WCL `reportData.reports`). */
export interface GuildReportRow {
  code: string;
  title: string;
  /** Epoch ms bounds of the report. */
  startTime: number;
  endTime: number;
  zoneName?: string;
}

/** A page of a guild's PUBLIC reports. Private uploads are not visible to client-credentials auth. */
export interface GuildReportsPage {
  reports: GuildReportRow[];
  total: number;
  hasMorePages: boolean;
  page: number;
}

export interface ReportMeta {
  /** Overview omits actors and abilities. The first encounter returns the complete report. */
  playersDeferred?: true;
  /** WCL upload counters and a fingerprint of the fight list, including unfinished fights. */
  revision?: number;
  segments?: number;
  snapshot?: string;
  code: string;
  title: string;
  /** Epoch ms of report start; event timestamps are offsets from this. */
  startTime: number;
  endTime: number;
  actors: Actor[];
  /** Ability names/icons straight from WCL masterData — current, overrides seed cosmetics. */
  abilities: ReportAbility[];
  encounters: EncounterGroup[];
  /** Uploading guild, when the report is a guild log (absent for personal/anonymous uploads). */
  guild?: GuildRef;
  /** WCL zone/raid name (e.g. the current raid tier). */
  zoneName?: string;
  /**
   * Affix names/icons for every affix id appearing on the report's keystone runs, joined
   * server-side from WCL gameData (SPEC-MPLUS §5). Absent when the report has no M+ runs.
   */
  affixes?: AffixRef[];
  /**
   * WCL's name for each phase, by encounterID then phase transition id
   * (e.g. "Stage One: Serpent's Bargain"). Absent phases fall back to `phaseLabel`.
   */
  phaseNames?: Record<number, Record<number, string>>;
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
  /** Raid casts merged across distinct enemies. Includes the first cast's actorId. */
  casterIds?: number[];
  abilityId: number;
  abilityName: string;
  category: AbilityCategory;
  lane: LaneKind;
  /** ms from the start of this pull. */
  offsetMs: number;
  /** Buff window length in ms, if the ability has a known duration. */
  durationMs?: number;
  /** WoW icon slug for rendering. For a folded consumable this is the *actual variant's* icon (e.g.
      Light's Potential vs Potion of Recklessness), even though `abilityId` is the canonical fold. */
  icon?: string;
  /**
   * The actual spell id that logged this cast, when it differs from `abilityId` — i.e. a folded
   * consumable variant (Light's Potential casting under the canonical "Power Potion"). Lets the marker
   * show the variant's own tooltip while `abilityId` stays canonical for grouping/filtering. Absent
   * for normal (un-folded) casts.
   */
  variantId?: number;
  /**
   * Target actor id for a *targeted* cast (e.g. an external like Pain Suppression cast on an
   * ally). Absent / equal to the caster for self-casts. M2 uses this to attribute externals
   * received by a dying player.
   */
  targetId?: number;
}

/** One player's uses within a single pull. */
export interface PlayerPullTimeline {
  actorId: number;
  name: string;
  class?: string;
  /** Spec name when the player ran a single spec this report; else undefined (class fallback). */
  spec?: string;
  /** Hero-talent tree token (see {@link Actor.heroSpec}); undefined when undetected. */
  heroSpec?: string;
  role?: Role;
  uses: CooldownUse[];
  /** ms offsets at which this player died during the pull (for death markers). */
  deaths?: number[];
}

/** A boss phase transition within a pull. */
export interface PhaseMarker {
  /** WCL phase id (1-based, chronological) — order by this, not by parsing `name`. */
  id: number;
  name: string; // e.g. "P2", "Intermission"
  offsetMs: number;
}

/** A keystone affix, joined server-side from WCL gameData (never hardcoded). */
export interface AffixRef {
  id: number;
  name: string;
  /** Icon slug without extension, ready for the Wowhead CDN. */
  icon?: string;
}

/** How a keystone run ended. */
export type KeystoneResult = 'timed' | 'over' | 'depleted';

/** Run identity for a dungeon TimelinePull (M+ only). */
export interface KeystoneInfo {
  level: number;
  affixes: AffixRef[];
  result: KeystoneResult;
  /** +1/+2/+3 when timed. */
  bonus?: number;
  /** Clear time ms when completed. */
  timeMs?: number;
}

/**
 * One pack/boss segment of a keystone run, pull-relative — the M+ analog of a PhaseMarker.
 * Boss segments render as green marquee bands and expand to an enemy ability row.
 */
export interface SegmentMarker {
  /** WCL dungeon-pull id (unique within the run). */
  id: number;
  name: string;
  /** True for a boss segment (journal encounterID != 0). */
  boss: boolean;
  /** Boss journal encounter id; 0 for trash. */
  encounterID: number;
  kill: boolean | null;
  /** ms from run start. */
  startMs: number;
  endMs: number;
  /**
   * Enemy actor ids whose casts belong to this segment's expandable row: the boss for a
   * boss segment, the namesake lieutenant(s) for trash. Empty when unresolved (row hidden).
   */
  enemyActorIds: number[];
  /**
   * The segment's full mob roster (every creature in the pull, not just the namesake) —
   * the ruler's hover detail. Absent when WCL sent no `enemyNPCs` for the pull.
   */
  enemies?: SegmentEnemy[];
}

/** One mob of a segment's roster: creature id, name resolved from masterData, head-count. */
export interface SegmentEnemy {
  gameID: number;
  name: string;
  /** How many of this creature were in the pull (from the instance-id range; min 1). */
  count: number;
  /** WCL's curated icon slug for this creature (see Actor.iconSlug); absent for generic mobs. */
  icon?: string;
  /**
   * In-game model display id, joined server-side from the MDT dungeon dataset — keys the
   * Wowhead model-viewer portrait thumb for mobs WCL left without a curated icon. Absent
   * when MDT has no entry (off-route mobs) or the join was skipped/failed.
   */
  displayId?: number;
}

/** A single pull within the encounter timeline. */
export interface TimelinePull {
  pullId: number;
  pullNumber: number;
  label: string; // e.g. "Pull 3 — Wipe (42%)" or "Pull 7 — Kill"
  kill: boolean | null;
  fightPercentage: number | null;
  /** Boss HP % at fight end (see {@link Fight.bossPercentage}); prefer for display. */
  bossPercentage?: number | null;
  durationMs: number;
  phases: PhaseMarker[];
  players: PlayerPullTimeline[];
  /**
   * The boss's tracked major-ability casts this pull (comments.md #11), reusing the CooldownUse
   * shape so the timeline renders them like any other cast row. `actorId` is the casting enemy
   * (boss/add); `category`/`lane` are nominal ('other'/'utility') — boss casts aren't lane-filtered.
   * Empty when the encounter has no tracked boss abilities (see core `bossAbilities.ts`).
   * For a dungeon run this instead holds the run's boss + lieutenant casts (SPEC-MPLUS §4);
   * the client clips them to a segment's window when that segment is expanded.
   */
  bossUses: CooldownUse[];
  /** Pack/boss segments of a keystone run (M+ only; the phase analog). */
  segments?: SegmentMarker[];
  /** Keystone identity (M+ only): level, affixes, timed/over/depleted. */
  keystone?: KeystoneInfo;
}

/** The v1 payload: every player's cooldown usage across every pull of an encounter. */
export interface EncounterCooldownTimeline {
  encounterID: number;
  encounterName: string;
  pulls: TimelinePull[];
  /**
   * How the Boss row was produced (`docs/SPEC-BOSS-ROW-AUTO.md` §7). `curated` is the hand-checked
   * whitelist. `derived` comes from this report's enemy casts. Absent when no abilities are
   * tracked or for dungeons, which scope enemy casts by NPC.
   */
  bossRowSource?: 'curated' | 'derived';
}

/** The report, when requested, is the same snapshot used to build this timeline. */
export interface EncounterCooldownResponse extends EncounterCooldownTimeline {
  report?: ReportMeta;
}

/** All pull positions, phases and roster entries are known. Only the listed pulls have events. */
export interface EncounterCooldownPreview extends EncounterCooldownTimeline {
  readyPullIds: number[];
}

/** A streamed raid load starts with a preview and ends with a complete replacement or an error. */
export type CooldownFrame =
  | { type: 'preview'; timeline: EncounterCooldownPreview }
  | { type: 'complete'; timeline: EncounterCooldownResponse }
  | { type: 'error'; error: string };

// ---------------------------------------------------------------------------
// M2 — death analysis (see docs/SPEC-M2.md)
// ---------------------------------------------------------------------------

/** The fatal hit, from the WCL Deaths table's killingBlow + the lethal event. */
export interface KillingBlow {
  abilityId: number;
  abilityName: string;
  icon?: string;
  /** Boss/add that dealt it. */
  sourceId?: number;
  sourceName?: string;
  sourceInstance?: number;
  /** WCL names a death-save aura whose expiry delayed the death marker. */
  deathSave?: string;
  /** Time of impact, which can precede the death marker. */
  offsetMs?: number;
  /** Damage of the lethal hit, when resolvable from the death-window events. */
  amount?: number;
  absorbed?: number;
  unmitigated?: number;
  /** How far past 0 hp the blow landed — a burst-size signal. */
  overkill?: number;
}

/** One ability's contribution to the damage that killed the player (death-window aggregate). */
export interface DamageSourceEntry {
  abilityId: number;
  abilityName: string;
  icon?: string;
  sourceName?: string;
  /** Total damage this ability dealt the victim in the death window. */
  total: number;
}

/** One entry in the pre-death damage sequence (detail tier, from DamageTaken events). */
export interface DamageTakenEntry {
  /** ms from pull start (consistent with CooldownUse.offsetMs). */
  offsetMs: number;
  /** ms before the death — convenience for the pre-death strip. */
  msBeforeDeath: number;
  abilityId: number;
  abilityName: string;
  icon?: string;
  sourceId?: number;
  sourceInstance?: number;
  sourceName?: string;
  amount: number;
  unmitigated?: number;
  absorbed?: number;
  overkill?: number;
}

/** How a survival tool relates to the death. */
export type DefenseKind = 'personal' | 'external' | 'immunity' | 'raid_cd' | 'absorb' | 'unknown';

/** A logged aura or cast, or a possible option backed by this player's own casts. */
export interface DefenseUse {
  abilityId: number;
  name: string;
  icon?: string;
  kind: DefenseKind;
  state: 'active' | 'cast' | 'possible';
  fromActorId?: number;
  fromActorName?: string;
  /** Time from the cast to the fatal hit, falling back to the death time. */
  sinceLastUseMs?: number;
  /** Nominal taxonomy cooldown. Charges, resets and modifiers are not in the cast log. */
  cooldownMs?: number;
  /** Evidence for an uncast option: the same player used it with an identical logged build. */
  observedPull?: number;
}

/** An explainable preventability finding — a fact, never a black-box score. */
export type SignalSeverity = 'info' | 'warn' | 'crit';
export interface PreventabilitySignal {
  /** Stable key, e.g. 'personal_defensive_unused'. */
  code: string;
  severity: SignalSeverity;
  /** Short human label. */
  label: string;
  /** One-line elaboration with the numbers. */
  detail?: string;
}

/** The log does not establish preventability. Only explicit encounter exemptions are scored. */
export type Preventability = 'no_fault' | 'unknown';

/** A reconstructed death. List tier fills identity/killing-blow/cheap signals; detail tier the rest. */
export interface DeathReport {
  /** Stable id: `${pullId}:${actorId}:${offsetMs}`. */
  key: string;
  pullId: number;
  pullNumber: number;
  actorId: number;
  name: string;
  class?: string;
  /** Spec on this pull, falling back to a single-spec report. */
  spec?: string;
  role?: Role;
  /** Death time from pull start. */
  offsetMs: number;
  /** Phase label at death (from phaseTransitions), e.g. "P2". */
  phase?: string;
  killingBlow?: KillingBlow;
  /** Top damage sources in the death window (list tier). */
  damageBreakdown: DamageSourceEntry[];
  /** Embedded lethal sequence, extended by the scoped damage query in detail. */
  recentDamage: DamageTakenEntry[];
  /** Last death this pull, to keep the previous life out of the damage and aura history. */
  previousDeathMs?: number;
  /** Cast evidence in both tiers, enriched with auras in detail. */
  defenses: DefenseUse[];
  signals: PreventabilitySignal[];
  preventability: Preventability;
  /** True once the detail tier has populated recentDamage/defenses/full signals. */
  detailed: boolean;
}

/** List-tier payload: every death of an encounter, chronological. */
export interface EncounterDeaths {
  encounterID: number;
  encounterName: string;
  /** Last pull in the same snapshot as the list, even when nobody died on it. */
  latestPullId?: number;
  deaths: DeathReport[];
  /**
   * Total deaths WCL reported for the encounter. Equals `deaths.length` under normal coverage;
   * if a query cap ever drops some, the UI surfaces the gap (spec: no silent truncation).
   */
  totalDeaths: number;
}

// ---------------------------------------------------------------------------
// M3.1 — damage-taken timeline (see docs/SPEC-M3.md)
// ---------------------------------------------------------------------------

/**
 * One damage-taken instance on a player within a pull, OR a coalesced DoT window (`hitCount > 1`).
 * `kind: 'damage'` discriminates it from {@link CooldownUse} on the shared Timeline marker union, so
 * the same icon-at-offset renderer draws both. A coalesced window sums the ticks and carries a
 * `durationMs` span (drawn as the faint duration bar) — see `normalizeDamageTaken`.
 */
export interface DamageTakenMark {
  kind: 'damage';
  pullId: number;
  /** The friendly victim (WCL `targetID` under the Friendlies perspective). */
  actorId: number;
  /** The damage-effect spellID — NOT necessarily the cast id of the boss ability (SPEC-M3 §5). */
  abilityId: number;
  abilityName: string;
  /** WoW icon slug (from WCL masterData; current per patch). */
  icon?: string;
  /** ms from pull start (the first hit's offset, for a coalesced window). */
  offsetMs: number;
  /** Damage taken (post-mitigation, post-absorb); summed over a coalesced window. */
  amount: number;
  /** Pre-mitigation amount, when present; summed over a coalesced window. */
  unmitigatedAmount?: number;
  /** Shield-eaten portion; a fully-absorbed hit (amount 0, absorbed > 0) still registers. Summed. */
  absorbed?: number;
  /** Excess damage. A cheat death can log overkill without a corresponding death. */
  overkill?: number;
  /** Matched death marker, in original pull time even on a phase-aligned axis. */
  deathOffsetMs?: number;
  /** 1 for a discrete hit; N for a coalesced DoT window. */
  hitCount: number;
  /** Tick-window span (ms) when coalesced (drawn as the faint bar); absent for a single hit. */
  durationMs?: number;
  /** Fraction of the victim's max HP at impact. A multi-hit window can exceed one. */
  hpPctMax?: number;
  /** The source actor (boss / NPC / environment) that dealt it. */
  sourceId?: number;
  sourceName?: string;
}

/**
 * One damage effect in WCL's encounter-wide DamageTaken table viewed by ability.
 */
export interface DamageMechanic {
  /** The damage-effect spellID. */
  abilityId: number;
  name: string;
  icon?: string;
  /** WCL's encounter-wide DamageTaken table total, used to rank effects. */
  total: number;
  /** Distinct players hit. Only known once the hit stream has loaded. */
  victimCount?: number;
  /**
   * Default-selected in the picker: name-matched against the encounter's boss-cast whitelist
   * (`bossAbilities.ts`) OR among the top mechanics by total (excluding melee/auto). SPEC-M3 §5.
   */
  marquee?: boolean;
}

/** One player's damage-taken marks within a single pull (parallels {@link PlayerPullTimeline}). */
export interface PlayerPullDamage {
  actorId: number;
  name: string;
  class?: string;
  spec?: string;
  heroSpec?: string;
  role?: Role;
  marks: DamageTakenMark[];
  /** ms offsets at which this player died (reuses the timeline's death markers). */
  deaths?: number[];
}

/** One pull's damage timeline (parallels {@link TimelinePull}). */
export interface PullDamageTimeline {
  pullId: number;
  pullNumber: number;
  label: string;
  kill: boolean | null;
  fightPercentage: number | null;
  /** Boss HP % at fight end (see {@link Fight.bossPercentage}); prefer for display. */
  bossPercentage?: number | null;
  durationMs: number;
  phases: PhaseMarker[];
  players: PlayerPullDamage[];
  /** The boss-cast reference row (#11), reused as-is from the cooldown timeline for context. */
  bossUses: CooldownUse[];
}

/**
 * The M3.1 payload: the encounter's damage-mechanic list (always present, for the picker) plus, for
 * the requested mechanic ids, every player's marks across every pull.
 */
export interface EncounterDamageTimeline {
  encounterID: number;
  encounterName: string;
  /** Tier-1 ranked mechanic list. */
  mechanics: DamageMechanic[];
  /** Per-pull timelines; `players[].marks` populated only for the requested ability ids. */
  pulls: PullDamageTimeline[];
}

// ---------------------------------------------------------------------------
// M4.0 — player summary page (see docs/SPEC-PLAYER-SUMMARY.md)
// ---------------------------------------------------------------------------

/** Report-wide summary for one actor (the M4.0 Player Summary page payload). */
export interface PlayerSummary {
  actorId: number;
  name: string;
  /** WCL class token, no spaces. */
  class?: string;
  spec?: string;
  heroSpec?: string;
  role?: Role;
  totals: PlayerSummaryTotals;
  /** Gear + stats snapshot (§1a); absent when the log carries no combatantinfo events. */
  loadout?: PlayerLoadout;
  /** One per encounter attended, in report order. */
  encounters: PlayerEncounterSummary[];
}

export interface PlayerSummaryTotals {
  pullsAttended: number;
  /** Pulls in the encounters they attended at least once. */
  pullsTotal: number;
  deaths: number;
  noFaultDeaths: number;
  /** Sum of min(first death, pull duration) across attended pulls ("until first death"). */
  timeAliveMs: number;
  /** Sum of attended pull durations. */
  timeTotalMs: number;
  consumables: ConsumableCounts;
  kicks: number;
}

export interface PlayerEncounterSummary {
  encounterID: number;
  encounterName: string;
  difficulty?: number;
  pullsAttended: number;
  pullsTotal: number;
  /** Kills among the player's attended pulls. */
  kills: number;
  deaths: PlayerDeathBrief[];
  /** Per tracked ability in the player's kit (cast + uncast overlay), consumables excluded. */
  kit: KitUsage[];
  /** Top mechanics by damage taken, descending (from the M3 DamageTaken table entry). */
  damageTaken: MechanicTaken[];
  consumables: ConsumableCounts;
  kicks: number;
}

/** One tracked ability's usage across a player's attended pulls of an encounter. */
export interface KitUsage {
  abilityId: number;
  abilityName: string;
  icon?: string;
  /** Effective category for this player (spec/class overrides applied). */
  category: AbilityCategory;
  lane: LaneKind;
  casts: number;
  /** casts / pullsAttended. */
  castsPerPull: number;
  /** From the taxonomy; absent => readiness omitted (no fabricated precision). */
  cooldownSec?: number;
  /**
   * Estimated fraction (0..1) of possible uses actually cast — §5 formula; short pulls count only
   * when the ability was cast in them. Absent when cooldownSec is unknown or no pull was long
   * enough to allow a use.
   */
  readinessPct?: number;
  /** Median first-cast offset across pulls where it was cast — a consistency signal. */
  medianFirstCastMs?: number;
}

/** One mechanic's damage taken by the player across an encounter. */
export interface MechanicTaken {
  abilityId: number;
  abilityName: string;
  icon?: string;
  total: number;
}

/** Casts of the canonical folded consumables (#30), keyed semantically. */
export interface ConsumableCounts {
  healthPotions: number;
  healthstones: number;
  powerPotions: number;
  manaPotions: number;
}

export interface PlayerDeathBrief {
  pullId: number;
  pullNumber: number;
  offsetMs: number;
  /** Stable DeathReport key (`pullId:actorId:offsetMs`) for opening the death drawer. */
  deathKey: string;
  killingBlowId?: number;
  killingBlowName?: string;
  killingBlowIcon?: string;
  /** Curated no-fault verdict (raid-wide wipe mechanic), as the Deaths view shows it. */
  noFault: boolean;
}

/** Gear + stats snapshot from the latest attended pull's combatantinfo event (§1a). */
export interface PlayerLoadout {
  /** Which pull the snapshot came from. */
  pullNumber: number;
  encounterID: number;
  encounterName: string;
  /** Mean of equipped ilvls; shirt/tabard/empty (ilvl <= 1) excluded. */
  avgItemLevel: number;
  stats: PlayerStatBlock;
  /** Equipped-slot order as WCL sends it. */
  gear: PlayerGearItem[];
  /**
   * The rendered talent trees: WCL's raw `talentTree` node ids mapped through a versioned
   * community trait-tree dataset (Raidbots talents.json). Absent when the dataset fetch fails or
   * the spec/nodes don't resolve — the UI simply omits the band (no fabricated trees).
   */
  talents?: PlayerTalents;
}

/** One side of a choice node (both sides are shown split on unpicked choice nodes). */
export interface TalentChoiceView {
  name: string;
  icon?: string;
  spellId?: number;
}

/** One node in a rendered talent tree (selected AND unselected — the full tree shape). */
export interface TalentNodeView {
  nodeId: number;
  /** Chosen entry's name for selected choice nodes; the node/first entry's name otherwise. */
  name: string;
  icon?: string;
  /** In-game spellID of the shown entry — drives the shared Wowhead tooltip. */
  spellId?: number;
  /** Points the player put in (0 = unselected; free/granted nodes count as max). */
  rank: number;
  maxRanks: number;
  /** 'single' | 'choice' | dataset passthrough. */
  type: string;
  /** Shown entry's kind per the dataset — 'active' (square) vs 'passive' (circle). */
  entryType?: string;
  /** Choice nodes: every selectable entry in dataset order (drives the split render). */
  choices?: TalentChoiceView[];
  /** Tree-local grid coordinates in 600-unit dataset cells (float; origin at the tree's min). */
  x: number;
  y: number;
  /** Downstream node ids, for drawing edges. */
  next: number[];
}

export interface TalentTreeView {
  nodes: TalentNodeView[];
  /** Grid extents in cells (max of x / y). */
  maxX: number;
  maxY: number;
}

/** The three talent panes of the WCL reference: class + spec trees, plus the chosen hero tree. */
export interface PlayerTalents {
  classTree: TalentTreeView;
  specTree: TalentTreeView;
  heroTree?: TalentTreeView;
  /** e.g. "Wildstalker" — the chosen hero subtree's name. */
  heroTreeName?: string;
  /**
   * Game texture-atlas name of the class/spec talent background splash (one wide image: class art
   * on the left half, spec art on the right), e.g. "talents-background-druid-feral". Derived from
   * the dataset's class/spec names; the client resolves it against the Wowhead CDN.
   */
  backgroundAtlas?: string;
  /** Atlas name of the chosen hero tree's circular badge art (dataset `atlasMemberName`). */
  heroAtlas?: string;
  /**
   * In-game talent import string (Blizzard's loadout serialization over the dataset's
   * fullNodeOrder). Present only when the dataset carries the node order.
   */
  exportCode?: string;
}

export interface PlayerStatBlock {
  primary: number;
  primaryLabel: 'Intellect' | 'Agility' | 'Strength';
  stamina: number;
  crit: number;
  haste: number;
  mastery: number;
  versatility: number;
  leech: number;
  avoidance: number;
  speed: number;
}

export interface PlayerGearItem {
  /** In-game item id (0 = empty slot; filtered out server-side). */
  id: number;
  /** WCL gear-array index; the client maps it to a slot label. */
  slot: number;
  itemLevel: number;
  quality?: number;
  /** WoW icon slug for the Wowhead CDN. */
  icon?: string;
  /** permanentEnchant id, when enchanted. */
  enchantId?: number;
  /** Enchant display name, joined server-side from the community enchantments dataset. */
  enchantName?: string;
  gemIds?: number[];
  /** Needed for the exact Wowhead tooltip variant. */
  bonusIds?: number[];
  setId?: number;
}

// ---- M+ Keystone Compare (docs/SPEC-MPLUS-COMPARE.md §4) --------------------

/** A character as WCL's rankings identify them. */
export interface CharacterRef {
  name: string;
  server?: string;
  region?: string;
  class: string;
  spec: string;
  // No heroSpec: it is unavailable in production (docs/BUG-HERO-SPEC-DETECTION.md), so Compare
  // does not pretend to scope by hero tree.
}

/** One row of WCL's leaderboard, before its fight is resolved. */
export interface RankingMeta {
  code: string;
  fightID: number;
  /**
   * WCL's own position, computed POSITIONALLY (page offset + index). Named rows carry no `rank`
   * field; only hidden ones do. Display only: the board never re-sorts.
   */
  rank: number;
  /** `bracketData`. WCL orders by this FIRST, then throughput, so this is not a DPS leaderboard. */
  keyLevel: number;
  character: CharacterRef;
  amount: number;
  metric: CompareMetric;
  /**
   * Absolute epoch ms / duration. Display only: they disambiguate a character's repeated attempts
   * in the UI. Deliberately NOT identity, and optional because the payload is opaque and mutable
   * and these are not worth dropping a row over.
   */
  startTime?: number;
  durationMs?: number;
}

export type CompareMetric = 'dps' | 'hps';

/** The current-season pickers (shared by the discovery service and the web client). */
export interface MplusSpecRef {
  id: number;
  name: string;
  slug: string;
}
export interface MplusClassRef {
  id: number;
  name: string;
  /** Space-less WCL token (DemonHunter), which rankings' `className` expects. */
  slug: string;
  specs: MplusSpecRef[];
}
export interface MplusSeasonInfo {
  zoneId: number;
  name: string;
  /** The zone's own keystone difficulty id (never hardcoded downstream). */
  difficultyId: number;
  dungeons: Array<{ encounterID: number; name: string }>;
  classes: MplusClassRef[];
}

/** Why a candidate never became a row. */
export type SkippedReason =
  | 'hidden'
  | 'unparsable'
  | 'private'
  | 'archived'
  | 'no_actor'
  | 'fetch_failed'
  | 'timeout';

export interface SkippedRow {
  rank: number;
  code?: string;
  fightID?: number;
  reason: SkippedReason;
  detail?: string;
}

/**
 * A row's provenance. A union because a pinned own-run is frequently unranked (and may be
 * depleted), so it cannot honestly carry a rank or an amount.
 */
export type CompareSource = { kind: 'ranked'; ranking: RankingMeta } | { kind: 'pinned' };

/** Run identity/structure for one board row, without the other four players. */
export interface CompareRunMeta {
  code: string;
  fightID: number;
  dungeon: { encounterID: number; name: string };
  keystone: KeystoneInfo;
  segments: SegmentMarker[];
  durationMs: number;
}

/** One board row: one player in one run. */
export interface CompareEntry {
  /** UI identity: `${code}:${fightID}:${actorId}`. Built AFTER actor resolution. */
  rowId: string;
  source: CompareSource;
  run: CompareRunMeta;
  /** The one player. Not TimelinePull, which carries all five plus bossUses. */
  player: PlayerPullTimeline;
}

/** Why the scan stopped, so the UI can be honest about a partial board. */
export type ScanStop =
  | 'satisfied'
  | 'row_cap'
  | 'candidate_cap'
  | 'cost_cap'
  | 'deadline'
  | 'aborted'
  | 'exhausted';

export interface CompareBoard {
  dungeon: { encounterID: number; name: string };
  class: string;
  spec: string;
  metric: CompareMetric;
  /**
   * Null when the board stopped (abort/deadline) BEFORE season discovery completed: there is no
   * honest season to report, so it is explicitly absent rather than fabricated as zeros. `dungeon`
   * likewise carries the requested id with an empty name until discovery names it.
   */
  season: { zoneId: number; name: string; difficultyId: number } | null;
  entries: CompareEntry[];
  /** Honest accounting: WCL exposes no leaderboard total, so a scan window replaces "N of M". */
  scan: {
    loaded: number;
    skipped: SkippedRow[];
    rowsScanned: number;
    candidatesResolved: number;
    predictedPointsSpent: number;
    hasMorePages: boolean;
    stoppedBy: ScanStop;
  };
}

// ---- Mythic Ula'tek review tools (docs/SPEC-ULATEK-REVIEW.md, "API") --------------------------

export type ReviewToolKey = 'eggLosses' | 'waves' | 'stageTwo';

/** t is ms from pull start. x, y are yards in the fight frame. */
export interface ReviewSample {
  t: number;
  x: number;
  y: number;
  hp?: number;
  maxHp?: number;
}

export interface ReviewTrack {
  kind: 'player' | 'npc';
  actorId: number;
  instance?: number;
  gameID?: number;
  name: string;
  class?: string;
  /** Broken at gaps over 2 s, deaths and map changes. Never interpolated. */
  segments: ReviewSample[][];
}

export type ReviewMarkKind =
  | 'emitterCast'
  | 'soak'
  | 'waveHit'
  | 'bump'
  | 'shellOn'
  | 'shellOff'
  | 'death'
  | 'eggShield'
  | 'bossCast'
  | 'tailCast';

export interface ReviewMark {
  kind: ReviewMarkKind;
  t: number;
  abilityId: number;
  actorId?: number;
  instance?: number;
  x?: number;
  y?: number;
  /** Radians, atan2(dy, dx). Emitter, boss and tail casts only. */
  heading?: number;
  /** eggLosses: 'bump' | 'wave' | 'soak' | 'death' | 'handIn' | 'unknown'. */
  cause?: string;
  /** True when the value rests on an assumption (partner guess, egg link). */
  derived?: boolean;
  /**
   * soak: the Coil NPC's own logged `cast` position (yards). The mark's x, y is the estimated impact
   * centre (`derived`), which sits about 16 to 25 yd from it; see `soakMark`.
   */
  npcX?: number;
  npcY?: number;
  /** NPC gameID of the unit the mark names (eggShield). */
  gameID?: number;
  /** eggShield: the running Hardened absorbed total of that egg instance. */
  value?: number;
  /** eggShield: the shield's full size, when the data shows it (every broken shield summed the same). */
  max?: number;
  /** shellOn (Noxious Shell): the egg the carrier picked up, linked by proximity only (`derived`). */
  eggInstance?: number;
  eggGameID?: number;
}

/** Closest approach of two players over a window, interpolated within each player's own segments. */
export interface ReviewPair {
  a: number;
  b: number;
  /** ms from pull start. */
  t: number;
  yards: number;
  /** Age of the older of the two interpolation anchors at `t`: how far the reading leans on a guess. */
  staleMs: number;
  derived: true;
}

export interface ReviewWindow {
  tool: ReviewToolKey;
  pullId: number;
  startMs: number;
  endMs: number;
  /** False when the pull ended inside the window or a page cap was hit. */
  complete: boolean;
  bounds: { minX: number; maxX: number; minY: number; maxY: number };
  tracks: ReviewTrack[];
  marks: ReviewMark[];
  /** The map of the window's positioned rows (the most common `mapID`); absent when none carry one. */
  mapID?: number;
  /** eggLosses: closest approach for each victim pair of the bump cluster. */
  pairs?: ReviewPair[];
  /**
   * Every window: a MEASURED model of the wave front, not logged positions: the front is `leadYards +
   * speedYps * (t - cast)` along the emitter's facing axis, up to `maxYards`. Width is unknown.
   */
  waveModel?: { speedYps: number; leadYards: number; maxYards: number; derived: true };
}

/** One bump cluster: non-tick Splash victims chained within the partner window, in time order. */
export interface ReviewBump {
  /** Index of the cluster within the pull, from 0, in time order: the `n` of the eggLosses route. */
  n: number;
  /** ms from pull start of the cluster's first Splash row. */
  t: number;
  victims: number[];
  /** True when the cluster has a single victim, so any partner is a guess. */
  partnerDerived: boolean;
}

export type ReviewLossCause = 'bump' | 'wave' | 'soak' | 'death' | 'handIn' | 'unknown';

export interface ReviewEggLoss {
  t: number;
  actorId: number;
  cause: ReviewLossCause;
  partnerId?: number;
  derived?: boolean;
}

export interface ReviewWaveBurst {
  index: number;
  t: number;
  layout: string;
  casts: ReviewMark[];
}

export interface ReviewPullSummary {
  pullId: number;
  kill: boolean;
  durationMs: number;
  phases: { id: number; name: string; offsetMs: number }[];
  eggLosses: ReviewEggLoss[];
  waveBursts: ReviewWaveBurst[];
  /**
   * Added beyond the spec's API block: every positioned boss (`bossCast`) and tail (`tailCast`)
   * cast in the pull, in time order. Where the boss resurfaces at about 112.9 s decides the side
   * the bursts 4 to 6 emitters spawn on.
   */
  anchors: ReviewMark[];
  /**
   * The server's own waves window for this pull (the `waves` route resolves it with the same code),
   * and the 1-based indexes of the bursts inside it. Absent when the pull never reaches it.
   */
  wavesWindow?: { startMs: number; endMs: number; burstIndexes: number[] };
  /** Bump clusters, addressed by `n` in the eggLosses window route. */
  bumps: ReviewBump[];
  /**
   * Added beyond the spec's API block: false when this pull's event fetch hit its page cap, so its
   * egg losses and bursts may be missing rows. Never silently true.
   */
  complete: boolean;
}

export interface ReviewIndex {
  encounterID: number;
  tools: ReviewToolKey[];
  pulls: ReviewPullSummary[];
}
