/**
 * Hero-talent (hero spec) detection.
 *
 * Modern WoW hero talents are a third tree on top of class+spec. WCL exposes a player's chosen
 * talent nodes in `playerDetails[].combatantInfo.talents` (each `{ id, name, ... }`). We map a
 * small set of SIGNATURE talents — the tree's keystone, always granted when the tree is picked —
 * to a stable hero-spec token, so an ability can be scoped to its tree (AbilityDef.heroSpec) and a
 * player tagged with theirs (Actor.heroSpec).
 *
 * SOURCING (CLAUDE.md §7): the signature ids/names come from the trusted spell DB (Wowhead),
 * never model memory. `talentIds` is matched first; `talentNames` is a localization-tolerant
 * fallback (WCL talent entries carry the live name). Older logs omit combatantInfo.talents, so
 * detection returns undefined and callers fall back to class/spec scoping.
 */

export interface HeroSpecDef {
  /** Stable token used by AbilityDef.heroSpec + Actor.heroSpec. */
  id: string;
  /** Display name of the hero-talent tree. */
  name: string;
  /** Owning class token (WCL form, no spaces). */
  class: string;
  /** Signature (keystone) talent spell ids — presence of ANY marks the tree. */
  talentIds: number[];
  /** Signature talent names (case-insensitive) — fallback when ids drift across builds. */
  talentNames: string[];
}

/**
 * Curated hero trees we scope abilities to. Extend per tree as needed; the keystone is the safest
 * signature because every build of the tree has it. Verified vs Wowhead (not memory):
 *  - Conduit of the Celestials (Monk) — keystone Celestial Conduit (spell 443028).
 */
export const HERO_SPECS: HeroSpecDef[] = [
  {
    id: 'ConduitOfTheCelestials',
    name: 'Conduit of the Celestials',
    class: 'Monk',
    talentIds: [443028],
    talentNames: ['Celestial Conduit'],
  },
];

/** A WCL talent entry (loose — only the fields we read). */
export interface RawTalent {
  id?: number;
  name?: string;
}

/**
 * Detect a player's hero spec from their WCL talent loadout. Returns the matching hero-spec token,
 * or undefined when no talent data / no recognized tree. `class` (when known) narrows the match so
 * a shared talent name can't cross classes.
 */
export function detectHeroSpec(talents: RawTalent[] | undefined, cls?: string): string | undefined {
  if (!talents?.length) return undefined;
  const ids = new Set<number>();
  const names = new Set<string>();
  for (const t of talents) {
    if (t.id != null) ids.add(t.id);
    if (t.name) names.add(t.name.toLowerCase());
  }
  for (const hs of HERO_SPECS) {
    if (cls && hs.class !== cls) continue;
    if (hs.talentIds.some((id) => ids.has(id))) return hs.id;
    if (hs.talentNames.some((n) => names.has(n.toLowerCase()))) return hs.id;
  }
  return undefined;
}
