import type { AbilityDef, AbilityCategory } from './types.js';
import { TRINKET_ABILITIES } from './trinkets.js';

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
  { id: 31224, name: 'Cloak of Shadows', category: 'immunity', class: 'Rogue', cooldownSec: 120, durationSec: 5, icon: 'spell_shadow_nethercloak' },

  // ---- Personal defensives ---------------------------------------------
  { id: 871, name: 'Shield Wall', category: 'defensive_personal', class: 'Warrior', cooldownSec: 240, durationSec: 8, icon: 'ability_warrior_shieldwall' },
  { id: 12975, name: 'Last Stand', category: 'defensive_personal', class: 'Warrior', cooldownSec: 180, durationSec: 15, icon: 'spell_holy_ashestoashes' },
  // Ret casts Divine Protection under its own id (403876, vs 498 for Holy/Prot); Shield of Vengeance
  // (184662) is now baked into Divine Protection, so fold both into this one defensive identity.
  { id: 498, name: 'Divine Protection', category: 'defensive_personal', class: 'Paladin', aliases: [403876, 184662], cooldownSec: 60, durationSec: 8, icon: 'spell_holy_divineprotection' },
  { id: 22812, name: 'Barkskin', category: 'defensive_personal', class: 'Druid', cooldownSec: 60, durationSec: 8, icon: 'spell_nature_stoneclawtotem' },
  { id: 61336, name: 'Survival Instincts', category: 'defensive_personal', class: 'Druid', cooldownSec: 180, durationSec: 6, icon: 'ability_druid_tigersroar' },
  { id: 48792, name: 'Icebound Fortitude', category: 'defensive_personal', class: 'DeathKnight', cooldownSec: 180, durationSec: 8, icon: 'spell_deathknight_iceboundfortitude' },
  { id: 48707, name: 'Anti-Magic Shell', category: 'defensive_personal', class: 'DeathKnight', cooldownSec: 60, durationSec: 5, icon: 'spell_shadow_antimagicshell' },
  { id: 55233, name: 'Vampiric Blood', category: 'defensive_personal', class: 'DeathKnight', cooldownSec: 90, durationSec: 10, icon: 'spell_deathknight_vampiricblood' },
  { id: 109304, name: 'Exhilaration', category: 'defensive_personal', class: 'Hunter', cooldownSec: 120, icon: 'ability_hunter_onewithnature' },
  { id: 11426, name: 'Ice Barrier', category: 'defensive_personal', class: 'Mage', cooldownSec: 25, durationSec: 60, icon: 'spell_ice_lament' },
  { id: 115203, name: 'Fortifying Brew', category: 'defensive_personal', class: 'Monk', cooldownSec: 360, durationSec: 15, icon: 'ability_monk_fortifyingale_new' },
  // For healer Priests, Desperate Prayer reads as part of the cooldown kit (Cooldowns tab); for
  // Shadow it stays a personal defensive.
  { id: 19236, name: 'Desperate Prayer', category: 'defensive_personal', class: 'Priest', specCategory: { Holy: 'healer_cd', Discipline: 'healer_cd' }, cooldownSec: 90, durationSec: 10, icon: 'spell_holy_testoffaith' },
  { id: 47585, name: 'Dispersion', category: 'defensive_personal', class: 'Priest', spec: 'Shadow', cooldownSec: 120, durationSec: 6, icon: 'spell_shadow_dispersion' },
  { id: 5277, name: 'Evasion', category: 'defensive_personal', class: 'Rogue', cooldownSec: 120, durationSec: 10, icon: 'spell_shadow_shadowward' },
  { id: 1966, name: 'Feint', category: 'defensive_personal', class: 'Rogue', cooldownSec: 15, durationSec: 6, icon: 'ability_rogue_feint' },
  { id: 108271, name: 'Astral Shift', category: 'defensive_personal', class: 'Shaman', cooldownSec: 90, durationSec: 8, icon: 'ability_shaman_astralshift' },
  { id: 104773, name: 'Unending Resolve', category: 'defensive_personal', class: 'Warlock', cooldownSec: 180, durationSec: 8, icon: 'spell_shadow_demonictactics' },
  { id: 108416, name: 'Dark Pact', category: 'defensive_personal', class: 'Warlock', cooldownSec: 60, durationSec: 20, icon: 'spell_shadow_deathpact' },
  { id: 198589, name: 'Blur', category: 'defensive_personal', class: 'DemonHunter', cooldownSec: 60, durationSec: 10, icon: 'ability_demonhunter_blur' },
  { id: 363916, name: 'Obsidian Scales', category: 'defensive_personal', class: 'Evoker', cooldownSec: 90, durationSec: 12, icon: 'ability_evoker_obsidianscales' },

  // ---- Externals (cast on an ally) — their own filter section (#26) ------
  { id: 33206, name: 'Pain Suppression', category: 'defensive_external', class: 'Priest', spec: 'Discipline', cooldownSec: 180, durationSec: 8, icon: 'spell_holy_painsupression' },
  { id: 47788, name: 'Guardian Spirit', category: 'defensive_external', class: 'Priest', spec: 'Holy', cooldownSec: 180, durationSec: 10, icon: 'spell_holy_guardianspirit' },
  { id: 1022, name: 'Blessing of Protection', category: 'defensive_external', class: 'Paladin', cooldownSec: 300, durationSec: 10, icon: 'spell_holy_sealofprotection' },
  { id: 6940, name: 'Blessing of Sacrifice', category: 'defensive_external', class: 'Paladin', cooldownSec: 120, durationSec: 12, icon: 'spell_holy_sealofsacrifice' },
  { id: 102342, name: 'Ironbark', category: 'defensive_external', class: 'Druid', spec: 'Restoration', cooldownSec: 90, durationSec: 12, icon: 'spell_druid_ironbark' },
  { id: 116849, name: 'Life Cocoon', category: 'defensive_external', class: 'Monk', spec: 'Mistweaver', cooldownSec: 120, durationSec: 12, icon: 'ability_monk_chicocoon' },
  { id: 357170, name: 'Time Dilation', category: 'defensive_external', class: 'Evoker', spec: 'Preservation', cooldownSec: 60, icon: 'ability_evoker_timedilation' },

  // ---- Raid DR — group damage-reduction cooldowns (#26) ------------------
  { id: 97462, name: 'Rallying Cry', category: 'raid_dr', class: 'Warrior', cooldownSec: 180, durationSec: 10, icon: 'ability_toughness' },
  // Aura Mastery is a Holy + Prot raid-DR cooldown (#39): exclude only Ret rather than spec-locking to Holy.
  { id: 31821, name: 'Aura Mastery', category: 'raid_dr', class: 'Paladin', excludeSpecs: ['Retribution'], cooldownSec: 180, durationSec: 8, icon: 'spell_holy_auramastery' },
  { id: 51052, name: 'Anti-Magic Zone', category: 'raid_dr', class: 'DeathKnight', cooldownSec: 120, durationSec: 8, icon: 'spell_deathknight_antimagiczone' },
  { id: 62618, name: 'Power Word: Barrier', category: 'raid_dr', class: 'Priest', spec: 'Discipline', cooldownSec: 180, durationSec: 10, icon: 'spell_holy_powerwordbarrier' },
  { id: 196718, name: 'Darkness', category: 'raid_dr', class: 'DemonHunter', cooldownSec: 300, durationSec: 8, icon: 'ability_demonhunter_darkness' },

  // ---- Healer cooldowns — raid-heal / throughput CDs (#26) ---------------
  { id: 740, name: 'Tranquility', category: 'healer_cd', class: 'Druid', spec: 'Restoration', cooldownSec: 180, durationSec: 8, icon: 'spell_nature_tranquility' },
  { id: 64843, name: 'Divine Hymn', category: 'healer_cd', class: 'Priest', spec: 'Holy', cooldownSec: 180, durationSec: 8, icon: 'spell_holy_divinehymn' },
  // Spirit Link Totem redistributes + 10% DR, but the user tracks it alongside the healer's other
  // throughput CDs, so it lives in the Cooldowns tab rather than Externals & DR.
  { id: 98008, name: 'Spirit Link Totem', category: 'healer_cd', class: 'Shaman', spec: 'Restoration', cooldownSec: 180, durationSec: 6, icon: 'spell_shaman_spiritlink' },
  { id: 115310, name: 'Revival', category: 'healer_cd', class: 'Monk', spec: 'Mistweaver', cooldownSec: 180, icon: 'spell_monk_revival' },

  // ---- Major DPS cooldowns ---------------------------------------------
  { id: 107574, name: 'Avatar', category: 'major_dps', class: 'Warrior', cooldownSec: 90, durationSec: 20, icon: 'warrior_talent_icon_avatar' },
  { id: 1719, name: 'Recklessness', category: 'major_dps', class: 'Warrior', cooldownSec: 90, durationSec: 12, icon: 'warrior_talent_icon_innerrage' },
  { id: 31884, name: 'Avenging Wrath', category: 'major_dps', class: 'Paladin', cooldownSec: 120, durationSec: 20, icon: 'spell_holy_avenginewrath' },
  { id: 190319, name: 'Combustion', category: 'major_dps', class: 'Mage', spec: 'Fire', cooldownSec: 120, durationSec: 10, icon: 'spell_fire_sealoffire' },
  // Icy Veins removed in 12.0.x; Ray of Frost is Frost's major CD (#26). See the Mage block below.
  // 12.1: Havoc's Metamorphosis press logs as 200166 (27 of 27 sampled Havoc casters, 2026-10-16 audit); 191427 never fires.
  { id: 191427, name: 'Metamorphosis', category: 'major_dps', class: 'DemonHunter', aliases: [200166], cooldownSec: 240, durationSec: 20, icon: 'ability_demonhunter_metamorphasisdps' },
  { id: 13750, name: 'Adrenaline Rush', category: 'major_dps', class: 'Rogue', cooldownSec: 180, durationSec: 20, icon: 'spell_shadow_shadowworddominate' },
  { id: 1856, name: 'Vanish', category: 'utility', class: 'Rogue', cooldownSec: 120, icon: 'ability_vanish' },
  { id: 375087, name: 'Dragonrage', category: 'major_dps', class: 'Evoker', spec: 'Devastation', cooldownSec: 120, durationSec: 18, icon: 'ability_evoker_dragonrage' },

  // ---- Interrupts -------------------------------------------------------
  // Interrupts are hidden from each class's healer spec via `excludeSpecs` — only Resto Shaman
  // (Wind Shear) keeps an interrupt section (#26).
  { id: 6552, name: 'Pummel', category: 'interrupt', class: 'Warrior', cooldownSec: 15, icon: 'inv_gauntlets_04' },
  { id: 96231, name: 'Rebuke', category: 'interrupt', class: 'Paladin', excludeSpecs: ['Holy'], cooldownSec: 15, icon: 'spell_holy_rebuke' },
  { id: 1766, name: 'Kick', category: 'interrupt', class: 'Rogue', cooldownSec: 15, icon: 'ability_kick' },
  { id: 2139, name: 'Counterspell', category: 'interrupt', class: 'Mage', cooldownSec: 24, icon: 'spell_frost_iceshock' },
  { id: 47528, name: 'Mind Freeze', category: 'interrupt', class: 'DeathKnight', cooldownSec: 15, icon: 'spell_deathknight_mindfreeze' },
  { id: 57994, name: 'Wind Shear', category: 'interrupt', class: 'Shaman', cooldownSec: 12, icon: 'spell_nature_cyclone' },
  { id: 116705, name: 'Spear Hand Strike', category: 'interrupt', class: 'Monk', excludeSpecs: ['Mistweaver'], cooldownSec: 15, icon: 'ability_monk_spearhand' },
  { id: 183752, name: 'Disrupt', category: 'interrupt', class: 'DemonHunter', cooldownSec: 15, icon: 'ability_demonhunter_consumemagic' },
  { id: 351338, name: 'Quell', category: 'interrupt', class: 'Evoker', excludeSpecs: ['Preservation'], cooldownSec: 20, icon: 'ability_evoker_quell' },
  { id: 187707, name: 'Muzzle', category: 'interrupt', class: 'Hunter', cooldownSec: 15, icon: 'ability_hunter_negate' },
  { id: 106839, name: 'Skull Bash', category: 'interrupt', class: 'Druid', excludeSpecs: ['Restoration'], cooldownSec: 15, icon: 'ability_druid_skullbash' },
  { id: 15487, name: 'Silence', category: 'interrupt', class: 'Priest', spec: 'Shadow', cooldownSec: 45, icon: 'ability_priest_silence' },

  // ---- Movement / utility ----------------------------------------------
  { id: 6544, name: 'Heroic Leap', category: 'movement', class: 'Warrior', aliases: [52174], cooldownSec: 45, icon: 'ability_heroicleap' },
  { id: 1953, name: 'Blink', category: 'movement', class: 'Mage', cooldownSec: 15, icon: 'spell_arcane_blink' },
  { id: 109132, name: 'Roll', category: 'movement', class: 'Monk', cooldownSec: 20, icon: 'ability_monk_roll' },
  { id: 358385, name: 'Landslide', category: 'crowd_control', class: 'Evoker', cooldownSec: 90, icon: 'ability_earthen_pillar' },

  // ---- Battle rez / raid utility ---------------------------------------
  // The combat rezzes share one raid-wide charge pool, so they read as one thing to a raid leader
  // regardless of who pressed it: their own sub-group rather than buried in Misc.
  { id: 20484, name: 'Rebirth', category: 'battle_rez', class: 'Druid', cooldownSec: 600, icon: 'spell_nature_reincarnation' },
  { id: 61999, name: 'Raise Ally', category: 'battle_rez', class: 'DeathKnight', cooldownSec: 600, icon: 'spell_shadow_deadofnight' },
  { id: 20707, name: 'Soulstone', category: 'battle_rez', class: 'Warlock', cooldownSec: 600, icon: 'spell_shadow_soulgem' },
  { id: 361227, name: 'Return', category: 'utility', class: 'Evoker', cooldownSec: 600, icon: 'ability_evoker_timedilation' },
  // Every source of the same 30% haste raid buff, which shares one raid-wide exhaustion debuff.
  { id: 2825, name: 'Bloodlust', category: 'lust', class: 'Shaman', cooldownSec: 300, durationSec: 40, icon: 'spell_nature_bloodlust' },
  { id: 32182, name: 'Heroism', category: 'lust', class: 'Shaman', cooldownSec: 300, durationSec: 40, icon: 'ability_shaman_heroism' },
  { id: 80353, name: 'Time Warp', category: 'lust', class: 'Mage', cooldownSec: 300, durationSec: 40, icon: 'ability_mage_timewarp' },
  // ===========================================================================
  // M1.5 seed expansion (2026-06-28): current-patch (Midnight 12.0.x) tactical kit
  // per class — major CDs, defensives, utility. Spell ids extracted from current
  // Wowhead class guides and validated against Wowhead; never from model memory.
  // ===========================================================================
  // 12.1 cast-id renames (audit 2026-10-16, 31 ranked Heroic/Mythic Venomous Abyss kills): where the
  // seed id never fires in live 12.1 logs and a same-named id does, the live id is an alias so the
  // entry keeps its category and both patches' logs resolve to one marker. Live ids and names were
  // read from WCL masterData and checked against the Wowhead lookup, not recalled.
  // ---- DeathKnight ----
  { id: 49028, name: 'Dancing Rune Weapon', category: 'major_dps', class: 'DeathKnight', icon: 'inv_sword_07' },
  { id: 194679, name: 'Rune Tap', category: 'defensive_personal', class: 'DeathKnight', icon: 'spell_deathknight_runetap' },
  { id: 42650, name: 'Army of the Dead', category: 'major_dps', class: 'DeathKnight', spec: 'Unholy', icon: 'spell_deathknight_armyofthedead' },
  { id: 152279, name: 'Breath of Sindragosa', category: 'major_dps', class: 'DeathKnight', spec: 'Frost', aliases: [1249658], icon: 'spell_deathknight_breathofsindragosa' },
  { id: 47568, name: 'Empower Rune Weapon', category: 'rotational', class: 'DeathKnight', spec: 'Frost', icon: 'inv_sword_62' }, // 12.1: 4.27/min, 20 casters (2026-10-16 audit), rotation by the 1/min cliff
  { id: 279302, name: 'Frostwyrm\'s Fury', category: 'major_dps', class: 'DeathKnight', spec: 'Frost', aliases: [1265384], icon: 'achievement_boss_sindragosa' },
  { id: 51271, name: 'Pillar of Frost', category: 'major_dps', class: 'DeathKnight', spec: 'Frost', icon: 'ability_deathknight_pillaroffrost' },
  { id: 48265, name: 'Death\'s Advance', category: 'movement', class: 'DeathKnight', icon: 'spell_shadow_demonicempathy' },
  { id: 212552, name: 'Wraith Walk', category: 'movement', class: 'DeathKnight', icon: 'inv_helm_plate_raiddeathknight_p_01' },
  { id: 49576, name: 'Death Grip', category: 'taunt', class: 'DeathKnight', icon: 'spell_deathknight_strangulate' },
  { id: 108199, name: 'Gorefiend\'s Grasp', category: 'crowd_control', class: 'DeathKnight', icon: 'ability_deathknight_aoedeathgrip' },
  // ---- DemonHunter ----
  { id: 203720, name: 'Demon Spikes', category: 'rotational', class: 'DemonHunter', icon: 'ability_demonhunter_demonspikes' }, // 12.1: 7.83/min (2026-10-16 audit), rotation by the 1/min cliff
  { id: 204021, name: 'Fiery Brand', category: 'defensive_personal', class: 'DemonHunter', icon: 'ability_demonhunter_fierybrand' },
  { id: 187827, name: 'Metamorphosis', category: 'defensive_personal', class: 'DemonHunter', icon: 'ability_demonhunter_metamorphasistank' },
  { id: 198013, name: 'Eye Beam', category: 'rotational', class: 'DemonHunter', icon: 'ability_demonhunter_eyebeam' }, // 12.1: 2.76/min, 27 casters (2026-10-16 audit), rotation by the 1/min cliff
  { id: 258860, name: 'Essence Break', category: 'rotational', class: 'DemonHunter', spec: 'Havoc', cooldownSec: 40, icon: 'spell_shadow_ritualofsacrifice' }, // 12.1: 1.80/min, 27 casters (2026-10-16 audit), rotation by the 1/min cliff
  { id: 212084, name: 'Fel Devastation', category: 'major_dps', class: 'DemonHunter', spec: 'Vengeance', icon: 'ability_demonhunter_feldevastation' },
  // Devourer's rotational burst (id + icon observed live 2026-07-19, report rd3aDhBPpZfztLj4:
  // ~65 casts over a 23-min key, Eye Beam cadence — hence no cooldownSec).
  { id: 1221150, name: 'Collapsing Star', category: 'rotational', class: 'DemonHunter', spec: 'Devourer', icon: 'inv_12_dh_void_ability_collapsingstar' }, // 12.1: 2.81/min, 16 casters (2026-10-16 audit), rotation by the 1/min cliff
  // The Hunt is a Havoc + Devourer CD (exclude Vengeance). Devourer casts a re-skinned version with a
  // different icon; the per-cast icon still comes from WCL masterData, so the live marker stays correct.
  { id: 370965, name: 'The Hunt', category: 'major_dps', class: 'DemonHunter', excludeSpecs: ['Vengeance'], icon: 'inv_ability_demonhunter_thehunt' },
  { id: 202137, name: 'Sigil of Silence', category: 'interrupt', class: 'DemonHunter', icon: 'ability_demonhunter_sigilofsilence' },
  { id: 278326, name: 'Consume Magic', category: 'dispel', class: 'DemonHunter', icon: 'spell_misc_zandalari_council_soulswap' },
  { id: 344865, name: 'Fel Rush', category: 'movement', class: 'DemonHunter', aliases: [195072], icon: 'ability_demonhunter_felrush' },
  { id: 189110, name: 'Infernal Strike', category: 'movement', class: 'DemonHunter', icon: 'ability_demonhunter_infernalstrike1' },
  { id: 198793, name: 'Vengeful Retreat', category: 'movement', class: 'DemonHunter', icon: 'ability_demonhunter_vengefulretreat2' },
  { id: 179057, name: 'Chaos Nova', category: 'crowd_control', class: 'DemonHunter', icon: 'spell_fire_felfirenova' },
  { id: 217832, name: 'Imprison', category: 'crowd_control', class: 'DemonHunter', icon: 'ability_demonhunter_imprison' },
  { id: 202138, name: 'Sigil of Chains', category: 'crowd_control', class: 'DemonHunter', icon: 'ability_demonhunter_sigilofchains' },
  { id: 207684, name: 'Sigil of Misery', category: 'crowd_control', class: 'DemonHunter', icon: 'ability_demonhunter_sigilofmisery' },
  // ---- Druid ----
  { id: 204066, name: 'Lunar Beam', category: 'defensive_personal', class: 'Druid', icon: 'spell_nature_moonglow' },
  { id: 33891, name: 'Incarnation: Tree of Life', category: 'healer_cd', class: 'Druid', spec: 'Restoration', icon: 'ability_druid_improvedtreeform' },
  { id: 106951, name: 'Berserk', category: 'major_dps', class: 'Druid', spec: 'Feral', icon: 'ability_druid_berserk' },
  { id: 50334, name: 'Berserk', category: 'major_dps', class: 'Druid', spec: 'Guardian', icon: 'ability_druid_berserk' },
  { id: 194223, name: 'Celestial Alignment', category: 'major_dps', class: 'Druid', spec: 'Balance', icon: 'spell_nature_natureguardian' },
  { id: 391528, name: 'Convoke the Spirits', category: 'major_dps', class: 'Druid', icon: 'inv_ability_druid_convokethespirits' },
  { id: 102543, name: 'Incarnation: Avatar of Ashamane', category: 'major_dps', class: 'Druid', spec: 'Feral', icon: 'spell_druid_incarnation' },
  { id: 102560, name: 'Incarnation: Chosen of Elune', category: 'major_dps', class: 'Druid', spec: 'Balance', icon: 'spell_druid_incarnation' },
  { id: 78675, name: 'Solar Beam', category: 'interrupt', class: 'Druid', spec: 'Balance', icon: 'ability_vehicle_sonicshockwave' },
  { id: 2782, name: 'Remove Corruption', category: 'dispel', class: 'Druid', icon: 'spell_holy_removecurse' },
  // Stampeding Roar logs under a DIFFERENT id per form: 77761 in Bear, 77764 in Cat, 106898 only
  // when cast in caster/moonkin form. Measured on live reports (tHWrbwRdF68JxNLG: 76/27/1 casts,
  // nGL2bcJ6HAxzdpjC: 68/26/1). Tracking 106898 alone missed almost every roar, since druids shift
  // to roar. The forms fold into one row/toggle; each cast still shows its own form's icon.
  { id: 106898, name: 'Stampeding Roar', category: 'raid_movement', class: 'Druid', aliases: [77761, 77764], icon: 'spell_druid_stampedingroar_cat' },
  { id: 99, name: 'Incapacitating Roar', category: 'crowd_control', class: 'Druid', icon: 'ability_druid_demoralizingroar' },
  { id: 29166, name: 'Innervate', category: 'utility', class: 'Druid', icon: 'spell_nature_lightning' },
  { id: 132158, name: 'Nature\'s Swiftness', category: 'utility', class: 'Druid', icon: 'spell_nature_ravenform' },
  // ---- Evoker ----
  { id: 359816, name: 'Dream Flight', category: 'healer_cd', class: 'Evoker', spec: 'Preservation', icon: 'ability_evoker_dreamflight' },
  { id: 363534, name: 'Rewind', category: 'healer_cd', class: 'Evoker', spec: 'Preservation', icon: 'ability_evoker_rewind' },
  // Stasis is two moments: 370537 stores the next 3 helpful spells, 370564 (same name in-game) pops
  // them. The release folds in as an alias so one row/toggle shows both markers per use.
  { id: 370537, name: 'Stasis', category: 'healer_cd', class: 'Evoker', spec: 'Preservation', aliases: [370564], icon: 'ability_evoker_stasis' },
  { id: 374227, name: 'Zephyr', category: 'raid_dr', class: 'Evoker', icon: 'ability_evoker_hoverblack' },
  // Breath of Eons drifted cast ids: 442204 is what current logs record (observed live 2026-07-19,
  // report rd3aDhBPpZfztLj4 — 403631 is absent from that report's masterData entirely). The alias
  // folds both into one row so older logs keep resolving.
  { id: 403631, name: 'Breath of Eons', category: 'major_dps', class: 'Evoker', spec: 'Augmentation', aliases: [442204], icon: 'ability_evoker_breathofeons' },
  // The empowered breaths fire on cooldown as rotation, not as a decision: in tHWrbwRdF68JxNLG's
  // longest pull one Preservation Evoker cast Dream Breath 19 times in 262s (7s to 30s apart).
  // `rotational` keeps them one click away without burying the tactical casts.
  { id: 357208, name: 'Fire Breath', category: 'rotational', class: 'Evoker', icon: 'ability_evoker_firebreath' },
  { id: 355936, name: 'Dream Breath', category: 'rotational', class: 'Evoker', spec: 'Preservation', cooldownSec: 30, icon: 'ability_evoker_dreambreath' },
  { id: 360995, name: 'Verdant Embrace', category: 'rotational', class: 'Evoker', spec: 'Preservation', cooldownSec: 24, icon: 'ability_evoker_rescue' },
  { id: 357210, name: 'Deep Breath', category: 'major_dps', class: 'Evoker', icon: 'ability_evoker_deepbreath' },
  { id: 374251, name: 'Cauterizing Flame', category: 'dispel', class: 'Evoker', icon: 'ability_evoker_fontofmagic_red' },
  { id: 360823, name: 'Naturalize', category: 'dispel', class: 'Evoker', icon: 'ability_evoker_fontofmagic_green' },
  { id: 358267, name: 'Hover', category: 'movement', class: 'Evoker', icon: 'ability_evoker_hover' },
  // Time Spiral frees every ally's own movement ability for 10s rather than moving the Evoker, so it
  // sits with the raid-wide mobility grants, not personal Movement. Id/icon/CD from Wowhead
  // (nether tooltip JSON, 2026-07-27), never model memory.
  { id: 374968, name: 'Time Spiral', category: 'raid_movement', class: 'Evoker', cooldownSec: 120, durationSec: 10, icon: 'ability_evoker_timespiral' },
  { id: 390386, name: 'Fury of the Aspects', category: 'lust', class: 'Evoker', icon: 'ability_evoker_furyoftheaspects' },
  { id: 372048, name: 'Oppressing Roar', category: 'crowd_control', class: 'Evoker', icon: 'ability_evoker_oppressingroar' },
  { id: 370665, name: 'Rescue', category: 'utility', class: 'Evoker', icon: 'ability_evoker_flywithme' },
  { id: 369459, name: 'Source of Magic', category: 'utility', class: 'Evoker', icon: 'ability_evoker_blue_01' },
  { id: 406732, name: 'Spatial Paradox', category: 'utility', class: 'Evoker', icon: 'ability_evoker_stretchtime' },
  { id: 404977, name: 'Time Skip', category: 'major_dps', class: 'Evoker', spec: 'Augmentation', cooldownSec: 180, durationSec: 2, icon: 'ability_evoker_timeskip' },
  { id: 370553, name: 'Tip the Scales', category: 'utility', class: 'Evoker', icon: 'ability_evoker_tipthescales' },
  // ---- Hunter ----
  { id: 264735, name: 'Survival of the Fittest', category: 'defensive_personal', class: 'Hunter', icon: 'spell_nature_spiritarmor' },
  { id: 53480, name: 'Roar of Sacrifice', category: 'defensive_external', class: 'Hunter', icon: 'ability_hunter_fervor' },
  { id: 193530, name: 'Aspect of the Wild', category: 'major_dps', class: 'Hunter', spec: 'BeastMastery', icon: 'spell_nature_protectionformnature' },
  { id: 19574, name: 'Bestial Wrath', category: 'rotational', class: 'Hunter', spec: 'BeastMastery', icon: 'ability_druid_ferociousbite' }, // 12.1: 1.87/min, 22 casters (2026-10-16 audit), rotation by the 1/min cliff
  { id: 321530, name: 'Bloodshed', category: 'major_dps', class: 'Hunter', spec: 'BeastMastery', icon: 'ability_druid_primaltenacity' },
  { id: 359844, name: 'Call of the Wild', category: 'major_dps', class: 'Hunter', spec: 'BeastMastery', icon: 'ability_hunter_callofthewild' },
  // Takedown is a Pack Leader (hero tree) ability shared by BM + Survival; left class-wide (no Hunter
  // hero-spec detection yet) so it isn't wrongly hidden from either.
  { id: 1250646, name: 'Takedown', category: 'major_dps', class: 'Hunter', icon: 'inv12_ability_hunter_takedown' },
  { id: 288613, name: 'Trueshot', category: 'major_dps', class: 'Hunter', spec: 'Marksmanship', icon: 'ability_trueshot' },
  { id: 266779, name: 'Coordinated Assault', category: 'major_dps', class: 'Hunter', spec: 'Survival', icon: 'inv_coordinatedassault' },
  { id: 360966, name: 'Spearhead', category: 'major_dps', class: 'Hunter', spec: 'Survival', icon: 'ability_hunter_spearhead' },
  { id: 147362, name: 'Counter Shot', category: 'interrupt', class: 'Hunter', icon: 'inv_ammo_arrow_03' },
  { id: 19801, name: 'Tranquilizing Shot', category: 'dispel', class: 'Hunter', icon: 'spell_nature_drowsy' },
  { id: 186257, name: 'Aspect of the Cheetah', category: 'movement', class: 'Hunter', icon: 'ability_mount_jungletiger' },
  { id: 781, name: 'Disengage', category: 'movement', class: 'Hunter', icon: 'ability_rogue_feint' },
  { id: 190925, name: 'Harpoon', category: 'movement', class: 'Hunter', icon: 'ability_hunter_harpoon' },
  { id: 109248, name: 'Binding Shot', category: 'crowd_control', class: 'Hunter', icon: 'spell_shaman_bindelemental' },
  { id: 19577, name: 'Intimidation', category: 'crowd_control', class: 'Hunter', icon: 'ability_devour' },
  { id: 53271, name: 'Master\'s Call', category: 'utility', class: 'Hunter', icon: 'ability_hunter_masterscall' },
  { id: 34477, name: 'Misdirection', category: 'utility', class: 'Hunter', icon: 'ability_hunter_misdirection' },
  { id: 272678, name: 'Primal Rage', category: 'lust', class: 'Hunter', icon: 'spell_shadow_unholyfrenzy' },
  // ---- Mage ----
  // Alter Time is a utility tool (rewinds position/health), not a defensive (#35).
  { id: 342245, name: 'Alter Time', category: 'utility', class: 'Mage', icon: 'spell_mage_altertime' },
  // Barriers/surges are spec-locked: Blazing Barrier + Combustion are Fire, Prismatic Barrier +
  // Arcane Surge are Arcane (#35).
  { id: 235313, name: 'Blazing Barrier', category: 'defensive_personal', class: 'Mage', spec: 'Fire', icon: 'ability_mage_moltenarmor' },
  // Greater Invisibility is a threat-drop / utility tool, not a tracked defensive (#39).
  { id: 110959, name: 'Greater Invisibility', category: 'utility', class: 'Mage', icon: 'ability_mage_greaterinvisibility' },
  { id: 235450, name: 'Prismatic Barrier', category: 'defensive_personal', class: 'Mage', spec: 'Arcane', icon: 'spell_magearmor' },
  // Ice Cold (Frostfire hero talent): a flat 70% DR on a 4 min CD — a Mage personal defensive (#35).
  { id: 414658, name: 'Ice Cold', category: 'defensive_personal', class: 'Mage', cooldownSec: 240, durationSec: 6, icon: 'spell_fire_bluefire' },
  { id: 365350, name: 'Arcane Surge', category: 'major_dps', class: 'Mage', spec: 'Arcane', icon: 'ability_mage_arcanesurge' },
  { id: 84714, name: 'Frozen Orb', category: 'major_dps', class: 'Mage', spec: 'Frost', cooldownSec: 60, icon: 'spell_frost_frozenorb' },
  { id: 205021, name: 'Ray of Frost', category: 'major_dps', class: 'Mage', spec: 'Frost', cooldownSec: 60, durationSec: 4, icon: 'ability_mage_rayoffrost' },
  { id: 475, name: 'Remove Curse', category: 'dispel', class: 'Mage', icon: 'spell_nature_removecurse' },
  { id: 212653, name: 'Shimmer', category: 'movement', class: 'Mage', icon: 'spell_arcane_massdispel' },
  // ---- Monk ----
  { id: 322507, name: 'Celestial Brew', category: 'defensive_personal', class: 'Monk', spec: 'Brewmaster', icon: 'ability_monk_ironskinbrew' },
  { id: 122470, name: 'Touch of Karma', category: 'defensive_personal', class: 'Monk', icon: 'ability_monk_touchofkarma' },
  { id: 325197, name: 'Invoke Chi-Ji, the Red Crane', category: 'healer_cd', class: 'Monk', spec: 'Mistweaver', icon: 'inv_pet_cranegod' },
  { id: 322118, name: 'Invoke Yu\'lon, the Jade Serpent', category: 'healer_cd', class: 'Monk', spec: 'Mistweaver', icon: 'ability_monk_dragonkick' },
  { id: 388615, name: 'Restoral', category: 'healer_cd', class: 'Monk', spec: 'Mistweaver', icon: 'ability_monk_tigerstyle' },
  // Celestial Conduit is a Conduit of the Celestials hero-talent ability: a healer CD for Mistweaver,
  // a DPS CD for Windwalker (#35). `heroSpec` gates it precisely to that hero tree when the log carries
  // WCL talent data; `excludeSpecs` is the no-talent-data fallback (Brewmaster can't take that tree).
  { id: 443028, name: 'Celestial Conduit', category: 'major_dps', class: 'Monk', heroSpec: 'ConduitOfTheCelestials', excludeSpecs: ['Brewmaster'], specCategory: { Mistweaver: 'healer_cd' }, icon: 'inv_ability_conduitofthecelestialsmonk_celestialconduit' },
  { id: 132578, name: 'Invoke Niuzao, the Black Ox', category: 'major_dps', class: 'Monk', spec: 'Brewmaster', icon: 'spell_monk_brewmaster_spec' },
  { id: 123904, name: 'Invoke Xuen, the White Tiger', category: 'major_dps', class: 'Monk', spec: 'Windwalker', icon: 'ability_monk_summontigerstatue' },
  { id: 1249625, name: 'Zenith', category: 'major_dps', class: 'Monk', spec: 'Windwalker', icon: 'inv_ability_monk_weaponsoforder' },
  { id: 218164, name: 'Detox', category: 'dispel', class: 'Monk', aliases: [115450], icon: 'ability_rogue_imrovedrecuperate' },
  { id: 101643, name: 'Transcendence', category: 'movement', class: 'Monk', icon: 'monk_ability_transcendence' },
  { id: 119996, name: 'Transcendence: Transfer', category: 'movement', class: 'Monk', icon: 'spell_shaman_spectraltransformation' },
  { id: 119381, name: 'Leg Sweep', category: 'crowd_control', class: 'Monk', icon: 'ability_monk_legsweep' },
  { id: 115078, name: 'Paralysis', category: 'crowd_control', class: 'Monk', icon: 'ability_monk_paralysis' },
  { id: 115546, name: 'Provoke', category: 'taunt', class: 'Monk', icon: 'ability_monk_provoke' },
  { id: 116844, name: 'Ring of Peace', category: 'crowd_control', class: 'Monk', icon: 'spell_monk_ringofpeace' },
  // Not an Evoker-only pattern: 12 casts in one 262s pull, 15s to 28s apart.
  { id: 116680, name: 'Thunder Focus Tea', category: 'rotational', class: 'Monk', icon: 'ability_monk_thunderfocustea' },
  // ---- Paladin ----
  { id: 31850, name: 'Ardent Defender', category: 'defensive_personal', class: 'Paladin', icon: 'spell_holy_ardentdefender' },
  { id: 86659, name: 'Guardian of Ancient Kings', category: 'defensive_personal', class: 'Paladin', icon: 'spell_holy_heroism' },
  // Shield of Vengeance (184662) folded into Divine Protection (498) — baked in as of current patch.
  { id: 204018, name: 'Blessing of Spellwarding', category: 'defensive_external', class: 'Paladin', icon: 'spell_holy_blessingofprotection' },
  { id: 633, name: 'Lay on Hands', category: 'defensive_external', class: 'Paladin', icon: 'spell_holy_layonhands' },
  // Divine Toll is a DPS cooldown for Ret/Prot but a healer cooldown for Holy (#26).
  { id: 375576, name: 'Divine Toll', category: 'major_dps', class: 'Paladin', specCategory: { Holy: 'healer_cd' }, icon: 'inv_ability_paladin_divinetoll' },
  { id: 200652, name: 'Tyr\'s Deliverance', category: 'healer_cd', class: 'Paladin', spec: 'Holy', icon: 'inv_mace_2h_artifactsilverhand_d_01' },
  { id: 343527, name: 'Execution Sentence', category: 'major_dps', class: 'Paladin', icon: 'spell_paladin_executionsentence' },
  { id: 255937, name: 'Wake of Ashes', category: 'rotational', class: 'Paladin', spec: 'Retribution', icon: 'inv_sword_2h_artifactashbringerfire_d_03' }, // 12.1: 1.96/min, 29 casters (2026-10-16 audit), rotation by the 1/min cliff
  { id: 4987, name: 'Cleanse', category: 'dispel', class: 'Paladin', icon: 'spell_holy_purify' },
  { id: 1044, name: 'Blessing of Freedom', category: 'utility', class: 'Paladin', icon: 'spell_holy_sealofvalor' },
  { id: 853, name: 'Hammer of Justice', category: 'crowd_control', class: 'Paladin', icon: 'spell_holy_sealofmight' },
  { id: 62124, name: 'Hand of Reckoning', category: 'taunt', class: 'Paladin', icon: 'spell_holy_unyieldingfaith' },
  // ---- Priest ----
  { id: 586, name: 'Fade', category: 'defensive_personal', class: 'Priest', icon: 'spell_magic_lesserinvisibilty' },
  // Vampiric Embrace is Shadow-only utility now (#26: not a defensive, not on Disc/Holy).
  { id: 15286, name: 'Vampiric Embrace', category: 'utility', class: 'Priest', spec: 'Shadow', icon: 'spell_shadow_unsummonbuilding' },
  { id: 200183, name: 'Apotheosis', category: 'healer_cd', class: 'Priest', spec: 'Holy', icon: 'ability_priest_ascension' },
  // Disc-only raid/healer CDs — were leaking onto Holy (#26).
  { id: 472433, name: 'Evangelism', category: 'healer_cd', class: 'Priest', spec: 'Discipline', icon: 'spell_holy_divineillumination' },
  { id: 421453, name: 'Ultimate Penitence', category: 'healer_cd', class: 'Priest', spec: 'Discipline', icon: 'ability_priest_ascendance' },
  { id: 391109, name: 'Dark Ascension', category: 'major_dps', class: 'Priest', spec: 'Shadow', icon: 'ability_priest_darkarchangel' },
  { id: 228260, name: 'Voidform', category: 'major_dps', class: 'Priest', spec: 'Shadow', icon: 'spell_priest_void-blast' },
  { id: 32375, name: 'Mass Dispel', category: 'dispel', class: 'Priest', icon: 'spell_arcane_massdispel' },
  { id: 73325, name: 'Leap of Faith', category: 'utility', class: 'Priest', icon: 'priest_spell_leapoffaith_a' },
  { id: 10060, name: 'Power Infusion', category: 'utility', class: 'Priest', icon: 'spell_holy_powerinfusion' },
  { id: 8122, name: 'Psychic Scream', category: 'crowd_control', class: 'Priest', icon: 'spell_shadow_psychicscream' },
  // ---- Rogue ----
  { id: 185311, name: 'Crimson Vial', category: 'defensive_personal', class: 'Rogue', icon: 'ability_rogue_crimsonvial' },
  { id: 360194, name: 'Deathmark', category: 'major_dps', class: 'Rogue', icon: 'ability_rogue_deathmark' },
  { id: 51690, name: 'Killing Spree', category: 'major_dps', class: 'Rogue', icon: 'inv_112_rogue_betweentheeyes' },
  { id: 385627, name: 'Kingsbane', category: 'major_dps', class: 'Rogue', icon: 'inv_knife_1h_artifactgarona_d_01' },
  { id: 121471, name: 'Shadow Blades', category: 'major_dps', class: 'Rogue', icon: 'inv_knife_1h_grimbatolraid_d_03' },
  { id: 185313, name: 'Shadow Dance', category: 'rotational', class: 'Rogue', icon: 'ability_rogue_shadowdance' }, // 12.1: 3.16/min, 16 casters (2026-10-16 audit), rotation by the 1/min cliff
  { id: 195457, name: 'Grappling Hook', category: 'movement', class: 'Rogue', icon: 'ability_rogue_grapplinghook' },
  { id: 36554, name: 'Shadowstep', category: 'movement', class: 'Rogue', icon: 'ability_rogue_shadowstep' },
  { id: 2983, name: 'Sprint', category: 'movement', class: 'Rogue', icon: 'ability_rogue_sprint' },
  { id: 2094, name: 'Blind', category: 'crowd_control', class: 'Rogue', icon: 'spell_shadow_mindsteal' },
  { id: 114018, name: 'Shroud of Concealment', category: 'utility', class: 'Rogue', icon: 'ability_rogue_shroudofconcealment' },
  { id: 57934, name: 'Tricks of the Trade', category: 'utility', class: 'Rogue', icon: 'ability_rogue_tricksofthetrade' },
  // ---- Shaman ----
  { id: 198103, name: 'Earth Elemental', category: 'defensive_personal', class: 'Shaman', cooldownSec: 300, icon: 'spell_nature_earthelemental_totem' },
  { id: 207399, name: 'Ancestral Protection Totem', category: 'healer_cd', class: 'Shaman', spec: 'Restoration', icon: 'spell_nature_reincarnation' },
  // The three Ascendances are spec-locked so a Shaman only sees their own (#39): 114050 = Flame
  // (Elemental, DPS), 114051 = Air (Enhancement, DPS), 114052 = Water (Restoration, healer CD).
  { id: 114050, name: 'Ascendance', category: 'major_dps', class: 'Shaman', spec: 'Elemental', icon: 'spell_fire_elementaldevastation' },
  { id: 114052, name: 'Ascendance', category: 'healer_cd', class: 'Shaman', spec: 'Restoration', cooldownSec: 180, icon: 'spell_fire_elementaldevastation' },
  { id: 108280, name: 'Healing Tide Totem', category: 'healer_cd', class: 'Shaman', spec: 'Restoration', icon: 'ability_shaman_healingtide' },
  { id: 114051, name: 'Ascendance', category: 'major_dps', class: 'Shaman', spec: 'Enhancement', icon: 'spell_fire_elementaldevastation' },
  { id: 384352, name: 'Doom Winds', category: 'major_dps', class: 'Shaman', icon: 'ability_ironmaidens_swirlingvortex' },
  { id: 444995, name: 'Surging Totem', category: 'rotational', class: 'Shaman', icon: 'inv_ability_totemicshaman_surgingtotem' }, // 12.1: 2.16/min, 20 casters (2026-10-16 audit), rotation by the 1/min cliff
  { id: 191634, name: 'Stormkeeper', category: 'major_dps', class: 'Shaman', icon: 'ability_thunderking_lightningwhip' },
  { id: 51886, name: 'Cleanse Spirit', category: 'dispel', class: 'Shaman', icon: 'ability_shaman_cleansespirit' },
  { id: 370, name: 'Purge', category: 'dispel', class: 'Shaman', icon: 'spell_nature_purge' },
  { id: 77130, name: 'Purify Spirit', category: 'dispel', class: 'Shaman', icon: 'ability_shaman_cleansespirit' },
  { id: 192077, name: 'Wind Rush Totem', category: 'raid_movement', class: 'Shaman', icon: 'ability_shaman_windwalktotem' },
  { id: 192058, name: 'Capacitor Totem', category: 'crowd_control', class: 'Shaman', icon: 'spell_nature_brilliance' },
  { id: 16191, name: 'Mana Tide Totem', category: 'utility', class: 'Shaman', icon: 'ability_shaman_manatidetotem' },
  { id: 8143, name: 'Tremor Totem', category: 'utility', class: 'Shaman', icon: 'spell_nature_tremortotem' },
  // ---- Warlock ----
  { id: 1257052, name: 'Dark Harvest', category: 'major_dps', class: 'Warlock', spec: 'Affliction', cooldownSec: 60, icon: 'inv_ability_warlock_soulrot' },
  { id: 267171, name: 'Demonic Strength', category: 'major_dps', class: 'Warlock', icon: 'ability_warlock_demonicempowerment' },
  { id: 1276452, name: 'Grimoire: Imp Lord', category: 'major_dps', class: 'Warlock', spec: 'Demonology', cooldownSec: 120, icon: 'inv_imp3_purple' },
  { id: 80240, name: 'Havoc', category: 'major_dps', class: 'Warlock', spec: 'Destruction', icon: 'ability_warlock_baneofhavoc' },
  { id: 205180, name: 'Summon Darkglare', category: 'major_dps', class: 'Warlock', icon: 'inv_beholderwarlock' },
  { id: 265187, name: 'Summon Demonic Tyrant', category: 'major_dps', class: 'Warlock', icon: 'inv_summondemonictyrant' },
  { id: 1122, name: 'Summon Infernal', category: 'major_dps', class: 'Warlock', icon: 'spell_shadow_summoninfernal' },
  { id: 89766, name: 'Axe Toss', category: 'interrupt', class: 'Warlock', icon: 'ability_warrior_titansgrip' },
  { id: 19647, name: 'Spell Lock', category: 'interrupt', class: 'Warlock', icon: 'spell_shadow_mindrot' },
  { id: 111400, name: 'Burning Rush', category: 'movement', class: 'Warlock', icon: 'ability_deathwing_sealarmorbreachtga' },
  { id: 48018, name: 'Demonic Circle', category: 'movement', class: 'Warlock', icon: 'spell_shadow_demoniccirclesummon' },
  { id: 111771, name: 'Demonic Gateway', category: 'movement', class: 'Warlock', icon: 'spell_warlock_demonicportal_green' },
  { id: 6789, name: 'Mortal Coil', category: 'crowd_control', class: 'Warlock', icon: 'ability_warlock_mortalcoil' },
  { id: 30283, name: 'Shadowfury', category: 'crowd_control', class: 'Warlock', icon: 'ability_warlock_shadowfurytga' },
  // ---- Warrior ----
  { id: 1160, name: 'Demoralizing Shout', category: 'defensive_personal', class: 'Warrior', icon: 'ability_warrior_warcry' },
  { id: 236385, name: 'Die by the Sword', category: 'defensive_personal', class: 'Warrior', aliases: [118038], icon: 'ability_warrior_challange' },
  { id: 184364, name: 'Enraged Regeneration', category: 'defensive_personal', class: 'Warrior', icon: 'ability_warrior_focusedrage' },
  { id: 23920, name: 'Spell Reflection', category: 'defensive_personal', class: 'Warrior', icon: 'ability_warrior_shieldreflection' },
  { id: 3411, name: 'Intervene', category: 'defensive_external', class: 'Warrior', icon: 'ability_warrior_victoryrush' },
  { id: 227847, name: 'Bladestorm', category: 'major_dps', class: 'Warrior', icon: 'ability_warrior_bladestorm' },
  { id: 208086, name: 'Colossus Smash', category: 'major_dps', class: 'Warrior', icon: 'ability_warrior_colossussmash' },
  { id: 385059, name: 'Odyn\'s Fury', category: 'major_dps', class: 'Warrior', icon: 'inv_sword_1h_artifactvigfus_d_01' },
  { id: 100, name: 'Charge', category: 'movement', class: 'Warrior', icon: 'ability_warrior_charge' },
  { id: 6673, name: 'Battle Shout', category: 'utility', class: 'Warrior', icon: 'ability_warrior_battleshout' },
  { id: 1161, name: 'Challenging Shout', category: 'taunt', class: 'Warrior', icon: 'ability_bullrush' },
  { id: 46968, name: 'Shockwave', category: 'crowd_control', class: 'Warrior', icon: 'ability_warrior_shockwave' },
  { id: 107570, name: 'Storm Bolt', category: 'crowd_control', class: 'Warrior', icon: 'warrior_talent_icon_stormbolt' },
  { id: 355, name: 'Taunt', category: 'taunt', class: 'Warrior', icon: 'spell_nature_reincarnation' },
  // ===========================================================================
  // Curation pass (2026-06-28): per-spec additions. Ids/icons from the trusted
  // spell DB (Wowhead via /api/spells), never model memory.
  // ===========================================================================
  { id: 274156, name: 'Consumption', category: 'defensive_personal', class: 'DeathKnight', icon: 'inv_axe_2h_artifactmaw_d_01' },
  { id: 63560, name: 'Dark Transformation', category: 'major_dps', class: 'DeathKnight', spec: 'Unholy', aliases: [1233448], icon: 'achievement_boss_festergutrotface' },
  // Shadow casts Halo under its own shadow-damage id (120644, icon ability_priest_halo_shadow);
  // Holy/Disc cast 120517. Fold them into one "Halo" filter — the resolver shows each cast's real
  // per-variant icon, so Shadow renders the shadow halo and Holy the standard one. Ids verified
  // against live report casts (Shadow source -> 120644, Holy source -> 120517), not model memory.
  { id: 120517, name: 'Halo', category: 'major_dps', class: 'Priest', aliases: [120644], icon: 'ability_priest_halo' },
  // Void Torrent — Shadow-only channeled void spike; logs under 263165 (verified in live casts).
  { id: 263165, name: 'Void Torrent', category: 'major_dps', class: 'Priest', spec: 'Shadow', icon: 'spell_priest_voidsear' },
  { id: 102793, name: "Ursol's Vortex", category: 'crowd_control', class: 'Druid', icon: 'spell_druid_ursolsvortex' },
  // Typhoon logs under 61391 in current reports (the 132469 talent id never appears in cast events).
  { id: 61391, name: 'Typhoon', category: 'crowd_control', class: 'Druid', icon: 'ability_druid_typhoon' },
  { id: 22842, name: 'Frenzied Regeneration', category: 'defensive_personal', class: 'Druid', icon: 'ability_bullrush' },
  { id: 102558, name: 'Incarnation: Guardian of Ursoc', category: 'major_dps', class: 'Druid', spec: 'Guardian', icon: 'spell_druid_incarnation' },
  // ===========================================================================
  // 12.1 live-log additions (audit 2026-10-16). Each was untracked yet pressed by many sampled
  // raiders at a decision rate (casts per caster per minute well under the ~1/min cliff) across
  // 31 ranked Heroic/Mythic Venomous Abyss kills. Names and icons are WCL masterData; category is
  // the ability's role. Rotational-rate rows (Charge, Chastise, Holy Fire...) were left out.
  // Cooldown seconds are omitted rather than guessed.
  // ===========================================================================
  // ---- DeathKnight ----
  { id: 49039, name: 'Lichborne', category: 'defensive_personal', class: 'DeathKnight', icon: 'spell_shadow_raisedead' }, // 28 casters, 0.34/min
  { id: 48743, name: 'Death Pact', category: 'defensive_personal', class: 'DeathKnight', icon: 'spell_shadow_deathpact' }, // 6 casters, 0.26/min
  // ---- Druid ----
  // Wild Charge logs under a per-form id; all four fold into the caster-form press.
  { id: 102383, name: 'Wild Charge', category: 'movement', class: 'Druid', aliases: [16979, 49376, 102417], icon: 'ability_druid_owlkinfrenzy' }, // 35 casters
  { id: 88423, name: "Nature's Cure", category: 'dispel', class: 'Druid', spec: 'Restoration', icon: 'ability_shaman_cleansespirit' },
  // ---- Evoker ----
  { id: 365585, name: 'Expunge', category: 'dispel', class: 'Evoker', icon: 'ability_evoker_fontofmagic_green' },
  // ---- Mage ----
  { id: 55342, name: 'Mirror Image', category: 'defensive_personal', class: 'Mage', icon: 'spell_magic_lesserinvisibilty' }, // 17 casters, 0.31/min
  // ---- Monk ----
  { id: 322109, name: 'Touch of Death', category: 'major_dps', class: 'Monk', icon: 'ability_monk_touchofdeath' }, // 30 casters, 0.35/min
  { id: 116841, name: "Tiger's Lust", category: 'raid_movement', class: 'Monk', icon: 'ability_monk_tigerslust' }, // 15 casters
  // ---- Paladin ----
  { id: 190784, name: 'Divine Steed', category: 'movement', class: 'Paladin', icon: 'ability_paladin_divinesteed' }, // 56 casters, 0.84/min
  { id: 389539, name: 'Sentinel', category: 'defensive_personal', class: 'Paladin', spec: 'Protection', icon: 'spell_holy_holynova' }, // 13 casters
  { id: 115750, name: 'Blinding Light', category: 'crowd_control', class: 'Paladin', icon: 'ability_paladin_blindinglight' },
  { id: 213644, name: 'Cleanse Toxins', category: 'dispel', class: 'Paladin', excludeSpecs: ['Holy'], icon: 'spell_holy_renew' },
  // ---- Priest ----
  { id: 121536, name: 'Angelic Feather', category: 'raid_movement', class: 'Priest', icon: 'ability_priest_angelicfeather' }, // 43 casters, 0.98/min
  { id: 527, name: 'Purify', category: 'dispel', class: 'Priest', excludeSpecs: ['Shadow'], icon: 'spell_holy_dispelmagic' },
  // ---- Shaman ----
  { id: 79206, name: "Spiritwalker's Grace", category: 'utility', class: 'Shaman', icon: 'spell_shaman_spiritwalkersgrace' }, // 46 casters, 0.81/min
  { id: 192063, name: 'Gust of Wind', category: 'movement', class: 'Shaman', icon: 'inv_misc_volatileair' }, // 36 casters
  { id: 58875, name: 'Spirit Walk', category: 'movement', class: 'Shaman', spec: 'Enhancement', icon: 'ability_tracking' },
  { id: 383013, name: 'Poison Cleansing Totem', category: 'dispel', class: 'Shaman', icon: 'spell_nature_poisoncleansingtotem' },
  // ---- Consumables — pots & healthstones, their own section (#30) ------------
  // Class-less so they overlay into every player's Consumables section. Each potion TYPE folds all its
  // rarity/quality variants into ONE entry via `aliases` — function over type, so every variant shares
  // a single icon + filter toggle (canonical = the id seen in current reports):
  //   Health Potion  (1234768; folds Silvermoon other-rarity 1230866, Potent Healing 1262857, Basic Rejuvenation 1236590,
  //                   and the 12.1 Concentrated Silvermoon Health Potion 1295247: 149 of ~1,100 sampled raiders pressed it
  //                   in the 2026-10-16 Heroic/Mythic audit, where 1234768 itself no longer appears)
  //   Power Potion   (1236994 Potion of Recklessness; folds Light's Potential 1236616) — the DPS power pots
  //   Mana Potion    (1236648 Lightfused Mana Potion) — current Midnight 12.0 mana pot
  // Healthstone is a consumable for everyone BUT a personal defensive for Warlocks (who make it) via
  // `classCategory`. Demonic Healthstone is the Warlock's own enhanced stone, so it's class-scoped + a
  // defensive. Ids/icons verified vs WCL masterData on live reports.
  { id: 6262, name: 'Healthstone', category: 'consumable', classCategory: { Warlock: 'defensive_personal' }, cooldownSec: 60, icon: 'warlock_-healthstone' },
  { id: 452930, name: 'Demonic Healthstone', category: 'defensive_personal', class: 'Warlock', cooldownSec: 60, icon: 'warlock_-bloodstone' },
  { id: 1234768, name: 'Health Potion', category: 'consumable', aliases: [1230866, 1262857, 1236590, 1295247], cooldownSec: 300, icon: 'inv_potion_49' },
  // Filter icon = Light's Potential (#user pref); individual cast markers still show each variant's own icon.
  { id: 1236994, name: 'Power Potion', category: 'consumable', aliases: [1236616], cooldownSec: 300, icon: 'inv_12_profession_alchemy_lightpotion_yellow' },
  { id: 1236648, name: 'Mana Potion', category: 'consumable', cooldownSec: 300, icon: 'inv_12_profession_alchemy_lightpotion_blue' },

  // ---- Trinkets — on-use items, per tier, class-less (docs/SPEC-TRINKETS.md) ----
  // Curated in trinkets.ts (one list per tier, archived tiers kept verbatim) and merged here.
  ...TRINKET_ABILITIES,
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
  'raid_dr',
  'healer_cd',
  'major_dps',
  'consumable',
  'trinket',
  'interrupt',
  'movement',
  'raid_movement',
  'dispel',
  'crowd_control',
  'taunt',
  'battle_rez',
  'lust',
  'rotational',
  'utility',
  'custom',
]);
