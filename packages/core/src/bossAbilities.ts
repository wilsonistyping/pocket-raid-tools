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
 * commented-out `add_cast`s in lorrgs are excluded (mechanics they chose not to show). When lorrgs
 * has not covered a tier yet, derive the whitelist from aggregated enemy cast tables on real
 * reports instead, which is how the current tier below was seeded.
 *
 * Tiers are split into one map each and merged at the bottom. Archived tiers are kept verbatim
 * forever so old reports lose nothing; see `tiers.ts` for the archive boundary.
 */
import { liveEncounterID } from './tiers.js';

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

/**
 * ARCHIVED TIER: Midnight Season 1 (Voidspire / Dream Rift / March on Qual'Danas + the Sporefall
 * lair). Frozen 2026-08-16 when patch 12.1 shipped. Do not extend; it stays here verbatim so
 * reports from that tier keep rendering the Boss row exactly as they always did.
 */
const MIDNIGHT_S1_ABILITIES: Record<number, BossAbilityDef[]> = {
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

/**
 * ACTIVE TIER: The Venomous Abyss (patch 12.1, Curse of Ula'tek).
 *
 * lorrgs has no data for this tier yet (github.com/gitarrg/lorrgs ships only the four Season 1
 * raid folders as of 2026-08-16), so this whitelist was derived the other way the spec allows:
 * aggregated ENEMY cast tables from real PTR reports, keeping the mechanics cast at
 * mechanic-frequency and dropping filler (per-tick auras, trash chip damage). Names and icons below
 * came from those reports' `masterData`, and are re-overridden from `masterData` at request time.
 * Nothing here is model memory.
 *
 * Keyed by LIVE encounterID even though it was seeded from PTR logs: `liveEncounterID` folds the
 * PTR ids (live + 50,000) back onto these, so the seed survives the tier going live.
 *
 * EXPECT CHURN. Seeded from PTR: MyHmVwLj8ncbpxvW (Nek'zali f10, The Lost Explorers f17, Vashnik
 * f23, The Coiled Altar f30), 8yDbgRFz9NnQktTx (Sszorak f9, The Twin Fangs f35). Reconciled against
 * the first week of live raiding from QxhvCpGFWrPL64Rg, which also supplied the two encounters no
 * PTR report covered (3445 Entombed Sentinels, 3492 Ula'tek). The live pulls there are Normal
 * except Nek'zali, which is also Heroic, so difficulty-gated mechanics may still be missing.
 * `durationSec` is omitted throughout rather than guessed, since cast tables give counts, not effect
 * windows; it is cosmetic (a faint window behind the icon).
 */
const VENOMOUS_ABYSS_ABILITIES: Record<number, BossAbilityDef[]> = {
  // Nymrissa Wavecaller. Seeded from LIVE logs, not PTR: the Lair is already open. Two independent
  // reports agree on the kit (6FvBwn83k7tY2hQ9 f105, TA9ND4xGgWkFcbz2 f2). Excluded as filler:
  // Lingering Frost and Alluring Bubble (80-160 casts per pull, ground/add tick effects), Move
  // Quickly, and `[DNT] Murloc Wave`, which is an unshipped developer placeholder.
  3379: [
    { spellId: 1282937, name: 'Iceblade Flurry', icon: 'inv_polearm_2h_draenorchallenge_d_01_02' },
    { spellId: 1260837, name: 'Abyssal Rain', icon: 'spell_fire_bluerainoffire' },
    { spellId: 1313393, name: 'Chilling Frost', icon: 'spell_fire_blueimmolation' },
    { spellId: 1258894, name: 'Pulsing Tides', icon: 'ability_shawaterelemental_swirl' },
    // Heroic/Mythic kills (audit 2026-10-16, four ranked kills): the boss's own Alluring Bubble
    // casts (two sibling ids, 2-3 a pull) are the mechanic, distinct from the Shorerunner adds'
    // 1260012 tick that stays excluded. Water Jet and Swirling Whirlpools are boss casts too.
    { spellId: 1257717, name: 'Alluring Bubble', icon: 'inv_elemental_primal_water' },
    { spellId: 1284015, name: 'Alluring Bubble', icon: 'inv_elemental_primal_water' },
    { spellId: 1281951, name: 'Water Jet', icon: 'ability_mage_waterjet' },
    { spellId: 1258673, name: 'Swirling Whirlpools', icon: 'inv_elemental_primal_air' },
  ],
  // Sszorak. Mutilate and Ravage each log under two sibling ids, both whitelisted (same pattern as
  // Vorasius' Shadowclaw Slam last tier). Raging Crosswinds logs under three: only the
  // Environment-sourced 1285419 fires at mechanic frequency, while 1285453 and 1285425 tick 24
  // times a pull, so the PTR-seeded 1285453 is dropped. Dig In, Venomous Surge and Tempest are
  // week-1 additions the short PTR pull never showed.
  3420: [
    { spellId: 1285419, name: 'Raging Crosswinds', icon: 'ability_skyreach_wind' },
    { spellId: 1277031, name: 'Mutilate', icon: 'inv_ability_poison_missile' },
    { spellId: 1277027, name: 'Mutilate', icon: 'inv_ability_poison_missile' },
    { spellId: 1277101, name: 'Ravage', icon: 'inv_10_specialreagentfoozles_tuskclaw-black' },
    { spellId: 1277002, name: 'Ravage', icon: 'inv_10_specialreagentfoozles_tuskclaw-black' },
    { spellId: 1286033, name: 'Dig In', icon: 'ability_ghoulfrenzy' },
    { spellId: 1305959, name: 'Venomous Surge', icon: 'ability_creature_poison_06' },
    { spellId: 1287072, name: 'Tempest', icon: 'inv_ability_poison_beam' },
  ],
  // The Twin Fangs (Vexhul + Ithraz). Eternal Venom is excluded: 224 casts in one pull is a
  // per-tick aura, not a mechanic worth a timeline marker. Week 1 corrected two rows the same way:
  // Caustic Globule (1289201) and the PTR-seeded Caustic Deluge id (1289994) both fire ~60 times a
  // pull, so they give way to 1289192, the Caustic Deluge cast Vexhul telegraphs.
  3421: [
    { spellId: 1289192, name: 'Caustic Deluge', icon: 'inv_ability_poison_beam' },
    { spellId: 1291404, name: 'Venomous Emergence', icon: 'spell_nature_poisoncleansingtotem' },
    { spellId: 1290956, name: 'Stir the Depths', icon: 'inv_ability_poison_wave' },
    { spellId: 1289092, name: 'Stone Breaker', icon: 'ability_smash' },
    { spellId: 1288538, name: 'Stone Breaker', icon: 'ability_smash' },
    { spellId: 1290809, name: 'Coiling Ichor', icon: 'ability_ironmaidens_whirlofblood' },
    { spellId: 1308356, name: 'Rouse the Brood', icon: 'inv_giantsnake_black' },
    { spellId: 1303230, name: 'Blood Torrent', icon: 'inv_artifact_corruptedbloodofzakajz' },
    { spellId: 1303378, name: 'Barbed Bulwark', icon: 'artifactability_blooddeathknight_umbilicuseternus' },
    { spellId: 1306872, name: 'Sanguine Storm', icon: 'inv_artifact_bloodoftheassassinated' },
    { spellId: 1290516, name: 'Ravenous Feast', icon: 'ability_warrior_bloodnova' },
    { spellId: 1294293, name: 'Vile Flood', icon: 'ability_rogue_deviouspoisons' },
    { spellId: 1291478, name: 'Corrosive Spit', icon: 'spell_deathvortex' },
    // Vexhul's Concentrated Spittle: 5 casts a Mythic pull, 1 on Heroic (audit 2026-10-16).
    { spellId: 1295107, name: 'Concentrated Spittle', icon: 'ability_poisonsting' },
  ],
  // The Coiled Altar (Zul'jan + Hex Lord Malacrass). Week 1 dropped two PTR rows that live data
  // shows are filler: Dread Bolt (174 casts a night) and Noxious Ground (77). Also excluded:
  // `Unassailable`, a self-buff the Manifestation of Dread adds apply to themselves, and the two
  // per-add Axegrinder channel ids (1285017, 1283841), which would put ~150 marks on the row;
  // Zul'jan's own Axegrinder cast is kept.
  3429: [
    { spellId: 1282487, name: 'Fangs of the Coiled Altar', icon: 'spell_nature_poisoncleansingtotem' },
    { spellId: 1283485, name: 'Guillotine', icon: 'warrior_talent_icon_mastercleaver' },
    { spellId: 1283489, name: 'Guillotine', icon: 'warrior_talent_icon_mastercleaver' },
    { spellId: 1299684, name: 'Sever', icon: 'ability_criticalstrike' },
    { spellId: 1282287, name: 'Venomfang', icon: 'ability_rogue_poisonedknife' },
    { spellId: 1285643, name: 'Dreadmarch', icon: 'spell_nzinsanity_fearofdeath' },
    { spellId: 1288624, name: 'Dreadful Presence', icon: 'ability_warlock_shadowfurytga' },
    { spellId: 1286895, name: 'Gloombomb', icon: 'spell_shadow_shadowfury' },
    { spellId: 1310882, name: 'Gloombomb', icon: 'spell_shadow_shadowfury' },
    { spellId: 1286441, name: 'Spiritcackle', icon: 'spell_shadow_deathsembrace' },
    { spellId: 1285911, name: 'Unnerving Fixation', icon: 'ability_fixated_state_purple' },
    { spellId: 1286399, name: 'Wail of Terror', icon: 'spell_shadow_coneofsilence' },
    { spellId: 1304028, name: 'Deathguard', icon: 'spell_bastion_priest_shadow' },
    { spellId: 1304032, name: 'Soulbinding', icon: 'spell_necro_deathall' },
    { spellId: 1286620, name: 'Soul Sever', icon: 'ability_demonhunter_soulcleave2' },
    { spellId: 1304033, name: 'Ghastly Regeneration', icon: 'spell_warlock_darkregeneration' },
    { spellId: 1304498, name: 'Ghastly Regeneration', icon: 'spell_warlock_darkregeneration' },
    { spellId: 1298381, name: 'Defilement of the Coiled Altar', icon: 'ability_warlock_shadowflame' },
    { spellId: 1283832, name: 'Axegrinder', icon: 'ability_warrior_bladestorm' },
    { spellId: 1307292, name: 'Blighted Sever', icon: 'ability_creature_felsunder' },
    { spellId: 1299960, name: 'Toxic Deluge', icon: 'spell_shadow_plaguecloud' },
    // Live Heroic/Mythic (audit 2026-10-16): Wail of Terror logs as 1308011 from the Spiteful
    // Soulcoiler adds (the PTR-seeded 1286399 never fires), and Zul'jan's Grim Guillotine logs
    // under two sibling ids, twice a pull.
    { spellId: 1308011, name: 'Wail of Terror', icon: 'spell_shadow_coneofsilence' },
    { spellId: 1299266, name: 'Grim Guillotine', icon: 'inv_polearm_2h_mawnecromancerboss_d_01_darkblue' },
    { spellId: 1299267, name: 'Grim Guillotine', icon: 'inv_polearm_2h_mawnecromancerboss_d_01_darkblue' },
  ],
  // Entombed Sentinels (Blood of Ula'tek + Breath of Ula'tek). Seeded from the week-1 live kill in
  // QxhvCpGFWrPL64Rg (f12, Normal), the first sampled report to contain a pull. The whole enemy cast
  // table for that kill is nine rows and every one of them is a mechanic, so nothing is excluded
  // here. Vitriolic Stasis is the intermission and logs one id per sentinel.
  3445: [
    { spellId: 1284588, name: 'Vitriolic Stasis', icon: 'inv_10_enchanting2_magicswirl_red' },
    { spellId: 1284606, name: 'Vitriolic Stasis', icon: 'inv_10_enchanting2_magicswirl_green' },
    { spellId: 1284483, name: 'Blighted Blood', icon: 'spell_shadow_lifedrain' },
    { spellId: 1284487, name: 'Bloodvenom Injection', icon: 'ability_warrior_bloodbath' },
    { spellId: 1288232, name: 'Unstable Miasma', icon: 'ability_deathwing_bloodcorruption_death' },
    { spellId: 1284251, name: 'Venom Coagulation', icon: 'inv_ability_poison_nova' },
    { spellId: 1284257, name: 'Contaminate', icon: 'ability_rogue_venomouswounds' },
    { spellId: 1284434, name: 'Toxic Droplets', icon: 'inv_ability_poison_orb' },
    { spellId: 1284458, name: 'Empowering Slam', icon: 'inv_mace_1h_pvppandarias3_c_01' },
    // Mythic-only (audit 2026-10-16, two ranked kills): Vashnik joins the fight and casts
    // Shifting Protovenom five times and Concealing Shadows three times a pull.
    { spellId: 1296878, name: 'Shifting Protovenom', icon: 'spell_deathvortex' },
    { spellId: 1297724, name: 'Concealing Shadows', icon: 'inv_icon_shadowcouncilorb_purple' },
  ],
  // Vashnik the Malignant.
  3455: [
    { spellId: 1280935, name: 'Dripping Fangs', icon: 'ability_creature_poison_01' },
    { spellId: 1282516, name: 'Malignant Catalyst', icon: 'inv_ability_poison_groundstate' },
    { spellId: 1282509, name: 'Malignant Catalyst', icon: 'inv_ability_poison_orb' },
    { spellId: 1284663, name: 'Imbibe', icon: 'spell_nature_poisoncleansingtotem' },
    { spellId: 1285979, name: 'Caustic Surge', icon: 'spell_shaman_firenova' },
    { spellId: 1280189, name: 'Malignant Burst', icon: 'ability_rogue_deviouspoisons' },
    { spellId: 1291530, name: 'Sanguineous Fortitude', icon: 'inv_10_elementalcombinedfoozles_blood' },
    { spellId: 1304459, name: 'Malignance', icon: 'ability_creature_disease_02' },
  ],
  // Nek'zali the Soulcoiler. Ritual Burn is excluded (367 casts in one pull, a per-tick effect;
  // 535 across the week-1 night, which confirms the call). Week 1 added Ritual of Awakening, the
  // cast that starts the intermission, plus Invoke and the sibling ids Summoner Jawae and Echo of
  // Jawae use for Soul Transfer and Soulcoil Ignition.
  3470: [
    { spellId: 1285681, name: 'Soulcoil Ignition', icon: 'spell_shadow_soulleech_2' },
    { spellId: 1293664, name: 'Soulcoil Ignition', icon: 'spell_shadow_soulleech_2' },
    { spellId: 1293660, name: 'Soulcoil Ignition', icon: 'inv_helm_mail_raidshamanmythic_s_01' },
    { spellId: 1284103, name: 'Possession Barrage', icon: 'spell_shadow_possession' },
    { spellId: 1289902, name: 'Soul Transfer', icon: 'ability_necrolord_fleshcraft' },
    { spellId: 1293211, name: 'Soul Transfer', icon: 'ability_necrolord_fleshcraft' },
    { spellId: 1292248, name: 'Soul Transfer', icon: 'ability_necrolord_fleshcraft' },
    { spellId: 1295124, name: 'Ritual of Awakening', icon: 'inv_helm_mail_raidshamanmythic_s_01' },
    { spellId: 1299673, name: 'Invoke', icon: 'warrior_disruptingshout' },
    { spellId: 1294742, name: 'Hungering Pyre', icon: 'ability_mage_livingbomb' },
    { spellId: 1289855, name: 'Hungering Pyre', icon: 'ability_mage_livingbomb' },
    { spellId: 1287533, name: 'Gravebound Advance', icon: 'spell_necro_undyingrelentlessness' },
  ],
  // Ula'tek. Seeded from the week-1 live pulls in QxhvCpGFWrPL64Rg (f41-f44, Normal:
  // three wipes plus the kill), the first sampled report to contain a pull. Excluded: `Defect: Weakened`, an internal state
  // flag on the Weakened Doomscale add rather than a cast the raid reacts to, and Anti-Magic Zone,
  // a player effect WCL sources to Environment. Caustic Waves, Spectral Coils, Writhing Gestation
  // and Call of the Serpent each log under sibling ids, all whitelisted.
  3492: [
    { spellId: 1298367, name: "Mother's Wrath", icon: 'inv_misc_monsterfang_02' },
    { spellId: 1286860, name: 'Rage of the Shackled', icon: 'inv_121_raid_achievement_ulatek' },
    { spellId: 1301007, name: 'Unchecked Rage', icon: 'ability_evoker_dragonrage2' },
    { spellId: 1292211, name: 'Caustic Waves', icon: 'inv_ability_poison_wave' },
    { spellId: 1308973, name: 'Caustic Waves', icon: 'inv_ability_poison_wave' },
    { spellId: 1309074, name: 'Caustic Waves', icon: 'inv_ability_poison_wave' },
    { spellId: 1311807, name: 'Caustic Waves', icon: 'inv_ability_poison_wave' },
    { spellId: 1300751, name: 'Call of the Serpent', icon: '8125100' },
    { spellId: 1304012, name: 'Call of the Serpent', icon: '8125100' },
    { spellId: 1295905, name: "Serpent's Bite", icon: 'inv_121_trinket_raid_ulatek_fang_red' },
    { spellId: 1315341, name: 'Circling Prey', icon: 'inv_offhand_1h_ulatek_d_01' },
    { spellId: 1301512, name: 'Submerge', icon: 'inv_ability_poison_orb' },
    { spellId: 1299526, name: 'Venomous Heart', icon: 'inv_121_trinket_raid_ulatek_heart' },
    { spellId: 1299010, name: 'Spectral Coils', icon: 'spell_animamaldraxxus_nova' },
    { spellId: 1308927, name: 'Spectral Coils', icon: 'spell_animamaldraxxus_nova' },
    { spellId: 1290990, name: 'Writhing Gestation', icon: 'rogue_leeching_poison' },
    { spellId: 1302950, name: 'Writhing Gestation', icon: 'rogue_leeching_poison' },
    { spellId: 1301117, name: 'Grasping Fangs', icon: 'inv_121_trinket_raid_ulatek_ulatekclaw' },
    { spellId: 1301213, name: 'Shadow Molt', icon: 'spell_warlock_demonsoul' },
    { spellId: 1305709, name: 'Desperate Thrash', icon: 'artifactability_feraldruid_ashamanesbite' },
    { spellId: 1296301, name: 'Mephitic Thrash', icon: 'ability_creature_poison_04' },
    { spellId: 1299206, name: 'Rattler Slam', icon: 'spell_shaman_earthquake' },
    { spellId: 1301800, name: 'Acidic Burst', icon: 'ability_creature_poison_05' },
    // Live Heroic/Mythic (audit 2026-10-16, four ranked kills): Ula'tek's own Caustic Waves and
    // Submerge casts carry new ids (1319282, 1292566; the seeded 1301512 Submerge still fires on
    // Mythic), plus Call of the Serpent 1315541 and Toxic Incubation. Toxin Cloud is the stalker's
    // cloud cast (5-9 a pull); Fester Burst is the Mythic Blightscale Wretch cast (6 a pull).
    { spellId: 1319282, name: 'Caustic Waves', icon: 'inv_ability_poison_wave' },
    { spellId: 1292566, name: 'Submerge', icon: 'inv_snake_green' },
    { spellId: 1315541, name: 'Call of the Serpent', icon: '8125100' },
    { spellId: 1299759, name: 'Toxic Incubation', icon: 'ability_creature_poison_02' },
    { spellId: 1295995, name: 'Toxin Cloud', icon: 'spell_shadow_plaguecloud' },
    { spellId: 1310763, name: 'Fester Burst', icon: 'inv_ability_poison_nova' },
  ],
  // The Lost Explorers. A multi-NPC encounter, so the whitelist spans the named explorers rather
  // than one boss unit. Evil Eyes / Throw Junk are excluded as per-tick chip damage, and week 1 put
  // the second Shredding Shards id (1310616, 28 casts a pull) in the same bucket. Hoji's Shadow
  // Breath is excluded for the same reason. Blink Nova, Mighty Thud, Mor'zahi's Command and Final
  // Ascension all gained sibling ids from the live kill.
  3497: [
    { spellId: 1296021, name: 'Blink Nova', icon: 'spell_arcane_blink' },
    { spellId: 1296025, name: 'Blink Nova', icon: 'spell_arcane_blink' },
    { spellId: 1295854, name: 'Shredding Shards', icon: 'spell_frost_iceshard' },
    { spellId: 1295891, name: 'Frostfire Volley', icon: 'spell_fire_firebolt02' },
    { spellId: 1301667, name: 'Dark Whispers', icon: 'inv_hextrollpet_red' },
    { spellId: 1296062, name: 'Shell Spin', icon: 'inv_cape_special_turtleshell_c_02' },
    { spellId: 1296095, name: 'Mighty Thud', icon: 'spell_sandexplosion' },
    { spellId: 1296094, name: 'Mighty Thud', icon: 'spell_sandexplosion' },
    { spellId: 1296133, name: 'Mighty Thud', icon: 'spell_sandexplosion' },
    { spellId: 1296135, name: 'Mighty Thud', icon: 'spell_sandexplosion' },
    { spellId: 1297625, name: 'Explosive Surprise', icon: 'inv_misc_bomb_01' },
    { spellId: 1292796, name: 'Creepy Flames', icon: 'trade_engineering' },
    { spellId: 1310028, name: 'Relic Rupture', icon: 'spell_necro_chillofdeath' },
    { spellId: 1297022, name: 'Mor’zahi’s Command', icon: 'inv_anguish_missile' },
    { spellId: 1296975, name: 'Mor’zahi’s Command', icon: 'inv_anguish_missile' },
    { spellId: 1297075, name: 'Final Ascension', icon: 'spell_animarevendreth_nova' },
    { spellId: 1292779, name: 'Final Ascension', icon: 'spell_animarevendreth_nova' },
    // Mythic-only (audit 2026-10-16): Scrollsage Iku's Icebound Flames, twice a pull.
    { spellId: 1286922, name: 'Icebound Flames', icon: 'ability_mage_frostfirebolt' },
  ],
  // Kith'ix, the tenth encounter (registered 2026-10-16). Seeded from four ranked live kills, two
  // Heroic and two Mythic (audit-tier-12-1.ts, 2026-10-16), which agree on the whole kit: seven
  // rows, every one kept by the deriver. Voidweave is the Voidweaver adds' cast (about one every
  // two minutes per add) and Venom Roar the Venomous Hulks'; the rest are the boss's own casts.
  3513: [
    { spellId: 1301479, name: 'Eightfold Eclipse', icon: 'inv_nullstone_void' },
    { spellId: 1304930, name: 'Dark Devastation', icon: 'inv_1205_voidforge_fluctuatingvoidcores_midnight' },
    { spellId: 1304424, name: 'Extinguish', icon: 'inv_elemental_primal_shadow' },
    { spellId: 1302951, name: 'Suffocating Darkness', icon: 'inv_112_raidtrinkets_blobofswirlingvoid_gold' },
    { spellId: 1318467, name: 'Negation', icon: 'spell_shadow_seedofdestruction' },
    { spellId: 1302884, name: 'Venom Roar', icon: 'ability_creature_poison_02' },
    { spellId: 1302333, name: 'Voidweave', icon: 'inv_cosmicvoid_beam' },
  ],
};

/**
 * Every tracked encounter across every tier, keyed by LIVE WCL encounterID. Archived tiers stay in
 * here permanently: a lookup is never gated on whether we still develop for that tier.
 */
export const BOSS_ABILITIES: Record<number, BossAbilityDef[]> = {
  ...MIDNIGHT_S1_ABILITIES,
  ...VENOMOUS_ABYSS_ABILITIES,
};

/**
 * Tracked boss abilities for an encounter (empty when the encounter is not in the seed).
 *
 * Accepts a PTR encounterID as well as a live one, so PTR reports render the Boss row against the
 * same curation the live tier will use.
 */
export function bossAbilitiesFor(encounterID: number): BossAbilityDef[] {
  return BOSS_ABILITIES[liveEncounterID(encounterID)] ?? [];
}
