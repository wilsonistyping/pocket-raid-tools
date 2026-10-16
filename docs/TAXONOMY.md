# Cooldown taxonomy — authoritative category reference

The source-of-truth list of which spells the analyzer tracks and **what category each belongs to**. This is a developer reference (not surfaced in the app). It is generated from the seed in `packages/core/src/taxonomy.ts` by `scripts/gen-taxonomy-doc.ts` (run `pnpm gen:taxonomy`); the seed stays the machine source, this file is the readable map to review categories against.

**Sourcing rule (CLAUDE.md):** ability *names/icons* come from WCL `masterData` at request time; *category* is curated from versioned community datasets (LibPlayerSpells-1.0 / WeakAuras / Wowhead), never from model memory. Cooldown/duration seconds drift per patch — treat them as a bootstrap, not gospel.

_295 spells tracked across 18 categories._

## Lanes & categories

The timeline groups categories into lanes:

- **Defensive** — Immunity (`immunity`), Personal defensive (`defensive_personal`)
- **Externals** — External (`defensive_external`)
- **Raid DR** — Raid DR (`raid_dr`)
- **Healer CDs** — Healer cooldown (`healer_cd`)
- **DPS CDs** — DPS cooldown (`major_dps`)
- **Consumables** — Consumable (`consumable`)
- **Trinkets** — Trinket (`trinket`)
- **Kicks** — Kicks (`interrupt`)
- **Utility** — Crowd Control (`crowd_control`), Movement (`movement`), Raid Movement (`raid_movement`), Dispel (`dispel`), Taunt (`taunt`), Battle Rez (`battle_rez`), Lust (`lust`), Rotational (`rotational`), Utility (Misc) (`utility`), Other (`other`)
- **Custom** — Custom (`custom`)

Utility is **hidden by default** in the timeline (toggle its lane label to show it).

---

## Immunity `immunity` · Defensive lane

> Full or near-full damage immunity (Divine Shield, Ice Block, Aspect of the Turtle).

_4 spells._

| Spell | ID | Class | Spec | Cooldown | Duration | Icon |
|---|---|---|---|---|---|---|
| Aspect of the Turtle | 186265 | Hunter | — | 180s | 8s | `ability_hunter_pet_turtle` |
| Ice Block | 45438 | Mage | — | 240s | 10s | `spell_frost_frost` |
| Divine Shield | 642 | Paladin | — | 300s | 8s | `spell_holy_divineshield` |
| Cloak of Shadows | 31224 | Rogue | — | 120s | 5s | `spell_shadow_nethercloak` |

## Personal defensive `defensive_personal` · Defensive lane

> Self-cast survival cooldown (Shield Wall, Barkskin, Icebound Fortitude). Also the shared consumables Healthstone + health potion.

_46 spells._

| Spell | ID | Class | Spec | Cooldown | Duration | Icon |
|---|---|---|---|---|---|---|
| Anti-Magic Shell | 48707 | DeathKnight | — | 60s | 5s | `spell_shadow_antimagicshell` |
| Consumption | 274156 | DeathKnight | — | — | — | `inv_axe_2h_artifactmaw_d_01` |
| Death Pact | 48743 | DeathKnight | — | — | — | `spell_shadow_deathpact` |
| Icebound Fortitude | 48792 | DeathKnight | — | 180s | 8s | `spell_deathknight_iceboundfortitude` |
| Lichborne | 49039 | DeathKnight | — | — | — | `spell_shadow_raisedead` |
| Rune Tap | 194679 | DeathKnight | — | — | — | `spell_deathknight_runetap` |
| Vampiric Blood | 55233 | DeathKnight | — | 90s | 10s | `spell_deathknight_vampiricblood` |
| Blur | 198589 | DemonHunter | — | 60s | 10s | `ability_demonhunter_blur` |
| Fiery Brand | 204021 | DemonHunter | — | — | — | `ability_demonhunter_fierybrand` |
| Metamorphosis | 187827 | DemonHunter | — | — | — | `ability_demonhunter_metamorphasistank` |
| Barkskin | 22812 | Druid | — | 60s | 8s | `spell_nature_stoneclawtotem` |
| Frenzied Regeneration | 22842 | Druid | — | — | — | `ability_bullrush` |
| Lunar Beam | 204066 | Druid | — | — | — | `spell_nature_moonglow` |
| Survival Instincts | 61336 | Druid | — | 180s | 6s | `ability_druid_tigersroar` |
| Obsidian Scales | 363916 | Evoker | — | 90s | 12s | `ability_evoker_obsidianscales` |
| Exhilaration | 109304 | Hunter | — | 120s | — | `ability_hunter_onewithnature` |
| Survival of the Fittest | 264735 | Hunter | — | — | — | `spell_nature_spiritarmor` |
| Blazing Barrier | 235313 | Mage | Fire | — | — | `ability_mage_moltenarmor` |
| Ice Barrier | 11426 | Mage | — | 25s | 60s | `spell_ice_lament` |
| Ice Cold | 414658 | Mage | — | 240s | 6s | `spell_fire_bluefire` |
| Mirror Image | 55342 | Mage | — | — | — | `spell_magic_lesserinvisibilty` |
| Prismatic Barrier | 235450 | Mage | Arcane | — | — | `spell_magearmor` |
| Celestial Brew | 322507 | Monk | Brewmaster | — | — | `ability_monk_ironskinbrew` |
| Fortifying Brew | 115203 | Monk | — | 360s | 15s | `ability_monk_fortifyingale_new` |
| Touch of Karma | 122470 | Monk | — | — | — | `ability_monk_touchofkarma` |
| Ardent Defender | 31850 | Paladin | — | — | — | `spell_holy_ardentdefender` |
| Divine Protection [folds 403876/184662] | 498 | Paladin | — | 60s | 8s | `spell_holy_divineprotection` |
| Guardian of Ancient Kings | 86659 | Paladin | — | — | — | `spell_holy_heroism` |
| Sentinel | 389539 | Paladin | Protection | — | — | `spell_holy_holynova` |
| Desperate Prayer (Holy→healer_cd, Discipline→healer_cd) | 19236 | Priest | — | 90s | 10s | `spell_holy_testoffaith` |
| Dispersion | 47585 | Priest | Shadow | 120s | 6s | `spell_shadow_dispersion` |
| Fade | 586 | Priest | — | — | — | `spell_magic_lesserinvisibilty` |
| Crimson Vial | 185311 | Rogue | — | — | — | `ability_rogue_crimsonvial` |
| Evasion | 5277 | Rogue | — | 120s | 10s | `spell_shadow_shadowward` |
| Feint | 1966 | Rogue | — | 15s | 6s | `ability_rogue_feint` |
| Astral Shift | 108271 | Shaman | — | 90s | 8s | `ability_shaman_astralshift` |
| Earth Elemental | 198103 | Shaman | — | 300s | — | `spell_nature_earthelemental_totem` |
| Dark Pact | 108416 | Warlock | — | 60s | 20s | `spell_shadow_deathpact` |
| Demonic Healthstone | 452930 | Warlock | — | 60s | — | `warlock_-bloodstone` |
| Unending Resolve | 104773 | Warlock | — | 180s | 8s | `spell_shadow_demonictactics` |
| Demoralizing Shout | 1160 | Warrior | — | — | — | `ability_warrior_warcry` |
| Die by the Sword [folds 118038] | 236385 | Warrior | — | — | — | `ability_warrior_challange` |
| Enraged Regeneration | 184364 | Warrior | — | — | — | `ability_warrior_focusedrage` |
| Last Stand | 12975 | Warrior | — | 180s | 15s | `spell_holy_ashestoashes` |
| Shield Wall | 871 | Warrior | — | 240s | 8s | `ability_warrior_shieldwall` |
| Spell Reflection | 23920 | Warrior | — | — | — | `ability_warrior_shieldreflection` |

## External `defensive_external` · Externals lane

> Cast on an ally (Pain Suppression, Blessing of Protection, Ironbark, Life Cocoon, Time Dilation).

_11 spells._

| Spell | ID | Class | Spec | Cooldown | Duration | Icon |
|---|---|---|---|---|---|---|
| Ironbark | 102342 | Druid | Restoration | 90s | 12s | `spell_druid_ironbark` |
| Time Dilation | 357170 | Evoker | Preservation | 60s | — | `ability_evoker_timedilation` |
| Roar of Sacrifice | 53480 | Hunter | — | — | — | `ability_hunter_fervor` |
| Life Cocoon | 116849 | Monk | Mistweaver | 120s | 12s | `ability_monk_chicocoon` |
| Blessing of Protection | 1022 | Paladin | — | 300s | 10s | `spell_holy_sealofprotection` |
| Blessing of Sacrifice | 6940 | Paladin | — | 120s | 12s | `spell_holy_sealofsacrifice` |
| Blessing of Spellwarding | 204018 | Paladin | — | — | — | `spell_holy_blessingofprotection` |
| Lay on Hands | 633 | Paladin | — | — | — | `spell_holy_layonhands` |
| Guardian Spirit | 47788 | Priest | Holy | 180s | 10s | `spell_holy_guardianspirit` |
| Pain Suppression | 33206 | Priest | Discipline | 180s | 8s | `spell_holy_painsupression` |
| Intervene | 3411 | Warrior | — | — | — | `ability_warrior_victoryrush` |

## Raid DR `raid_dr` · Raid DR lane

> Group damage-reduction cooldown (Rallying Cry, Anti-Magic Zone, Darkness, Zephyr, Aura Mastery, Power Word: Barrier).

_6 spells._

| Spell | ID | Class | Spec | Cooldown | Duration | Icon |
|---|---|---|---|---|---|---|
| Anti-Magic Zone | 51052 | DeathKnight | — | 120s | 8s | `spell_deathknight_antimagiczone` |
| Darkness | 196718 | DemonHunter | — | 300s | 8s | `ability_demonhunter_darkness` |
| Zephyr | 374227 | Evoker | — | — | — | `ability_evoker_hoverblack` |
| Aura Mastery | 31821 | Paladin | all but Retribution | 180s | 8s | `spell_holy_auramastery` |
| Power Word: Barrier | 62618 | Priest | Discipline | 180s | 10s | `spell_holy_powerwordbarrier` |
| Rallying Cry | 97462 | Warrior | — | 180s | 10s | `ability_toughness` |

## Healer cooldown `healer_cd` · Healer CDs lane

> Raid-heal / healer throughput cooldown (Tranquility, Divine Hymn, Revival, Rewind, Spirit Link Totem).

_18 spells._

| Spell | ID | Class | Spec | Cooldown | Duration | Icon |
|---|---|---|---|---|---|---|
| Incarnation: Tree of Life | 33891 | Druid | Restoration | — | — | `ability_druid_improvedtreeform` |
| Tranquility | 740 | Druid | Restoration | 180s | 8s | `spell_nature_tranquility` |
| Dream Flight | 359816 | Evoker | Preservation | — | — | `ability_evoker_dreamflight` |
| Rewind | 363534 | Evoker | Preservation | — | — | `ability_evoker_rewind` |
| Stasis [folds 370564] | 370537 | Evoker | Preservation | — | — | `ability_evoker_stasis` |
| Invoke Chi-Ji, the Red Crane | 325197 | Monk | Mistweaver | — | — | `inv_pet_cranegod` |
| Invoke Yu'lon, the Jade Serpent | 322118 | Monk | Mistweaver | — | — | `ability_monk_dragonkick` |
| Restoral | 388615 | Monk | Mistweaver | — | — | `ability_monk_tigerstyle` |
| Revival | 115310 | Monk | Mistweaver | 180s | — | `spell_monk_revival` |
| Tyr's Deliverance | 200652 | Paladin | Holy | — | — | `inv_mace_2h_artifactsilverhand_d_01` |
| Apotheosis | 200183 | Priest | Holy | — | — | `ability_priest_ascension` |
| Divine Hymn | 64843 | Priest | Holy | 180s | 8s | `spell_holy_divinehymn` |
| Evangelism | 472433 | Priest | Discipline | — | — | `spell_holy_divineillumination` |
| Ultimate Penitence | 421453 | Priest | Discipline | — | — | `ability_priest_ascendance` |
| Ancestral Protection Totem | 207399 | Shaman | Restoration | — | — | `spell_nature_reincarnation` |
| Ascendance | 114052 | Shaman | Restoration | 180s | — | `spell_fire_elementaldevastation` |
| Healing Tide Totem | 108280 | Shaman | Restoration | — | — | `ability_shaman_healingtide` |
| Spirit Link Totem | 98008 | Shaman | Restoration | 180s | 6s | `spell_shaman_spiritlink` |

## DPS cooldown `major_dps` · DPS CDs lane

> Major offensive throughput cooldown (Combustion, Avatar, Metamorphosis, Ray of Frost).

_64 spells._

| Spell | ID | Class | Spec | Cooldown | Duration | Icon |
|---|---|---|---|---|---|---|
| Army of the Dead | 42650 | DeathKnight | Unholy | — | — | `spell_deathknight_armyofthedead` |
| Breath of Sindragosa [folds 1249658] | 152279 | DeathKnight | Frost | — | — | `spell_deathknight_breathofsindragosa` |
| Dancing Rune Weapon | 49028 | DeathKnight | — | — | — | `inv_sword_07` |
| Dark Transformation [folds 1233448] | 63560 | DeathKnight | Unholy | — | — | `achievement_boss_festergutrotface` |
| Frostwyrm's Fury [folds 1265384] | 279302 | DeathKnight | Frost | — | — | `achievement_boss_sindragosa` |
| Pillar of Frost | 51271 | DeathKnight | Frost | — | — | `ability_deathknight_pillaroffrost` |
| Fel Devastation | 212084 | DemonHunter | Vengeance | — | — | `ability_demonhunter_feldevastation` |
| Metamorphosis [folds 200166] | 191427 | DemonHunter | — | 240s | 20s | `ability_demonhunter_metamorphasisdps` |
| The Hunt | 370965 | DemonHunter | all but Vengeance | — | — | `inv_ability_demonhunter_thehunt` |
| Berserk | 106951 | Druid | Feral | — | — | `ability_druid_berserk` |
| Berserk | 50334 | Druid | Guardian | — | — | `ability_druid_berserk` |
| Celestial Alignment | 194223 | Druid | Balance | — | — | `spell_nature_natureguardian` |
| Convoke the Spirits | 391528 | Druid | — | — | — | `inv_ability_druid_convokethespirits` |
| Incarnation: Avatar of Ashamane | 102543 | Druid | Feral | — | — | `spell_druid_incarnation` |
| Incarnation: Chosen of Elune | 102560 | Druid | Balance | — | — | `spell_druid_incarnation` |
| Incarnation: Guardian of Ursoc | 102558 | Druid | Guardian | — | — | `spell_druid_incarnation` |
| Breath of Eons [folds 442204] | 403631 | Evoker | Augmentation | — | — | `ability_evoker_breathofeons` |
| Deep Breath | 357210 | Evoker | — | — | — | `ability_evoker_deepbreath` |
| Dragonrage | 375087 | Evoker | Devastation | 120s | 18s | `ability_evoker_dragonrage` |
| Time Skip | 404977 | Evoker | Augmentation | 180s | 2s | `ability_evoker_timeskip` |
| Aspect of the Wild | 193530 | Hunter | BeastMastery | — | — | `spell_nature_protectionformnature` |
| Bloodshed | 321530 | Hunter | BeastMastery | — | — | `ability_druid_primaltenacity` |
| Call of the Wild | 359844 | Hunter | BeastMastery | — | — | `ability_hunter_callofthewild` |
| Coordinated Assault | 266779 | Hunter | Survival | — | — | `inv_coordinatedassault` |
| Spearhead | 360966 | Hunter | Survival | — | — | `ability_hunter_spearhead` |
| Takedown | 1250646 | Hunter | — | — | — | `inv12_ability_hunter_takedown` |
| Trueshot | 288613 | Hunter | Marksmanship | — | — | `ability_trueshot` |
| Arcane Surge | 365350 | Mage | Arcane | — | — | `ability_mage_arcanesurge` |
| Combustion | 190319 | Mage | Fire | 120s | 10s | `spell_fire_sealoffire` |
| Frozen Orb | 84714 | Mage | Frost | 60s | — | `spell_frost_frozenorb` |
| Ray of Frost | 205021 | Mage | Frost | 60s | 4s | `ability_mage_rayoffrost` |
| Celestial Conduit (Mistweaver→healer_cd) | 443028 | Monk | all but Brewmaster · hero:ConduitOfTheCelestials | — | — | `inv_ability_conduitofthecelestialsmonk_celestialconduit` |
| Invoke Niuzao, the Black Ox | 132578 | Monk | Brewmaster | — | — | `spell_monk_brewmaster_spec` |
| Invoke Xuen, the White Tiger | 123904 | Monk | Windwalker | — | — | `ability_monk_summontigerstatue` |
| Touch of Death | 322109 | Monk | — | — | — | `ability_monk_touchofdeath` |
| Zenith | 1249625 | Monk | Windwalker | — | — | `inv_ability_monk_weaponsoforder` |
| Avenging Wrath | 31884 | Paladin | — | 120s | 20s | `spell_holy_avenginewrath` |
| Divine Toll (Holy→healer_cd) | 375576 | Paladin | — | — | — | `inv_ability_paladin_divinetoll` |
| Execution Sentence | 343527 | Paladin | — | — | — | `spell_paladin_executionsentence` |
| Dark Ascension | 391109 | Priest | Shadow | — | — | `ability_priest_darkarchangel` |
| Halo [folds 120644] | 120517 | Priest | — | — | — | `ability_priest_halo` |
| Void Torrent | 263165 | Priest | Shadow | — | — | `spell_priest_voidsear` |
| Voidform | 228260 | Priest | Shadow | — | — | `spell_priest_void-blast` |
| Adrenaline Rush | 13750 | Rogue | — | 180s | 20s | `spell_shadow_shadowworddominate` |
| Deathmark | 360194 | Rogue | — | — | — | `ability_rogue_deathmark` |
| Killing Spree | 51690 | Rogue | — | — | — | `inv_112_rogue_betweentheeyes` |
| Kingsbane | 385627 | Rogue | — | — | — | `inv_knife_1h_artifactgarona_d_01` |
| Shadow Blades | 121471 | Rogue | — | — | — | `inv_knife_1h_grimbatolraid_d_03` |
| Ascendance | 114050 | Shaman | Elemental | — | — | `spell_fire_elementaldevastation` |
| Ascendance | 114051 | Shaman | Enhancement | — | — | `spell_fire_elementaldevastation` |
| Doom Winds | 384352 | Shaman | — | — | — | `ability_ironmaidens_swirlingvortex` |
| Stormkeeper | 191634 | Shaman | — | — | — | `ability_thunderking_lightningwhip` |
| Dark Harvest | 1257052 | Warlock | Affliction | 60s | — | `inv_ability_warlock_soulrot` |
| Demonic Strength | 267171 | Warlock | — | — | — | `ability_warlock_demonicempowerment` |
| Grimoire: Imp Lord | 1276452 | Warlock | Demonology | 120s | — | `inv_imp3_purple` |
| Havoc | 80240 | Warlock | Destruction | — | — | `ability_warlock_baneofhavoc` |
| Summon Darkglare | 205180 | Warlock | — | — | — | `inv_beholderwarlock` |
| Summon Demonic Tyrant | 265187 | Warlock | — | — | — | `inv_summondemonictyrant` |
| Summon Infernal | 1122 | Warlock | — | — | — | `spell_shadow_summoninfernal` |
| Avatar | 107574 | Warrior | — | 90s | 20s | `warrior_talent_icon_avatar` |
| Bladestorm | 227847 | Warrior | — | — | — | `ability_warrior_bladestorm` |
| Colossus Smash | 208086 | Warrior | — | — | — | `ability_warrior_colossussmash` |
| Odyn's Fury | 385059 | Warrior | — | — | — | `inv_sword_1h_artifactvigfus_d_01` |
| Recklessness | 1719 | Warrior | — | 90s | 12s | `warrior_talent_icon_innerrage` |

## Consumable `consumable` · Consumables lane

> Pots & healthstones (health pot, power pot, Healthstone). Class-less so they overlay onto every player; Healthstone is a Warlock defensive via classCategory. Shown by default for all roles.

_4 spells._

| Spell | ID | Class | Spec | Cooldown | Duration | Icon |
|---|---|---|---|---|---|---|
| Health Potion [folds 1230866/1262857/1236590/1295247] | 1234768 | — | — | 300s | — | `inv_potion_49` |
| Healthstone (Warlock→defensive_personal) | 6262 | — | — | 60s | — | `warlock_-healthstone` |
| Mana Potion | 1236648 | — | — | 300s | — | `inv_12_profession_alchemy_lightpotion_blue` |
| Power Potion [folds 1236616] | 1236994 | — | — | 300s | — | `inv_12_profession_alchemy_lightpotion_yellow` |

## Trinket `trinket` · Trinkets lane

> On-use trinket presses, curated per tier in trinkets.ts (docs/SPEC-TRINKETS.md). Class-less, never overlaid onto a player uncast (owning an item is not derivable from class/spec); only presses render. Shown inside the Cooldowns tab.

_5 spells._

| Spell | ID | Class | Spec | Cooldown | Duration | Icon |
|---|---|---|---|---|---|---|
| Empowering Venom | 1293316 | — | — | 120s | 15s | `inv_121_trinket_dungeon_ulatek_vile` |
| Font of Venomous Rage | 1297908 | — | — | 240s | 2s | `inv_10_dungeonjewelry_dragon_trinket_3djardintrophy_green` |
| Hex Lord's Doom | 1295885 | — | — | 30s | 30s | `inv_archaeology_orcclans_crackedidol` |
| Soulcoiler Ritual Vessel | 1291894 | — | — | 120s | 20s | `inv_121_trinket_raid_ulatek_ritualvessel` |
| Voracious Heart of Ula'tek | 1297761 | — | — | 90s | 20s | `inv_121_trinket_raid_ulatek_heart` |

## Kicks `interrupt` · Kicks lane

> Kick / counterspell / interrupt. Hidden from each class’s healer spec via excludeSpecs (only Resto Shaman keeps one).

_17 spells._

| Spell | ID | Class | Spec | Cooldown | Duration | Icon |
|---|---|---|---|---|---|---|
| Mind Freeze | 47528 | DeathKnight | — | 15s | — | `spell_deathknight_mindfreeze` |
| Disrupt | 183752 | DemonHunter | — | 15s | — | `ability_demonhunter_consumemagic` |
| Sigil of Silence | 202137 | DemonHunter | — | — | — | `ability_demonhunter_sigilofsilence` |
| Skull Bash | 106839 | Druid | all but Restoration | 15s | — | `ability_druid_skullbash` |
| Solar Beam | 78675 | Druid | Balance | — | — | `ability_vehicle_sonicshockwave` |
| Quell | 351338 | Evoker | all but Preservation | 20s | — | `ability_evoker_quell` |
| Counter Shot | 147362 | Hunter | — | — | — | `inv_ammo_arrow_03` |
| Muzzle | 187707 | Hunter | — | 15s | — | `ability_hunter_negate` |
| Counterspell | 2139 | Mage | — | 24s | — | `spell_frost_iceshock` |
| Spear Hand Strike | 116705 | Monk | all but Mistweaver | 15s | — | `ability_monk_spearhand` |
| Rebuke | 96231 | Paladin | all but Holy | 15s | — | `spell_holy_rebuke` |
| Silence | 15487 | Priest | Shadow | 45s | — | `ability_priest_silence` |
| Kick | 1766 | Rogue | — | 15s | — | `ability_kick` |
| Wind Shear | 57994 | Shaman | — | 12s | — | `spell_nature_cyclone` |
| Axe Toss | 89766 | Warlock | — | — | — | `ability_warrior_titansgrip` |
| Spell Lock | 19647 | Warlock | — | — | — | `spell_shadow_mindrot` |
| Pummel | 6552 | Warrior | — | 15s | — | `inv_gauntlets_04` |

## Crowd Control `crowd_control` · Utility lane

> CC on enemies — stuns, fears, roots, knockbacks (Leg Sweep, Psychic Scream, Shockwave). A Utility sub-group (#32).

_24 spells._

| Spell | ID | Class | Spec | Cooldown | Duration | Icon |
|---|---|---|---|---|---|---|
| Gorefiend's Grasp | 108199 | DeathKnight | — | — | — | `ability_deathknight_aoedeathgrip` |
| Chaos Nova | 179057 | DemonHunter | — | — | — | `spell_fire_felfirenova` |
| Imprison | 217832 | DemonHunter | — | — | — | `ability_demonhunter_imprison` |
| Sigil of Chains | 202138 | DemonHunter | — | — | — | `ability_demonhunter_sigilofchains` |
| Sigil of Misery | 207684 | DemonHunter | — | — | — | `ability_demonhunter_sigilofmisery` |
| Incapacitating Roar | 99 | Druid | — | — | — | `ability_druid_demoralizingroar` |
| Typhoon | 61391 | Druid | — | — | — | `ability_druid_typhoon` |
| Ursol's Vortex | 102793 | Druid | — | — | — | `spell_druid_ursolsvortex` |
| Landslide | 358385 | Evoker | — | 90s | — | `ability_earthen_pillar` |
| Oppressing Roar | 372048 | Evoker | — | — | — | `ability_evoker_oppressingroar` |
| Binding Shot | 109248 | Hunter | — | — | — | `spell_shaman_bindelemental` |
| Intimidation | 19577 | Hunter | — | — | — | `ability_devour` |
| Leg Sweep | 119381 | Monk | — | — | — | `ability_monk_legsweep` |
| Paralysis | 115078 | Monk | — | — | — | `ability_monk_paralysis` |
| Ring of Peace | 116844 | Monk | — | — | — | `spell_monk_ringofpeace` |
| Blinding Light | 115750 | Paladin | — | — | — | `ability_paladin_blindinglight` |
| Hammer of Justice | 853 | Paladin | — | — | — | `spell_holy_sealofmight` |
| Psychic Scream | 8122 | Priest | — | — | — | `spell_shadow_psychicscream` |
| Blind | 2094 | Rogue | — | — | — | `spell_shadow_mindsteal` |
| Capacitor Totem | 192058 | Shaman | — | — | — | `spell_nature_brilliance` |
| Mortal Coil | 6789 | Warlock | — | — | — | `ability_warlock_mortalcoil` |
| Shadowfury | 30283 | Warlock | — | — | — | `ability_warlock_shadowfurytga` |
| Shockwave | 46968 | Warrior | — | — | — | `ability_warrior_shockwave` |
| Storm Bolt | 107570 | Warrior | — | — | — | `warrior_talent_icon_stormbolt` |

## Movement `movement` · Utility lane

> Personal mobility (Blink, Heroic Leap, Roll). A Utility sub-group (#32).

_26 spells._

| Spell | ID | Class | Spec | Cooldown | Duration | Icon |
|---|---|---|---|---|---|---|
| Death's Advance | 48265 | DeathKnight | — | — | — | `spell_shadow_demonicempathy` |
| Wraith Walk | 212552 | DeathKnight | — | — | — | `inv_helm_plate_raiddeathknight_p_01` |
| Fel Rush [folds 195072] | 344865 | DemonHunter | — | — | — | `ability_demonhunter_felrush` |
| Infernal Strike | 189110 | DemonHunter | — | — | — | `ability_demonhunter_infernalstrike1` |
| Vengeful Retreat | 198793 | DemonHunter | — | — | — | `ability_demonhunter_vengefulretreat2` |
| Wild Charge [folds 16979/49376/102417] | 102383 | Druid | — | — | — | `ability_druid_owlkinfrenzy` |
| Hover | 358267 | Evoker | — | — | — | `ability_evoker_hover` |
| Aspect of the Cheetah | 186257 | Hunter | — | — | — | `ability_mount_jungletiger` |
| Disengage | 781 | Hunter | — | — | — | `ability_rogue_feint` |
| Harpoon | 190925 | Hunter | — | — | — | `ability_hunter_harpoon` |
| Blink | 1953 | Mage | — | 15s | — | `spell_arcane_blink` |
| Shimmer | 212653 | Mage | — | — | — | `spell_arcane_massdispel` |
| Roll | 109132 | Monk | — | 20s | — | `ability_monk_roll` |
| Transcendence | 101643 | Monk | — | — | — | `monk_ability_transcendence` |
| Transcendence: Transfer | 119996 | Monk | — | — | — | `spell_shaman_spectraltransformation` |
| Divine Steed | 190784 | Paladin | — | — | — | `ability_paladin_divinesteed` |
| Grappling Hook | 195457 | Rogue | — | — | — | `ability_rogue_grapplinghook` |
| Shadowstep | 36554 | Rogue | — | — | — | `ability_rogue_shadowstep` |
| Sprint | 2983 | Rogue | — | — | — | `ability_rogue_sprint` |
| Gust of Wind | 192063 | Shaman | — | — | — | `inv_misc_volatileair` |
| Spirit Walk | 58875 | Shaman | Enhancement | — | — | `ability_tracking` |
| Burning Rush | 111400 | Warlock | — | — | — | `ability_deathwing_sealarmorbreachtga` |
| Demonic Circle | 48018 | Warlock | — | — | — | `spell_shadow_demoniccirclesummon` |
| Demonic Gateway | 111771 | Warlock | — | — | — | `spell_warlock_demonicportal_green` |
| Charge | 100 | Warrior | — | — | — | `ability_warrior_charge` |
| Heroic Leap [folds 52174] | 6544 | Warrior | — | 45s | — | `ability_heroicleap` |

## Raid Movement `raid_movement` · Utility lane

> Group mobility granted to allies (Stampeding Roar, Wind Rush Totem, Time Spiral). A Utility sub-group, sitting next to Movement.

_5 spells._

| Spell | ID | Class | Spec | Cooldown | Duration | Icon |
|---|---|---|---|---|---|---|
| Stampeding Roar [folds 77761/77764] | 106898 | Druid | — | — | — | `spell_druid_stampedingroar_cat` |
| Time Spiral | 374968 | Evoker | — | 120s | 10s | `ability_evoker_timespiral` |
| Tiger's Lust | 116841 | Monk | — | — | — | `ability_monk_tigerslust` |
| Angelic Feather | 121536 | Priest | — | — | — | `ability_priest_angelicfeather` |
| Wind Rush Totem | 192077 | Shaman | — | — | — | `ability_shaman_windwalktotem` |

## Dispel `dispel` · Utility lane

> Offensive or defensive dispel. A Utility sub-group (#32).

_17 spells._

| Spell | ID | Class | Spec | Cooldown | Duration | Icon |
|---|---|---|---|---|---|---|
| Consume Magic | 278326 | DemonHunter | — | — | — | `spell_misc_zandalari_council_soulswap` |
| Nature's Cure | 88423 | Druid | Restoration | — | — | `ability_shaman_cleansespirit` |
| Remove Corruption | 2782 | Druid | — | — | — | `spell_holy_removecurse` |
| Cauterizing Flame | 374251 | Evoker | — | — | — | `ability_evoker_fontofmagic_red` |
| Expunge | 365585 | Evoker | — | — | — | `ability_evoker_fontofmagic_green` |
| Naturalize | 360823 | Evoker | — | — | — | `ability_evoker_fontofmagic_green` |
| Tranquilizing Shot | 19801 | Hunter | — | — | — | `spell_nature_drowsy` |
| Remove Curse | 475 | Mage | — | — | — | `spell_nature_removecurse` |
| Detox [folds 115450] | 218164 | Monk | — | — | — | `ability_rogue_imrovedrecuperate` |
| Cleanse | 4987 | Paladin | — | — | — | `spell_holy_purify` |
| Cleanse Toxins | 213644 | Paladin | all but Holy | — | — | `spell_holy_renew` |
| Mass Dispel | 32375 | Priest | — | — | — | `spell_arcane_massdispel` |
| Purify | 527 | Priest | all but Shadow | — | — | `spell_holy_dispelmagic` |
| Cleanse Spirit | 51886 | Shaman | — | — | — | `ability_shaman_cleansespirit` |
| Poison Cleansing Totem | 383013 | Shaman | — | — | — | `spell_nature_poisoncleansingtotem` |
| Purge | 370 | Shaman | — | — | — | `spell_nature_purge` |
| Purify Spirit | 77130 | Shaman | — | — | — | `ability_shaman_cleansespirit` |

## Taunt `taunt` · Utility lane

> Taunts / threat grips (Taunt, Hand of Reckoning, Provoke, Death Grip). A Utility sub-group (#32).

_5 spells._

| Spell | ID | Class | Spec | Cooldown | Duration | Icon |
|---|---|---|---|---|---|---|
| Death Grip | 49576 | DeathKnight | — | — | — | `spell_deathknight_strangulate` |
| Provoke | 115546 | Monk | — | — | — | `ability_monk_provoke` |
| Hand of Reckoning | 62124 | Paladin | — | — | — | `spell_holy_unyieldingfaith` |
| Challenging Shout | 1161 | Warrior | — | — | — | `ability_bullrush` |
| Taunt | 355 | Warrior | — | — | — | `spell_nature_reincarnation` |

## Battle Rez `battle_rez` · Utility lane

> Combat resurrection (Rebirth, Raise Ally, Soulstone). They share one raid-wide charge pool, so they read as one thing whoever presses them. A Utility sub-group.

_3 spells._

| Spell | ID | Class | Spec | Cooldown | Duration | Icon |
|---|---|---|---|---|---|---|
| Raise Ally | 61999 | DeathKnight | — | 600s | — | `spell_shadow_deadofnight` |
| Rebirth | 20484 | Druid | — | 600s | — | `spell_nature_reincarnation` |
| Soulstone | 20707 | Warlock | — | 600s | — | `spell_shadow_soulgem` |

## Lust `lust` · Utility lane

> Every source of the 30% haste raid buff (Bloodlust, Heroism, Time Warp, Primal Rage, Fury of the Aspects), which shares one raid-wide exhaustion debuff. A Utility sub-group.

_5 spells._

| Spell | ID | Class | Spec | Cooldown | Duration | Icon |
|---|---|---|---|---|---|---|
| Fury of the Aspects | 390386 | Evoker | — | — | — | `ability_evoker_furyoftheaspects` |
| Primal Rage | 272678 | Hunter | — | — | — | `spell_shadow_unholyfrenzy` |
| Time Warp | 80353 | Mage | — | 300s | 40s | `ability_mage_timewarp` |
| Bloodlust | 2825 | Shaman | — | 300s | 40s | `spell_nature_bloodlust` |
| Heroism | 32182 | Shaman | — | 300s | 40s | `ability_shaman_heroism` |

## Rotational `rotational` · Utility lane

> Fires on cooldown as part of a rotation rather than as a decision (Fire Breath, Dream Breath, Thunder Focus Tea). The one category that starts HIDDEN (`DEFAULT_HIDDEN_CATEGORIES`): still listed dimmed in its group, one click from visible. A Utility sub-group.

_13 spells._

| Spell | ID | Class | Spec | Cooldown | Duration | Icon |
|---|---|---|---|---|---|---|
| Empower Rune Weapon | 47568 | DeathKnight | Frost | — | — | `inv_sword_62` |
| Collapsing Star | 1221150 | DemonHunter | Devourer | — | — | `inv_12_dh_void_ability_collapsingstar` |
| Demon Spikes | 203720 | DemonHunter | — | — | — | `ability_demonhunter_demonspikes` |
| Essence Break | 258860 | DemonHunter | Havoc | 40s | — | `spell_shadow_ritualofsacrifice` |
| Eye Beam | 198013 | DemonHunter | — | — | — | `ability_demonhunter_eyebeam` |
| Dream Breath | 355936 | Evoker | Preservation | 30s | — | `ability_evoker_dreambreath` |
| Fire Breath | 357208 | Evoker | — | — | — | `ability_evoker_firebreath` |
| Verdant Embrace | 360995 | Evoker | Preservation | 24s | — | `ability_evoker_rescue` |
| Bestial Wrath | 19574 | Hunter | BeastMastery | — | — | `ability_druid_ferociousbite` |
| Thunder Focus Tea | 116680 | Monk | — | — | — | `ability_monk_thunderfocustea` |
| Wake of Ashes | 255937 | Paladin | Retribution | — | — | `inv_sword_2h_artifactashbringerfire_d_03` |
| Shadow Dance | 185313 | Rogue | — | — | — | `ability_rogue_shadowdance` |
| Surging Totem | 444995 | Shaman | — | — | — | `inv_ability_totemicshaman_surgingtotem` |

## Utility (Misc) `utility` · Utility lane

> Everything else worth tracking (Innervate, Power Infusion, Tricks of the Trade). The Utility "Misc" sub-group.

_22 spells._

| Spell | ID | Class | Spec | Cooldown | Duration | Icon |
|---|---|---|---|---|---|---|
| Innervate | 29166 | Druid | — | — | — | `spell_nature_lightning` |
| Nature's Swiftness | 132158 | Druid | — | — | — | `spell_nature_ravenform` |
| Rescue | 370665 | Evoker | — | — | — | `ability_evoker_flywithme` |
| Return | 361227 | Evoker | — | 600s | — | `ability_evoker_timedilation` |
| Source of Magic | 369459 | Evoker | — | — | — | `ability_evoker_blue_01` |
| Spatial Paradox | 406732 | Evoker | — | — | — | `ability_evoker_stretchtime` |
| Tip the Scales | 370553 | Evoker | — | — | — | `ability_evoker_tipthescales` |
| Master's Call | 53271 | Hunter | — | — | — | `ability_hunter_masterscall` |
| Misdirection | 34477 | Hunter | — | — | — | `ability_hunter_misdirection` |
| Alter Time | 342245 | Mage | — | — | — | `spell_mage_altertime` |
| Greater Invisibility | 110959 | Mage | — | — | — | `ability_mage_greaterinvisibility` |
| Blessing of Freedom | 1044 | Paladin | — | — | — | `spell_holy_sealofvalor` |
| Leap of Faith | 73325 | Priest | — | — | — | `priest_spell_leapoffaith_a` |
| Power Infusion | 10060 | Priest | — | — | — | `spell_holy_powerinfusion` |
| Vampiric Embrace | 15286 | Priest | Shadow | — | — | `spell_shadow_unsummonbuilding` |
| Shroud of Concealment | 114018 | Rogue | — | — | — | `ability_rogue_shroudofconcealment` |
| Tricks of the Trade | 57934 | Rogue | — | — | — | `ability_rogue_tricksofthetrade` |
| Vanish | 1856 | Rogue | — | 120s | — | `ability_vanish` |
| Mana Tide Totem | 16191 | Shaman | — | — | — | `ability_shaman_manatidetotem` |
| Spiritwalker's Grace | 79206 | Shaman | — | — | — | `spell_shaman_spiritwalkersgrace` |
| Tremor Totem | 8143 | Shaman | — | — | — | `spell_nature_tremortotem` |
| Battle Shout | 6673 | Warrior | — | — | — | `ability_warrior_battleshout` |

## Other `other` · Utility lane

> Catch-all; folds into Misc.

_None tracked yet._

## Custom `custom` · Custom lane

> Added at runtime via spell search; deliberately uncategorized.

_None tracked yet._
