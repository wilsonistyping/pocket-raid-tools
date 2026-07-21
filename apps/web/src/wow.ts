/**
 * WoW presentation primitives: class colors, class icons, the spell-icon CDN, and the
 * boss-% progress color. Class tokens match WCL `actor.subType` exactly (no spaces, e.g.
 * "DeathKnight", "DemonHunter").
 */

/** Official class colors (spec §9). Keyed by WCL subType token. */
export const CLASS_COLORS: Record<string, string> = {
  Warrior: '#C69B6D',
  Paladin: '#F48CBA',
  Hunter: '#AAD372',
  Rogue: '#FFF468',
  Priest: '#FFFFFF',
  DeathKnight: '#C41E3A',
  Shaman: '#0070DD',
  Mage: '#3FC7EB',
  Warlock: '#8788EE',
  Monk: '#00FF98',
  Druid: '#FF7C0A',
  DemonHunter: '#A330C9',
  Evoker: '#33937F',
};

const NEUTRAL = '#9aa0aa';

export function classColor(cls?: string): string {
  return (cls && CLASS_COLORS[cls]) || NEUTRAL;
}

/**
 * Item quality index → the game's canonical rarity colors (data, like class colors: identity the
 * whole playerbase reads at a glance). Index order per the game API: poor, common, uncommon,
 * rare, epic, legendary, artifact, heirloom.
 */
const QUALITY_COLORS = [
  '#9d9d9d', '#ffffff', '#1eff00', '#0070dd', '#a335ee', '#ff8000', '#e6cc80', '#00ccff',
];

export function qualityColor(quality?: number): string | undefined {
  return quality != null ? QUALITY_COLORS[quality] : undefined;
}

/**
 * Sort key that clusters players by class (comments.md #40). WCL class tokens are space-free, so
 * an alphabetical sort on the token already matches the in-game class order (DeathKnight,
 * DemonHunter, Druid, Evoker, …). Unknown/undefined classes sort last.
 */
export function classOrder(cls?: string): string {
  return cls && CLASS_COLORS[cls] ? cls : '￿';
}

/** Wowhead/zamimg class-icon slugs, keyed by WCL subType token. */
const CLASS_ICON: Record<string, string> = {
  Warrior: 'classicon_warrior',
  Paladin: 'classicon_paladin',
  Hunter: 'classicon_hunter',
  Rogue: 'classicon_rogue',
  Priest: 'classicon_priest',
  DeathKnight: 'classicon_deathknight',
  Shaman: 'classicon_shaman',
  Mage: 'classicon_mage',
  Warlock: 'classicon_warlock',
  Monk: 'classicon_monk',
  Druid: 'classicon_druid',
  DemonHunter: 'classicon_demonhunter',
  Evoker: 'classicon_evoker',
};

export function classIconSlug(cls?: string): string | undefined {
  return cls ? CLASS_ICON[cls] : undefined;
}

/**
 * Wowhead/zamimg spec-icon slugs, keyed by `${WCL class token}-${spec}` (spaces stripped) to match
 * WCL playerDetails icon strings. Evergreen spec identity, the same kind of hardcoded UI token as
 * CLASS_ICON / CLASS_COLORS. A spec the map lacks (e.g. a brand-new patch spec) falls back to the
 * class icon via `playerIconSlug`, so coverage gaps degrade cleanly rather than breaking.
 */
const SPEC_ICON: Record<string, string> = {
  'DeathKnight-Blood': 'spell_deathknight_bloodpresence',
  'DeathKnight-Frost': 'spell_deathknight_frostpresence',
  'DeathKnight-Unholy': 'spell_deathknight_unholypresence',
  'DemonHunter-Havoc': 'ability_demonhunter_specdps',
  'DemonHunter-Vengeance': 'ability_demonhunter_spectank',
  'DemonHunter-Devourer': 'classicon_demonhunter_void', // Midnight 3rd DH spec (uses the "void" icon)
  'Druid-Balance': 'spell_nature_starfall',
  'Druid-Feral': 'ability_druid_catform',
  'Druid-Guardian': 'ability_racial_bearform',
  'Druid-Restoration': 'spell_nature_healingtouch',
  'Evoker-Devastation': 'classicon_evoker_devastation',
  'Evoker-Preservation': 'classicon_evoker_preservation',
  'Evoker-Augmentation': 'classicon_evoker_augmentation',
  'Hunter-BeastMastery': 'ability_hunter_bestialdiscipline',
  'Hunter-Marksmanship': 'ability_hunter_focusedaim',
  'Hunter-Survival': 'ability_hunter_camouflage',
  'Mage-Arcane': 'spell_holy_magicalsentry',
  'Mage-Fire': 'spell_fire_firebolt02',
  'Mage-Frost': 'spell_frost_frostbolt02',
  'Monk-Brewmaster': 'spell_monk_brewmaster_spec',
  'Monk-Mistweaver': 'spell_monk_mistweaver_spec',
  'Monk-Windwalker': 'spell_monk_windwalker_spec',
  'Paladin-Holy': 'spell_holy_holybolt',
  'Paladin-Protection': 'ability_paladin_shieldofthetemplar',
  'Paladin-Retribution': 'spell_holy_auraoflight',
  'Priest-Discipline': 'spell_holy_powerwordshield',
  'Priest-Holy': 'spell_holy_guardianspirit',
  'Priest-Shadow': 'spell_shadow_shadowwordpain',
  'Rogue-Assassination': 'ability_rogue_eviscerate',
  'Rogue-Outlaw': 'inv_sword_30',
  'Rogue-Subtlety': 'ability_stealth',
  'Shaman-Elemental': 'spell_nature_lightning',
  'Shaman-Enhancement': 'spell_shaman_improvedstormstrike',
  'Shaman-Restoration': 'spell_nature_magicimmunity',
  'Warlock-Affliction': 'spell_shadow_deathcoil',
  'Warlock-Demonology': 'spell_shadow_metamorphosis',
  'Warlock-Destruction': 'spell_shadow_rainoffire',
  'Warrior-Arms': 'ability_warrior_savageblow',
  'Warrior-Fury': 'ability_warrior_innerrage',
  'Warrior-Protection': 'ability_warrior_defensivestance',
};

export function specIconSlug(cls?: string, spec?: string): string | undefined {
  if (!cls || !spec) return undefined;
  return SPEC_ICON[`${cls}-${spec}`];
}

/**
 * Player identity icon: the spec icon when we have one, else the class icon (comments.md #21).
 * Multi-spec players arrive with `spec` undefined, so they fall back here to the class icon too.
 */
export function playerIconSlug(cls?: string, spec?: string): string | undefined {
  return specIconSlug(cls, spec) ?? classIconSlug(cls);
}

/** Display form of a stored (space-free) spec name: "BeastMastery" -> "Beast Mastery". */
export function specLabel(spec?: string): string {
  if (!spec) return '';
  return spec.replace(/([a-z])([A-Z])/g, '$1 $2');
}

/** Human label for a friendly-readable class name ("DeathKnight" -> "Death Knight"). */
export function classLabel(cls?: string): string {
  if (!cls) return '';
  return cls.replace(/([a-z])([A-Z])/g, '$1 $2');
}

/** Resolve a WoW icon slug to the Wowhead CDN. The UI falls back to a badge on 404. */
export function iconUrl(slug: string): string {
  return `https://wow.zamimg.com/images/wow/icons/large/${slug}.jpg`;
}

/**
 * Resolve a game texture-atlas name (e.g. "talents-background-druid-feral",
 * "talents-heroclass-druid-wildstalker") to the Wowhead CDN — the talent panes' splash art.
 * Callers must degrade gracefully on 404 (a brand-new tree may lack art).
 */
export function atlasUrl(name: string): string {
  return `https://wow.zamimg.com/images/wow/TextureAtlas/live/${name}.webp`;
}

/**
 * Landing-page splash: Silvermoon City under the void eclipse (WoW: Midnight), hosted on the
 * same Wowhead CDN as every other art asset. A 404 just leaves the plain --bg surface — the
 * landing must stay fully usable without it.
 */
export const LANDING_SPLASH_URL =
  'https://wow.zamimg.com/uploads/blog/images/50690-silvermoon-city-preview-in-midnight.jpg';

/**
 * Atlas name of a spec's talent-panel background art (the wide class|spec splash), from WCL
 * class/spec tokens — e.g. ("DeathKnight", "Blood") -> "talents-background-deathknight-blood".
 * Undefined when either token is missing (multi-spec players fall back to no art); an unknown
 * spec (new expansion) just 404s and callers must degrade to the plain surface.
 */
export function talentBackgroundAtlas(cls?: string, spec?: string): string | undefined {
  if (!cls || !spec) return undefined;
  const slug = (s: string) => s.toLowerCase().replace(/[^a-z]/g, '');
  return `talents-background-${slug(cls)}-${slug(spec)}`;
}

/**
 * Boss/encounter icon on RPGLogs' CDN (the same asset host WCL itself serves boss art from),
 * keyed by the report's own WCL `encounterID` — real, current art, not a guessed slug. The UI
 * falls back to a grayscale badge on 404 (e.g. trash, or a brand-new encounter without art yet).
 */
export function bossIconUrl(encounterID: number): string {
  return `https://assets.rpglogs.com/img/warcraft/bosses/${encounterID}-icon.jpg`;
}

/**
 * Dungeons WCL has no boss art for — returning dungeons get a fresh prefixed `encounterID`
 * (61209, 361753, …) that the RPGLogs CDN doesn't know, while native-season ids resolve fine.
 * Curated zamimg fallbacks (the dungeon's achievement icon), each URL verified live 2026-07-19.
 */
const DUNGEON_ART_FALLBACK: Record<number, string> = {
  61209: 'achievement_dungeon_arakkoaspires', // Skyreach
  361753: 'achievement_boss_triumvirate_darknaaru', // The Seat of the Triumvirate
  112526: 'achievement_dungeon_dragonacademy', // Algeth'ar Academy
};

/**
 * Candidate encounter-art URLs, best first: WCL's own boss art, then the curated dungeon
 * fallback when we know WCL lacks it. Callers try each in order and degrade to a badge.
 */
export function bossIconUrls(encounterID: number): string[] {
  const urls = [bossIconUrl(encounterID)];
  const slug = DUNGEON_ART_FALLBACK[encounterID];
  if (slug) urls.push(iconUrl(slug));
  return urls;
}

/**
 * Wowhead's pre-rendered creature portrait thumb, keyed by model DISPLAY id — NOT the in-game
 * creature id (verified live 2026-07-20: a creature-id lookup renders an unrelated mob whenever
 * the numbers collide). Display ids reach the client via the server's MDT join
 * (SegmentEnemy.displayId). Coverage is partial; callers degrade to a badge on 404.
 */
export function npcDisplayThumbUrl(displayId: number): string {
  return `https://wow.zamimg.com/modelviewer/live/webthumbs/npc/${displayId % 256}/${displayId}.webp`;
}

/**
 * Candidate Wowhead journal boss portrait URLs ("ui-ej-boss-*"), from the boss's name. The slugs
 * mirror Blizzard's internal atlas names, which are inconsistent — some strip spaces entirely
 * ("chiefcorewrightkasreth"), some hyphenate ("broodtwister-ovinax"); both observed live — so
 * callers try each candidate in order and degrade to a badge when all fail.
 */
export function journalBossPortraitUrls(name: string): string[] {
  const letters = name.toLowerCase().replace(/[^a-z0-9 ]/g, '');
  const candidates = [letters.replace(/ /g, ''), letters.trim().replace(/\s+/g, '-')];
  return [...new Set(candidates)].map(
    (s) => `https://wow.zamimg.com/images/wow/journal/ui-ej-boss-${s}.png`,
  );
}

/**
 * Boss-% → bucketed progress color (wipe depth, not a continuous gradient). Buckets read high→low,
 * each [high, low): 70–100 gray · 50–70 green · 10–50 blue · 5–10 purple · 2–5 amber · 0–2 pink.
 * So a threshold belongs to the lower-progress bucket (70% = green, 71% = gray). A kill (or 0%) is
 * green. Returns a token so the palette stays the single source of truth (see :root --pct-*).
 */
export function bossPctColor(pct: number | null, kill: boolean | null): string {
  if (kill || pct == null || pct <= 0) return 'var(--green)';
  if (pct > 70) return 'var(--pct-gray)';
  if (pct > 50) return 'var(--pct-green)';
  if (pct > 10) return 'var(--pct-blue)';
  if (pct > 5) return 'var(--pct-purple)';
  if (pct > 2) return 'var(--pct-amber)';
  return 'var(--pct-pink)';
}

/**
 * WoW raid-target-marker colors, keyed by marker index (1=Star … 8=Skull). Marker identity is
 * data (the raid frames a player kicks), so color is allowed here — the in-game marker hues. Only
 * 2/3/4 (Circle/Diamond/Triangle) are used today (L'ura Termination Matrix); the rest are listed
 * for completeness so the map is reusable.
 */
export const RAID_MARKER_COLOR: Record<number, string> = {
  1: '#ffd23f', // Star — yellow
  2: '#f0922f', // Circle — orange
  3: '#b06cf0', // Diamond — purple
  4: '#48d17a', // Triangle — green
  5: '#9fb4d6', // Moon — silver-blue
  6: '#4ea3f5', // Square — blue
  7: '#ff5c6c', // Cross — red
  8: '#e7eaf0', // Skull — bone
};

export function markerColor(marker?: number | null): string {
  return (marker != null && RAID_MARKER_COLOR[marker]) || NEUTRAL;
}

export const ROLE_GROUPS: Array<{ role: 'tank' | 'healer' | 'dps'; label: string }> = [
  { role: 'tank', label: 'Tanks' },
  { role: 'healer', label: 'Healers' },
  { role: 'dps', label: 'DPS' },
];

/** WCL difficulty id → label. 1/2 are LFR tiers; 3 Normal, 4 Heroic, 5 Mythic, 10 Mythic+. */
export const DIFFICULTY_LABEL: Record<number, string> = {
  1: 'LFR',
  2: 'LFR',
  3: 'Normal',
  4: 'Heroic',
  5: 'Mythic',
  10: 'Mythic+',
  24: 'Timewalking',
};

export function difficultyLabel(diff?: number | null): string {
  if (diff == null) return '';
  return DIFFICULTY_LABEL[diff] ?? `Diff ${diff}`;
}

/**
 * Keystone run result → color (the M+ analog of bossPctColor; SPEC-MPLUS §6). Timed reads as
 * a kill (green), completed-over-timer as the near-miss amber bucket, depleted as the muted
 * early-wipe gray — red stays reserved for deaths.
 */
export function keystoneResultColor(result: 'timed' | 'over' | 'depleted'): string {
  if (result === 'timed') return 'var(--green)';
  if (result === 'over') return 'var(--pct-amber)';
  return 'var(--pct-gray)';
}

/** Keystone run result → short label ("Timed +2", "Over timer", "Depleted"). */
export function keystoneResultLabel(result: 'timed' | 'over' | 'depleted', bonus?: number): string {
  if (result === 'timed') return bonus != null && bonus > 1 ? `Timed +${bonus}` : 'Timed';
  if (result === 'over') return 'Over timer';
  return 'Depleted';
}
