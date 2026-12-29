---
paths:
  - "apps/web/**"
---

# Frontend UI rules

When building or editing web UI, follow **`DESIGN.md`** (the design system; read it first). The
non-negotiables, in short:

- **Square corners.** Use `border-radius: var(--radius)` (= 0). Preserve the exceptions in `DESIGN.md` section 1.
- **Grayscale chrome.** No hue accent. Express hierarchy through shade/elevation tokens
  (`--bg` → `--bg-elev` → `--bg-elev2` → `--surface-3`). Color is reserved for **data only**: class
  identity, WoW spell icons, phases (`--green`), deaths (`--danger`), boss-% progress.
- **No pills, no arbitrary/decorative color.** Prefer real WoW icons + tooltips over text+color chips.
- **Tokens are the single source of truth** — use the CSS variables in `apps/web/src/styles.css`
  `:root` and the class colors in `apps/web/src/wow.ts`; never hardcode a color or radius. Reuse styles for common elements.
  This covers **type (`--fs-*`), space (`--sp-*`), icon size (`--ic-*`) and stacking (`--z-*`)** too:
  a raw px font-size, padding, gap, z-index or icon `size` prop is a bug. Values that reach React as
  props live in `apps/web/src/tokens.ts` (`ICON`, `COLOR`), which mirrors `:root` — edit both.
- **No eyebrows, no tracking.** Never write `text-transform: uppercase` or `letter-spacing` in
  `apps/web/**`; never set a small-caps label over content. Labels are sentence case, weight 600+,
  on a `--muted*` shade. `apps/web/test/typography.lint.test.ts` enforces it.
- **Match the references** (Lorrgs density + timeline, Consistency organization). Dense, deep-dark,
  restrained motion; honor the <100ms interaction budget.
- **Responsive: slots + input-awareness (`docs/RESPONSIVE.md`).** New panels declare a slot
  (nav/rail/content/filter/inspector) via `LayoutShell` / `FilterSlot` and never position against
  the viewport. Tier-varying dimensions are tokens mirrored in `src/responsive.ts` (edit both).
  Every hover / right-click affordance needs a tap / long-press equivalent gated on
  `usePointerKind()` (input class, not width). Touch targets reach `--touch-target` via invisible
  hit expansion; density degrades by stacking, never by dropping data. Overlays use the `Sheet`
  primitive on touch tiers (square, grayscale, safe-area padded).
