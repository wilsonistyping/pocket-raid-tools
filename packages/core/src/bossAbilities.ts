/**
 * Boss major-ability whitelist per encounter — the data behind the "Boss" timeline row
 * (comments.md #11). Sourced from the community dataset at lorrgs.io
 * (github.com/gitarrg/lorrgs, `lorgs/data/expansions/midnight/raids/*`), which curates the
 * major mechanics worth showing per boss. We store only the WHITELIST + cosmetics here; the
 * actual cast *times* come from the loaded WCL report (enemy cast events). Names/icons are
 * overridden by WCL `masterData` at request time (current per patch), like player abilities —
 * the seed values are a fallback. Do NOT source these from model memory (CLAUDE.md, spec §7).
 *
 * Extend per new tier by scraping the lorrgs boss files (one `add_cast` = one entry);
 * commented-out `add_cast`s in lorrgs are excluded (mechanics they chose not to show).
 */

/** A tracked boss mechanic: the whitelist entry + cosmetics. Cast times come from the report. */
export interface BossAbilityDef {
  /** In-game spellID, matched against enemy cast events. */
  spellId: number;
  name: string;
  /** Effect/cast duration in seconds, drawn as a faint window behind the icon. */
  durationSec?: number;
  /** WoW icon slug (no extension); Wowhead CDN, colored-badge fallback on miss. */
  icon?: string;
}

/** Tracked major abilities per WCL encounterID. Current tier (Midnight) — extend per new tier. */
export const BOSS_ABILITIES: Record<number, BossAbilityDef[]> = {
  // Rotmire — sporefall
  3159: [
    { spellId: 1221637, name: 'Fungal Bloom', durationSec: 16, icon: 'inv_misc_herb_plaguebloom' },
    { spellId: 1221622, name: 'Awaken Fungi', durationSec: 8, icon: 'inv_misc_food_96_zangarcaps' },
    { spellId: 1222088, name: 'Festering Vines', durationSec: 8, icon: 'ability_creature_poison_04' },
    { spellId: 1221787, name: 'Bursting Postules', durationSec: 2, icon: 'inv_misc_herb_zoanthid' },
    { spellId: 1221781, name: 'Putrid Fist', durationSec: 2, icon: 'inv_misc_herb_ancientlichen' },
  ],
  // Imperator Averzian — voidspire
  3176: [
    { spellId: 1251361, name: 'Shadow\'s Advance', durationSec: 3, icon: 'spell_shadow_antishadow' },
    { spellId: 1249265, name: 'Umbral Collapse', durationSec: 5.5, icon: 'inv_ability_darkrangerhunter_blackarrow' },
    { spellId: 1258880, name: 'Void Fall', durationSec: 20, icon: 'inv_nullstone_void' },
    { spellId: 1260712, name: 'Oblivion\'s Wrath', durationSec: 3, icon: 'spell_priest_void-blast' },
    { spellId: 1262036, name: 'Void Rupture', durationSec: 2, icon: 'ability_creature_cursed_03' },
    { spellId: 1270949, name: 'Desolation', durationSec: 7, icon: 'inv_112_raidtrinkets_blobofswirlingvoid_gold' },
    { spellId: 1249251, name: 'Dark Upheaval', durationSec: 3, icon: 'ability_priest_voidentropy' },
    { spellId: 1280015, name: 'Void Marked', durationSec: 15, icon: 'ability_warlock_improvedsoulleech' },
    { spellId: 1251583, name: 'March of the Endless', durationSec: 10, icon: 'ability_creature_cursed_03' },
  ],
  // Vorasius — voidspire
  3177: [
    { spellId: 1241768, name: 'Shadowclaw Slam', durationSec: 5, icon: 'inv_misc_rylakclaw' },
    { spellId: 1256855, name: 'Void Breath', durationSec: 15, icon: 'inv_cosmicvoid_missile' },
    { spellId: 1260052, name: 'Primordial Roar', durationSec: 5, icon: 'spell_fire_twilightflamebreath' },
    { spellId: 1254199, name: 'Parasite Expulsion', durationSec: 6, icon: 'inv_voidcreepermount_blue' },
    { spellId: 1258967, name: 'Focused Aggression', durationSec: 20, icon: 'inv_cosmicvoid_missile' },
    { spellId: 1241686, name: 'Shadowclaw Slam', durationSec: 5, icon: 'spell_hunter_blackicetrap' },
  ],
  // Vaelgor & Ezzorak — voidspire
  3178: [
    { spellId: 1262623, name: 'Nullbeam', durationSec: 4, icon: 'ability_ironmaidens_convulsiveshadows' },
    { spellId: 1244917, name: 'Void Howl', durationSec: 2.5, icon: 'inv_cosmicvoid_orb' },
    { spellId: 1244221, name: 'Dread Breath', durationSec: 4, icon: 'ability_rogue_envelopingshadows' },
    { spellId: 1245391, name: 'Gloom', durationSec: 4, icon: 'inv_cosmicvoid_nova' },
    { spellId: 1265131, name: 'Vaelwing', durationSec: 1.5, icon: 'inv_icon_wing07c' },
    { spellId: 1245645, name: 'Rakfang', durationSec: 1.5, icon: 'inv_misc_rubysanctum4' },
    { spellId: 1248847, name: 'Radiant Barrier', durationSec: 25, icon: 'spell_holy_blessedresillience' },
    { spellId: 1249748, name: 'Midnight Flames', durationSec: 20, icon: 'inv_cosmicdragonmount' },
  ],
  // Fallen-King Salhadaar — voidspire
  3179: [
    { spellId: 1247738, name: 'Void Convergence', durationSec: 3, icon: 'inv_112_raiddimensius_gravity' },
    { spellId: 1246175, name: 'Entropic Unraveling', durationSec: 20, icon: 'inv_112_etherealwraps_empowered_blue' },
    { spellId: 1253032, name: 'Shattering Twilight', durationSec: 5, icon: 'inv_mace_2h_etherealking_d_01' },
    { spellId: 1254081, name: 'Fractured Projection', durationSec: 6, icon: 'inv_112_raidtrinkets_netheroverlaymatrix' },
    { spellId: 1248697, name: 'Despotic Command', durationSec: 14, icon: 'inv_cosmicvoid_debuff' },
  ],
  // Lightblinded Vanguard — voidspire
  3180: [
    { spellId: 1248449, name: 'Aura of Wrath', durationSec: 15, icon: 'spell_holy_sealofwrath' },
    { spellId: 1248994, name: 'Execution Sentence', durationSec: 10, icon: 'spell_paladin_executionsentence' },
    { spellId: 1248644, name: 'Divine Toll', durationSec: 20, icon: 'inv_ability_paladin_divinetoll' },
    { spellId: 1248451, name: 'Aura of Peace', durationSec: 25, icon: 'spell_holy_silence' },
    { spellId: 1248710, name: 'Tyr\'s Wrath', durationSec: 20, icon: 'inv_ability_holyfire_debuff' },
    { spellId: 1255738, name: 'Searing Radiance', durationSec: 15, icon: 'inv_ability_holyfire_buff' },
    { spellId: 1246487, name: 'Avenger\'s Shield', durationSec: 6, icon: 'spell_holy_avengersshield' },
    { spellId: 1251857, name: 'Judgment', durationSec: 3, icon: 'ability_paladin_judgementblue' },
    { spellId: 1246736, name: 'Judgment', durationSec: 3, icon: 'ability_paladin_judgementred' },
  ],
  // Crown of the Cosmos — voidspire
  3181: [
    { spellId: 1233865, name: 'Null Corona', durationSec: 10, icon: 'inv_cosmicvoid_groundsate' },
    { spellId: 1233819, name: 'Void Expulsion', durationSec: 6, icon: 'inv_nullstone_void' },
    { spellId: 1243743, name: 'Interrupting Tremor', durationSec: 5, icon: 'ability_priest_surgeofdarkness' },
    { spellId: 1233787, name: 'Dark Hand', durationSec: 2, icon: 'ability_creature_disease_05' },
    { spellId: 1232467, name: 'Grasp of Emptiness', durationSec: 8, icon: 'inv_shadowelementalmount' },
    { spellId: 1243981, name: 'Silverstrike Barrage', durationSec: 2, icon: 'ability_shootwand' },
    { spellId: 1237614, name: 'Ranger Captain\'s Mark', durationSec: 6, icon: 'spell_holy_hopeandgrace' },
    { spellId: 1237837, name: 'Call of the Void', durationSec: 2, icon: 'inv_cosmicvoid_debuff' },
    { spellId: 1246918, name: 'Cosmic Barrier', durationSec: 3, icon: 'inv_cosmicvoid_buff' },
    { spellId: 1239080, name: 'Aspect of the End', durationSec: 8, icon: 'spell_warlock_demonsoul' },
    { spellId: 1238843, name: 'Devouring Cosmos', durationSec: 4, icon: 'inv_cosmicvoid_orb' },
  ],
  // Belo'ren, Child of Al'ar — march_on_qualdanas
  3182: [
    { spellId: 1242515, name: 'Voidlight Convergence', durationSec: 6, icon: 'inv_12_dualityphoenix_lightvoid_channel' },
    { spellId: 1241291, name: 'Light Dive', durationSec: 8, icon: 'inv_phoenix2pet_yellow' },
    { spellId: 1242260, name: 'Infused Quills', durationSec: 6, icon: 'ability_evoker_azurestrike' },
    { spellId: 1246709, name: 'Death Drop + Rebirth', durationSec: 0.5, icon: 'inv_12_dualityphoenix_phoenix_rebirth' },
    { spellId: 1242792, name: 'Incubation of Flames', durationSec: 30, icon: 'inv_12_dualityphoenix_lightvoid_attack' },
    { spellId: 1242981, name: 'Radiant Echoes', durationSec: 25, icon: 'spell_holy_summonlightwell' },
    { spellId: 1244344, name: 'Eternal Burns', durationSec: 8, icon: 'spell_frost_manaburn' },
    { spellId: 1260763, name: 'Guardian\'s Edict', durationSec: 4, icon: 'spell_holy_serendipity' },
  ],
  // L'ura — march_on_qualdanas. Ids beyond the lorrgs set (Termination Prism, Grim Symphony,
  // Total Eclipse) were confirmed against real enemy cast events in a loaded report — several
  // L'ura mechanics have sibling spell ids that never log as casts.
  3183: [
    { spellId: 1249609, name: 'Dark Rune', durationSec: 11.5, icon: 'inv_10_inscription_vantusrune_color1' },
    { spellId: 1253915, name: 'Heaven\'s Glaives', durationSec: 3, icon: 'inv_glaive_1h_darknaaru_d_01' },
    { spellId: 1251386, name: 'Safeguard Prism', durationSec: 4, icon: 'ability_priest_cascade_shadow' },
    // The "Termination Matrix" sets (the P1 kick mechanic): L'ura's set-starting cast logs as
    // Termination Prism; the matrices themselves are NPCs, not a castable ability.
    { spellId: 1284931, name: 'Termination Prism', durationSec: 20, icon: 'ability_revendreth_mage' },
    { spellId: 1255743, name: 'Total Eclipse', durationSec: 30, icon: 'inv12_ability_druid_totaleclipse' },
    { spellId: 1284525, name: 'Galvanize', durationSec: 6, icon: 'ability_vehicle_electrocharge' },
    { spellId: 1282412, name: 'Core Harvest', durationSec: 3, icon: 'inv_112_raiddimensius_crushinggravity' },
    { spellId: 1285708, name: 'Grim Symphony', durationSec: 25, icon: 'inv_achievement_raid_darkwell' },
  ],
  // Chimaerus the Undreamt God — dreamrift
  3306: [
    { spellId: 1262289, name: 'Alndust Upheaval', durationSec: 5, icon: 'ability_earthen_azeritesurge' },
    { spellId: 1258610, name: 'Rift Emergence', durationSec: 3, icon: 'inv_azeritefireball' },
    { spellId: 1257087, name: 'Consuming Miasma', durationSec: 8, icon: 'spell_azerite_essence_16' },
    { spellId: 1246653, name: 'Caustic Phlegm', durationSec: 12, icon: 'inv_ability_poison_orb' },
    { spellId: 1245396, name: 'Consume', durationSec: 10, icon: 'spell_deathknight_gnaw_ghoul' },
    { spellId: 1245404, name: 'Ravenous Dive', durationSec: 3.5, icon: 'ability_earthen_pillar' },
    { spellId: 1246132, name: 'Rift Shroud', durationSec: 80, icon: 'spell_nature_elementalshields' },
    { spellId: 1272726, name: 'Rending Tear', durationSec: 3.5, icon: 'spell_druid_bloodythrash' },
    { spellId: 1245452, name: 'Corrupted Devastation', durationSec: 5, icon: 'spell_azerite_essence02' },
    { spellId: 1264756, name: 'Rift Madness', durationSec: 5, icon: 'sha_spell_warlock_demonsoul' },
  ],
};

/** Tracked boss abilities for an encounter (empty when the encounter is not in the seed). */
export function bossAbilitiesFor(encounterID: number): BossAbilityDef[] {
  return BOSS_ABILITIES[encounterID] ?? [];
}
