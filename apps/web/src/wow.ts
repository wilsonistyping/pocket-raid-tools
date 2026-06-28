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
 * Color a boss-% remaining value by progress: lower remaining (deeper into the fight) is
 * greener, a kill is brightest green, an early wipe is red. Mirrors the references' habit
 * of color-coding pull rows by how far the raid got.
 */
export function bossPctColor(pct: number | null, kill: boolean | null): string {
  if (kill || pct == null || pct <= 0) return '#48d17a';
  const remaining = Math.max(0, Math.min(100, pct));
  const hue = 120 * (1 - remaining / 100); // 0% -> green(120), 100% -> red(0)
  return `hsl(${hue}, 68%, 55%)`;
}

export const ROLE_GROUPS: Array<{ role: 'tank' | 'healer' | 'dps'; label: string }> = [
  { role: 'tank', label: 'Tanks' },
  { role: 'healer', label: 'Healers' },
  { role: 'dps', label: 'DPS' },
];
