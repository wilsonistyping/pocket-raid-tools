import type { AbilityDef, AbilityCategory } from './types.js';

/**
 * Seed ability taxonomy: classifies notable spell IDs as defensive / offensive / utility,
 * with WoW icon slugs (Blizzard/WCL naming) for rendering.
 *
 * WCL gives ability IDs and names but NOT this tactical classification, so we curate it.
 * This is a deliberately partial starter set of evergreen, high-signal abilities (retail).
 * It is meant to be expanded and corrected over time — the server loads it into SQLite on
 * first run and exposes edit endpoints, so per-patch tuning does not require a code change.
 *
 * Seeding sources to expand from: LibPlayerSpells-1.0 (SURVIVAL/COOLDOWN/BURST/INTERRUPT/
 * DISPEL flags), WeakAuras defensive packs, and Wowhead's categorized ability lists.
 * Icons render from https://wow.zamimg.com/images/wow/icons/large/<slug>.jpg; the UI falls
 * back to a colored badge when a slug is missing or 404s, so wrong/blank icons degrade cleanly.
 */
export const SEED_ABILITIES: AbilityDef[] = [
  // ---- Immunities -------------------------------------------------------
  { id: 642, name: 'Divine Shield', category: 'immunity', class: 'Paladin', cooldownSec: 300, durationSec: 8, icon: 'spell_holy_divineshield' },
  { id: 45438, name: 'Ice Block', category: 'immunity', class: 'Mage', cooldownSec: 240, durationSec: 10, icon: 'spell_frost_frost' },
  { id: 186265, name: 'Aspect of the Turtle', category: 'immunity', class: 'Hunter', cooldownSec: 180, durationSec: 8, icon: 'ability_hunter_pet_turtle' },
  { id: 196555, name: 'Netherwalk', category: 'immunity', class: 'Demon Hunter', cooldownSec: 180, durationSec: 5, icon: 'spell_warlock_demonsoul' },
  { id: 31224, name: 'Cloak of Shadows', category: 'immunity', class: 'Rogue', cooldownSec: 120, durationSec: 5, icon: 'spell_shadow_nethercloak' },

  // ---- Personal defensives ---------------------------------------------
  { id: 871, name: 'Shield Wall', category: 'defensive_personal', class: 'Warrior', cooldownSec: 240, durationSec: 8, icon: 'ability_warrior_shieldwall' },
  { id: 12975, name: 'Last Stand', category: 'defensive_personal', class: 'Warrior', cooldownSec: 180, durationSec: 15, icon: 'spell_holy_ashestoashes' },
  { id: 498, name: 'Divine Protection', category: 'defensive_personal', class: 'Paladin', cooldownSec: 60, durationSec: 8, icon: 'spell_holy_divineprotection' },
  { id: 22812, name: 'Barkskin', category: 'defensive_personal', class: 'Druid', cooldownSec: 60, durationSec: 8, icon: 'spell_nature_stoneclawtotem' },
  { id: 61336, name: 'Survival Instincts', category: 'defensive_personal', class: 'Druid', cooldownSec: 180, durationSec: 6, icon: 'ability_druid_tigersroar' },
  { id: 48792, name: 'Icebound Fortitude', category: 'defensive_personal', class: 'Death Knight', cooldownSec: 180, durationSec: 8, icon: 'spell_deathknight_iceboundfortitude' },
  { id: 48707, name: 'Anti-Magic Shell', category: 'defensive_personal', class: 'Death Knight', cooldownSec: 60, durationSec: 5, icon: 'spell_shadow_antimagicshell' },
  { id: 55233, name: 'Vampiric Blood', category: 'defensive_personal', class: 'Death Knight', cooldownSec: 90, durationSec: 10, icon: 'spell_deathknight_vampiricblood' },
  { id: 109304, name: 'Exhilaration', category: 'defensive_personal', class: 'Hunter', cooldownSec: 120, icon: 'ability_hunter_onewithnature' },
  { id: 11426, name: 'Ice Barrier', category: 'defensive_personal', class: 'Mage', cooldownSec: 25, durationSec: 60, icon: 'spell_ice_lament' },
  { id: 55342, name: 'Mirror Image', category: 'defensive_personal', class: 'Mage', cooldownSec: 120, durationSec: 40, icon: 'spell_magic_lesserinvisibilty' },
  { id: 122278, name: 'Dampen Harm', category: 'defensive_personal', class: 'Monk', cooldownSec: 120, durationSec: 10, icon: 'ability_monk_dampenharm' },
  { id: 115203, name: 'Fortifying Brew', category: 'defensive_personal', class: 'Monk', cooldownSec: 360, durationSec: 15, icon: 'ability_monk_fortifyingale_new' },
  { id: 19236, name: 'Desperate Prayer', category: 'defensive_personal', class: 'Priest', cooldownSec: 90, durationSec: 10, icon: 'spell_holy_testoffaith' },
  { id: 47585, name: 'Dispersion', category: 'defensive_personal', class: 'Priest', cooldownSec: 120, durationSec: 6, icon: 'spell_shadow_dispersion' },
  { id: 5277, name: 'Evasion', category: 'defensive_personal', class: 'Rogue', cooldownSec: 120, durationSec: 10, icon: 'spell_shadow_shadowward' },
  { id: 1966, name: 'Feint', category: 'defensive_personal', class: 'Rogue', cooldownSec: 15, durationSec: 6, icon: 'ability_rogue_feint' },
  { id: 108271, name: 'Astral Shift', category: 'defensive_personal', class: 'Shaman', cooldownSec: 90, durationSec: 8, icon: 'ability_shaman_astralshift' },
  { id: 104773, name: 'Unending Resolve', category: 'defensive_personal', class: 'Warlock', cooldownSec: 180, durationSec: 8, icon: 'spell_shadow_demonictactics' },
  { id: 108416, name: 'Dark Pact', category: 'defensive_personal', class: 'Warlock', cooldownSec: 60, durationSec: 20, icon: 'spell_shadow_deathpact' },
  { id: 198589, name: 'Blur', category: 'defensive_personal', class: 'Demon Hunter', cooldownSec: 60, durationSec: 10, icon: 'ability_demonhunter_blur' },
  { id: 363916, name: 'Obsidian Scales', category: 'defensive_personal', class: 'Evoker', cooldownSec: 90, durationSec: 12, icon: 'ability_evoker_obsidianscales' },
  { id: 374348, name: 'Renewing Blaze', category: 'defensive_personal', class: 'Evoker', cooldownSec: 90, durationSec: 8, icon: 'ability_evoker_renewingblaze' },

  // ---- External defensives (cast on an ally) ----------------------------
  { id: 33206, name: 'Pain Suppression', category: 'defensive_external', class: 'Priest', cooldownSec: 180, durationSec: 8, icon: 'spell_holy_painsupression' },
  { id: 47788, name: 'Guardian Spirit', category: 'defensive_external', class: 'Priest', cooldownSec: 180, durationSec: 10, icon: 'spell_holy_guardianspirit' },
  { id: 1022, name: 'Blessing of Protection', category: 'defensive_external', class: 'Paladin', cooldownSec: 300, durationSec: 10, icon: 'spell_holy_sealofprotection' },
  { id: 6940, name: 'Blessing of Sacrifice', category: 'defensive_external', class: 'Paladin', cooldownSec: 120, durationSec: 12, icon: 'spell_holy_sealofsacrifice' },
  { id: 102342, name: 'Ironbark', category: 'defensive_external', class: 'Druid', cooldownSec: 90, durationSec: 12, icon: 'spell_druid_ironbark' },
  { id: 116849, name: 'Life Cocoon', category: 'defensive_external', class: 'Monk', cooldownSec: 120, durationSec: 12, icon: 'ability_monk_chicocoon' },
  { id: 357170, name: 'Time Dilation', category: 'defensive_external', class: 'Evoker', cooldownSec: 60, icon: 'ability_evoker_timedilation' },

  // ---- Raid cooldowns ---------------------------------------------------
  { id: 97462, name: 'Rallying Cry', category: 'raid_cd', class: 'Warrior', cooldownSec: 180, durationSec: 10, icon: 'ability_toughness' },
  { id: 31821, name: 'Aura Mastery', category: 'raid_cd', class: 'Paladin', cooldownSec: 180, durationSec: 8, icon: 'spell_holy_auramastery' },
  { id: 740, name: 'Tranquility', category: 'raid_cd', class: 'Druid', cooldownSec: 180, durationSec: 8, icon: 'spell_nature_tranquility' },
  { id: 51052, name: 'Anti-Magic Zone', category: 'raid_cd', class: 'Death Knight', cooldownSec: 120, durationSec: 8, icon: 'spell_deathknight_antimagiczone' },
  { id: 64843, name: 'Divine Hymn', category: 'raid_cd', class: 'Priest', cooldownSec: 180, durationSec: 8, icon: 'spell_holy_divinehymn' },
  { id: 62618, name: 'Power Word: Barrier', category: 'raid_cd', class: 'Priest', cooldownSec: 180, durationSec: 10, icon: 'spell_holy_powerwordbarrier' },
  { id: 98008, name: 'Spirit Link Totem', category: 'raid_cd', class: 'Shaman', cooldownSec: 180, durationSec: 6, icon: 'spell_shaman_spiritlink' },
  { id: 115310, name: 'Revival', category: 'raid_cd', class: 'Monk', cooldownSec: 180, icon: 'spell_monk_revival' },
  { id: 196718, name: 'Darkness', category: 'raid_cd', class: 'Demon Hunter', cooldownSec: 300, durationSec: 8, icon: 'ability_demonhunter_darkness' },

  // ---- Major DPS cooldowns ---------------------------------------------
  { id: 107574, name: 'Avatar', category: 'major_dps', class: 'Warrior', cooldownSec: 90, durationSec: 20, icon: 'warrior_talent_icon_avatar' },
  { id: 1719, name: 'Recklessness', category: 'major_dps', class: 'Warrior', cooldownSec: 90, durationSec: 12, icon: 'warrior_talent_icon_innerrage' },
  { id: 31884, name: 'Avenging Wrath', category: 'major_dps', class: 'Paladin', cooldownSec: 120, durationSec: 20, icon: 'spell_holy_avenginewrath' },
  { id: 190319, name: 'Combustion', category: 'major_dps', class: 'Mage', cooldownSec: 120, durationSec: 10, icon: 'spell_fire_sealoffire' },
  { id: 12472, name: 'Icy Veins', category: 'major_dps', class: 'Mage', cooldownSec: 180, durationSec: 20, icon: 'spell_frost_coldhearted' },
  { id: 191427, name: 'Metamorphosis', category: 'major_dps', class: 'Demon Hunter', cooldownSec: 240, durationSec: 20, icon: 'ability_demonhunter_metamorphasisdps' },
  { id: 13750, name: 'Adrenaline Rush', category: 'major_dps', class: 'Rogue', cooldownSec: 180, durationSec: 20, icon: 'spell_shadow_shadowworddominate' },
  { id: 1856, name: 'Vanish', category: 'utility', class: 'Rogue', cooldownSec: 120, icon: 'ability_vanish' },
  { id: 375087, name: 'Dragonrage', category: 'major_dps', class: 'Evoker', cooldownSec: 120, durationSec: 18, icon: 'ability_evoker_dragonrage' },

  // ---- Interrupts -------------------------------------------------------
  { id: 6552, name: 'Pummel', category: 'interrupt', class: 'Warrior', cooldownSec: 15, icon: 'inv_gauntlets_04' },
  { id: 96231, name: 'Rebuke', category: 'interrupt', class: 'Paladin', cooldownSec: 15, icon: 'spell_holy_rebuke' },
  { id: 1766, name: 'Kick', category: 'interrupt', class: 'Rogue', cooldownSec: 15, icon: 'ability_kick' },
  { id: 2139, name: 'Counterspell', category: 'interrupt', class: 'Mage', cooldownSec: 24, icon: 'spell_frost_iceshock' },
  { id: 47528, name: 'Mind Freeze', category: 'interrupt', class: 'Death Knight', cooldownSec: 15, icon: 'spell_deathknight_mindfreeze' },
  { id: 57994, name: 'Wind Shear', category: 'interrupt', class: 'Shaman', cooldownSec: 12, icon: 'spell_nature_cyclone' },
  { id: 116705, name: 'Spear Hand Strike', category: 'interrupt', class: 'Monk', cooldownSec: 15, icon: 'ability_monk_spearhandstrike' },
  { id: 183752, name: 'Disrupt', category: 'interrupt', class: 'Demon Hunter', cooldownSec: 15, icon: 'ability_demonhunter_consumemagic' },
  { id: 351338, name: 'Quell', category: 'interrupt', class: 'Evoker', cooldownSec: 20, icon: 'ability_evoker_quell' },
  { id: 187707, name: 'Muzzle', category: 'interrupt', class: 'Hunter', cooldownSec: 15, icon: 'ability_hunter_negativefeedback' },
  { id: 106839, name: 'Skull Bash', category: 'interrupt', class: 'Druid', cooldownSec: 15, icon: 'ability_druid_skullbash' },
  { id: 15487, name: 'Silence', category: 'interrupt', class: 'Priest', cooldownSec: 45, icon: 'ability_priest_silence' },

  // ---- Movement / utility ----------------------------------------------
  { id: 6544, name: 'Heroic Leap', category: 'movement', class: 'Warrior', cooldownSec: 45, icon: 'ability_heroicleap' },
  { id: 1953, name: 'Blink', category: 'movement', class: 'Mage', cooldownSec: 15, icon: 'spell_arcane_blink' },
  { id: 109132, name: 'Roll', category: 'movement', class: 'Monk', cooldownSec: 20, icon: 'ability_monk_roll' },
  { id: 358385, name: 'Landslide', category: 'utility', class: 'Evoker', cooldownSec: 90, icon: 'ability_evoker_landslide' },

  // ---- Battle rez / raid utility ---------------------------------------
  { id: 20484, name: 'Rebirth', category: 'utility', class: 'Druid', cooldownSec: 600, icon: 'spell_nature_reincarnation' },
  { id: 61999, name: 'Raise Ally', category: 'utility', class: 'Death Knight', cooldownSec: 600, icon: 'spell_shadow_deadofnight' },
  { id: 20707, name: 'Soulstone', category: 'utility', class: 'Warlock', cooldownSec: 600, icon: 'spell_shadow_soulgem' },
  { id: 361227, name: 'Return', category: 'utility', class: 'Evoker', cooldownSec: 600, icon: 'ability_evoker_timedilation' },
  { id: 2825, name: 'Bloodlust', category: 'utility', class: 'Shaman', cooldownSec: 300, durationSec: 40, icon: 'spell_nature_bloodlust' },
  { id: 32182, name: 'Heroism', category: 'utility', class: 'Shaman', cooldownSec: 300, durationSec: 40, icon: 'ability_shaman_heroism' },
  { id: 80353, name: 'Time Warp', category: 'utility', class: 'Mage', cooldownSec: 300, durationSec: 40, icon: 'ability_mage_timewarp' },
];

/** Fast lookup by spellID. */
export const SEED_ABILITY_MAP: ReadonlyMap<number, AbilityDef> = new Map(
  SEED_ABILITIES.map((a) => [a.id, a]),
);

/** Categories considered "tracked" — i.e. worth a marker on the v1 timeline. */
export const TRACKED_CATEGORIES: ReadonlySet<AbilityCategory> = new Set<AbilityCategory>([
  'immunity',
  'defensive_personal',
  'defensive_external',
  'raid_cd',
  'major_dps',
  'interrupt',
  'movement',
  'dispel',
  'utility',
  'custom',
]);
