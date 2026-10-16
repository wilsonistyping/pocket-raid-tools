/**
 * On-use trinkets per raid tier: the data behind the `trinket` category and lane
 * (docs/SPEC-TRINKETS.md). One list per tier, named after the tier's `tiers.ts` key, merged at the
 * bottom; archived tiers are kept verbatim so a report from that tier keeps rendering its presses.
 * Mirrors `bossAbilities.ts`.
 *
 * Trinkets are class-less (an item, not a kit) and are deliberately NOT overlaid onto a player's
 * kit when uncast: owning one is not derivable from class or spec. Only presses render.
 *
 * Entry rule (spec §3): a sampled live log must show the spell id pressed as a decision (several
 * casters, below the ~1/min cliff), and Wowhead (`lookupSpell`) must confirm the name and icon.
 * Names/icons are overridden by WCL `masterData` at request time; the values here are the fallback.
 * Cooldown/duration seconds come from the Wowhead tooltip on the recorded date and are a
 * bootstrap, not authoritative. Never source any of this from model memory (CLAUDE.md).
 */
import type { AbilityDef } from './types.js';

/**
 * ARCHIVED TIER: Midnight Season 1. Empty: the tier was archived 2026-08-16, before trinkets were
 * tracked. The 2026-10-16 audit saw one Midnight S1 trinket press (Nullsight 1260459, one caster)
 * and it is not added, because feature work on that tier stopped. Do not extend.
 */
export const MIDNIGHT_S1_TRINKETS: AbilityDef[] = [];

/**
 * ACTIVE TIER: The Venomous Abyss (patch 12.1). Seeded 2026-10-16 from the live-log audit
 * (`apps/server/scripts/audit-tier-12-1.ts`, 31 ranked Heroic/Mythic kills, ~1,100 raiders) and
 * validated against Wowhead the same day. Casters / presses-per-caster-minute from the audit.
 */
export const VENOMOUS_ABYSS_TRINKETS: AbilityDef[] = [
  // 269 casters, 0.64/min. Str/Agi on-use; melee and tanks of every class.
  { id: 1297761, name: "Voracious Heart of Ula'tek", category: 'trinket', cooldownSec: 90, durationSec: 20, icon: 'inv_121_trinket_raid_ulatek_heart' },
  // 93 casters, 0.54/min. Healer on-use: a 2 s channel that barriers five allies for 20 s.
  { id: 1291894, name: 'Soulcoiler Ritual Vessel', category: 'trinket', cooldownSec: 120, durationSec: 20, icon: 'inv_121_trinket_raid_ulatek_ritualvessel' },
  // 91 casters, 0.29/min. Burst Nature damage over a 2 s channel.
  { id: 1297908, name: 'Font of Venomous Rage', category: 'trinket', cooldownSec: 240, durationSec: 2, icon: 'inv_10_dungeonjewelry_dragon_trinket_3djardintrophy_green' },
  // 82 casters, 0.53/min. Random secondary stat for 15 s; casters.
  { id: 1293316, name: 'Empowering Venom', category: 'trinket', cooldownSec: 120, durationSec: 15, icon: 'inv_121_trinket_dungeon_ulatek_vile' },
  // 47 casters, 0.56/min. Stacking Intellect for 30 s on a 30 s cooldown; pressed as a decision.
  { id: 1295885, name: "Hex Lord's Doom", category: 'trinket', cooldownSec: 30, durationSec: 30, icon: 'inv_archaeology_orcclans_crackedidol' },
];

/** Every tracked trinket across all tiers, newest tier first. Spread into `SEED_ABILITIES`. */
export const TRINKET_ABILITIES: AbilityDef[] = [...VENOMOUS_ABYSS_TRINKETS, ...MIDNIGHT_S1_TRINKETS];
