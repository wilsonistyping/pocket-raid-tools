# Pocket Raid Timelines (PRTL) — Design System (DESIGN.md)

The single source of design truth. **Read this before building or editing any web UI.** The
implementation of the token layer lives in `apps/web/src/styles.css` `:root` (CSS variables) and
`apps/web/src/wow.ts` (class colors/icons) — this file documents the tokens and the rules around them.
Keep the two in sync; never hardcode a color or radius that a token already covers.

## 1. Visual theme & atmosphere

A dense, calm, **near-black analyst tool** that emulates the WoW-native tools players already use
(Lorrgs for the timeline, Consistency for the organization). Information-dense and scannable; it should
read as a purpose-built instrument, not a generic web app.

Two hard stances define the look:

- **Sharp & angular.** No rounding, anywhere. Corners are square (`border-radius: var(--radius)` = 0).
  Echoes the WoW in-game UI.
- **Grayscale chrome; color is data.** All chrome (bars, tabs, buttons, cards, selection, brand) is
  grayscale — hierarchy comes from **shade/elevation**, never a hue accent. Color is *reserved for
  meaning*: class identity, WoW spell-icon art, phase transitions (green), deaths (red), boss-%
  progress. If a color isn't carrying data, it shouldn't be there.

## 2. Color palette & roles (tokens)

Defined in `apps/web/src/styles.css` `:root`. Use the variable, not the hex.

**Surfaces (darkest → lightest = deeper → raised; this is how hierarchy is expressed):**
| Token | Hex | Role |
|---|---|---|
| `--bg` | `#060709` | app background (darkest) |
| `--bg-elev` | `#0b0c0e` | panels: roster, player header, cards |
| `--bg-elev2` | `#101113` | inputs, buttons, boss-name tag |
| `--surface-3` | `#1b1e23` | **raised / selected** chrome (active tab, selected roster row) |
| `--bg-track` / `--bg-track-alt` | `#0a0b0d` / `#080809` | timeline lanes (+ zebra striping) |

**Lines & text:** `--border #1c1f24`, `--border-soft #141619`, `--border-strong #2f343c` (hover/active);
`--text #e7eaf0`, `--muted #868d99`, `--muted-dim #565c66`.

**Neutral "accent" (NOT a hue):** `--accent #c9ccd2` (active borders, focus ring, brand mark),
`--accent-dim rgba(255,255,255,.08)` (subtle active-surface tint), `--ink #0a0b0d` (text on a light fill).

**Data colors (the only chromatic colors allowed):**
- **Class identity** — `CLASS_COLORS` in `wow.ts` (player names, class icons, selected-row bar).
- **Spell icons** — real WoW art from the Wowhead CDN (the colorful elements in rows).
- `--green #48d17a` — phase markers, kills. `--danger #ff5c6c` — deaths.
- **Boss-% progress** — red→green gradient via `bossPctColor()` in `wow.ts`.
- `CATEGORY_META` colors (`categories.ts`) — **only** as the fallback badge tint when a spell icon
  404s. Never as chrome.

## 3. Typography

- **UI:** `system-ui` neutral sans. No characterful/gamer display fonts (they'd diverge from the
  references). Base 13px; dense.
- **Numbers & times:** `font-variant-numeric: tabular-nums` for `m:ss`, boss-%, durations.
- Weights: 600–700 for labels/identity, 400 for secondary. Uppercase + letter-spacing for small group
  labels (roster groups, lane labels).

## 4. Component stylings

- **Buttons:** `--bg-elev2` fill, `--border` edge, square; hover → `--border-strong`. Disabled → 50%.
- **Segmented control (tabs):** active = `--surface-3` fill + `--text` + 700 + faint inset top
  highlight (a shade step up, *not* a colored fill).
- **Inputs:** square, `--bg` fill, focus → `--accent` border + 2px `--accent-dim` ring.
- **Cards / panels** (player header, filter card, drawer): `--bg-elev`, `--border`, square.
- **Roster rows:** transparent; hover → `--bg-elev2`; active → `--surface-3` + a 3px left bar in the
  player's **class color** (identity cue). Class icon + class-colored name.
- **Cast marker:** 22px square spell icon, thin dark border, hover → white outline, selected → white
  outline. A faint **neutral** duration bar behind it; small muted `m:ss` to the right.
- **Phase line:** dashed `--green`. **Death marker:** solid `--danger` vertical + skull.
- **Filters:** real ability icons grouped by lane (Defensive/Offensive/Utility); each toggles with a
  tooltip; the lane label toggles the group. No chips, no swatches, no pills.

## 5. Layout principles

- Two-pane: fixed **244px** roster + fluid main; fixed top bar (50px) + context bar (40px).
- Timeline: fixed **150px** label column + fluid track; **~30px** rows.
- Density first. Spacing scale ≈ 4 / 6 / 8 / 10 / 14 / 16 / 18 px. Tight, consistent gutters.
- **Media sets the row height; no vertical gap around it.** When an icon, boss/spell art, or avatar
  anchors a row (boss panel header, roster row, cast marker), let *it* define the row's height and sit
  **flush top-to-bottom** — pad the row **horizontally only**. Never wrap row-anchoring media in
  vertical padding that leaves dead space above/below it; the row should hug the art (match the
  references' tight rows). This is a recurring ask — default to flush.
- Honor the **<100ms** interaction budget — memoize derived rows; avoid needless re-renders.

## 6. Depth & elevation

Flat. Depth reads from **surface shade + 1px borders**, not shadows. Shadows are reserved for true
overlays (the detail drawer). No glows. Sharp edges do the structural work.

## 7. Do's and don'ts

**Do**
- Use `var(--…)` tokens for every color/radius/surface.
- Keep all chrome grayscale; show hierarchy via shade/elevation.
- Use color only for data (class, spell icons, phases, deaths, boss-%).
- Square everything; prefer real WoW icons + tooltips.
- Match Lorrgs/Consistency density and metaphors.
- Let controls be self-evident: the label, icon, and state (caret, active shade) carry the
  meaning. An expert tool can assume an expert reader.

**Don't**
- ❌ Round corners (no `border-radius` other than `var(--radius)`).
- ❌ Introduce a hue accent for chrome (no purple/teal/etc. brand color).
- ❌ Use "pills" or colored category chips/swatches.
- ❌ Add arbitrary/decorative color where an icon or shade conveys it.
- ❌ Leave a vertical gap around a row-anchoring icon/art. Media defines the row height and sits
  flush; pad horizontally only (§5).
- ❌ Nest a bordered box inside a bordered container with a gutter between them (the
  "double-rectangle" effect). Child panes sit **flush** with their container's edges and separate
  with 1px `--border-soft` dividers, not with gaps + their own borders (#user, talent panes).
- ❌ Use gamer display fonts or the chunky OS scrollbar (use the thin/implied one).
- ❌ Over-explain. No filler helper/hint text ("How things work", "Click to expand", "Hide") where
  the control already reads for itself. It's noise, not guidance.

## 8. Responsive behavior

The UI adapts across three tiers (phone `<640`, tablet `640-1023`, desktop `>=1024`) and two input
classes (fine / coarse pointer), resolved independently: never infer touch from width or mouse from
width. Layout topology is owned by `LayoutShell` via the slot contract (nav, rail, content, filter,
inspector): components declare a slot, never a viewport position. Affordances are input-aware:
hover tooltips and right-click menus have tap-to-inspect and long-press equivalents; touch targets
reach `--touch-target` via invisible hit expansion so visual density holds. Structural dimensions
that vary by tier are tokens (`--rail-w`, `--tl-label-w`, bar heights), mirrored in
`src/responsive.ts`. Density degrades by stacking or deferring behind a tap, never by dropping
data. **`docs/RESPONSIVE.md` is the full system.** Desktop / second-monitor remains the primary
raid-night surface; phone has full parity via native-app patterns (bottom tab bar, sheets). Panels
scroll independently with thin, implied scrollbars (`scrollbar-width: thin`, subtle webkit thumb).

## 9. Agent quick-start

Before building UI: read this file. Then —
1. Reach for an existing token in `styles.css` `:root`; add a new token there if one is genuinely
   missing (don't hardcode).
2. Chrome = grayscale + square. Color only if it encodes data.
3. Icons + tooltips over text + color. No pills.
4. Verify by running the app (Playwright screenshot at :5173) and checking the console — color should
   appear only on data, corners should be square.
