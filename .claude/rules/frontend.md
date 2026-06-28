---
paths:
  - "apps/web/**"
---

# Frontend UI rules

When building or editing web UI, follow **`DESIGN.md`** (the design system; read it first). The
non-negotiables, in short:

- **Sharp & angular — no rounding.** Use `border-radius: var(--radius)` (= 0). Square icons, square
  surfaces.
- **Grayscale chrome.** No hue accent. Express hierarchy through shade/elevation tokens
  (`--bg` → `--bg-elev` → `--bg-elev2` → `--surface-3`). Color is reserved for **data only**: class
  identity, WoW spell icons, phases (`--green`), deaths (`--danger`), boss-% progress.
- **No pills, no arbitrary/decorative color.** Prefer real WoW icons + tooltips over text+color chips.
- **Tokens are the single source of truth** — use the CSS variables in `apps/web/src/styles.css`
  `:root` and the class colors in `apps/web/src/wow.ts`; never hardcode a color or radius.
- **Match the references** (Lorrgs density + timeline, Consistency organization). Dense, deep-dark,
  restrained motion; honor the <100ms interaction budget.
