import type { AbilityCategory, AbilityDef, LaneKind } from './types.js';
import { CATEGORY_TO_LANE } from './types.js';

/**
 * The taxonomy-eligible cooldown kit for a class/spec (docs/SPEC-MPLUS-COMPARE.md §6). Derived from
 * the TAXONOMY, not from observed casts: the compare board's filter must offer an eligible lane even
 * when nobody pressed it, so an empty row reads as "had it, didn't use it" — the non-use signal that
 * union-of-observed erases.
 *
 * Mirrors the encounter view's eligibility rules (a shared, testable version): class match with an
 * optional spec, `excludeSpecs`, classless shared defensives/immunities/consumables, and the
 * per-spec / per-class category overrides. Hero-tree abilities are included UNSCOPED when the caller
 * supplies no hero spec (as the compare board cannot: hero spec is unavailable in production, §3);
 * `heroTree` flags them so the UI can disclose it.
 */
export interface KitAbility {
  abilityId: number;
  abilityName: string;
  /** Effective category after the per-spec / per-class override. */
  category: AbilityCategory;
  lane: LaneKind;
  icon?: string;
  /** A hero-talent ability included without hero-spec scoping (§3). */
  heroTree: boolean;
}

/** Taxonomy class/spec tokens are space-less (DemonHunter, BeastMastery); the picker's spec name is
 *  the display form (Beast Mastery), so normalise before matching. */
const normSpec = (s: string): string => s.replace(/\s+/g, '');

export function eligibleKit(
  taxonomy: readonly AbilityDef[],
  sel: { className: string; specName: string; heroSpec?: string },
): KitAbility[] {
  const cls = sel.className; // already the space-less WCL token
  const spc = normSpec(sel.specName);
  const heroSpc = sel.heroSpec; // undefined on the compare board -> hero abilities included, unscoped

  const effCat = (base: AbilityCategory, def: AbilityDef): AbilityCategory =>
    def.specCategory?.[spc] ?? def.classCategory?.[cls] ?? base;
  const excludedForSpec = (def: AbilityDef): boolean => !!def.excludeSpecs?.includes(spc);
  const heroOk = (def: AbilityDef): boolean => !def.heroSpec || !heroSpc || def.heroSpec === heroSpc;

  const out: KitAbility[] = [];
  for (const a of taxonomy) {
    // Classless shared cooldowns overlay onto every spec (Healthstone, health/power potions).
    const shared = !a.class && (a.category === 'defensive_personal' || a.category === 'immunity' || a.category === 'consumable');
    const classMatch = !!cls && a.class === cls && (!a.spec || a.spec === spc) && !excludedForSpec(a);
    if (!classMatch && !shared) continue;
    if (!heroOk(a)) continue;
    const category = effCat(a.category, a);
    out.push({ abilityId: a.id, abilityName: a.name, category, lane: CATEGORY_TO_LANE[category], icon: a.icon, heroTree: !!a.heroSpec });
  }
  return out;
}

/** The lanes present in an eligible kit, in canonical LANE order (offered by the filter). */
export function kitLanes(kit: readonly KitAbility[]): LaneKind[] {
  const present = new Set<LaneKind>();
  for (const k of kit) present.add(k.lane);
  // Canonical order mirrors categories.ts LANES; kept here to avoid a web dep in core.
  const ORDER: LaneKind[] = ['defensive', 'external', 'raid_dr', 'healer', 'offensive', 'consumable', 'trinket', 'interrupt', 'utility', 'custom'];
  return ORDER.filter((l) => present.has(l));
}
