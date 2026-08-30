/**
 * The JS mirror of the design tokens that reach React as props rather than as CSS
 * (DESIGN.md §10). Everything here has a twin in `styles.css` `:root` — edit both together.
 *
 * Structural, tier-varying tokens live in `responsive.ts` instead; these do not vary by tier.
 */

/**
 * Square edge (px) of a SpellIcon / BossIcon / NpcIcon. Mirrors --ic-* in styles.css. Media
 * anchors row height (DESIGN.md §5), so picking a step is a density decision — pick the nearest
 * one rather than passing a raw number.
 */
export const ICON = {
  xs: 16, // inline identity icon in a list row
  sm: 18, // sub-row icon (killing blow, talent choice)
  md: 22, // filter / kit-bar ability icon
  lg: 28, // dropdown option row
  xl: 32, // section header boss art
  xxl: 40, // player identity portrait
  /** Timeline cast marker — sized against --tl-row-h, not the scale above. */
  cast: 24,
  /** Talent tree node edge — the tree's layout math derives from it (TalentTrees.tsx). */
  node: 26,
};

/**
 * Chrome colors that a component must pass inline (a CSS class cannot reach them). These are
 * `var()` references, not hex, so `styles.css` `:root` stays the single source of truth.
 */
export const COLOR = {
  /** Fill behind a fallback badge when spell art is missing or 404s. */
  iconFallback: 'var(--icon-fallback)',
  /** Kill / phase / success (data). */
  green: 'var(--green)',
};
