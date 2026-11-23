# Pocket Raid Tools (PRT) — Design System (DESIGN.md)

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
  Echoes the WoW in-game UI. The one exception in the app is the hero-tree collapse toggle
  (`.tt-hero-toggle`), a deliberate circle: it copies the in-game eye button that sits on the badge
  art, so the shape is game grammar, not chrome rounding. Reviewed and kept 2026-08-16. Do not
  "fix" it, and do not treat it as licence for a second rounded element.
  The second, owner-approved 2026-11-23: on the review position map (`PositionMap.tsx`) a player is
  their spec icon clipped to a circle inside a thin class-colored ring, so 20 overlapping players
  read as people and stay apart from the square-cornered NPC and mechanic marks. Scoped to that
  map's player marker only (`.pm-player-ring`); every other mark there, and all chrome, stays
  square.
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
| `--surface-4` | `#242832` | highest chrome surface: hover on an already-raised card |
| `--bg-track` / `--bg-track-alt` | `#0a0b0d` / `#080809` | timeline lanes (+ zebra striping) |

**Lines & text:** `--border #1c1f24`, `--border-soft #141619`, `--border-strong #2f343c` (hover/active);
`--text #e7eaf0`, `--muted #c2c7d0`, `--muted-dim #a3a9b4`. The two muted tiers are deliberately
bright: they sit just under `--text`, not far below it, because the tool is read at a glance.

**Neutral "accent" (NOT a hue):** `--accent #c9ccd2` (active borders, focus ring, brand mark),
`--accent-dim rgba(255,255,255,.08)` (subtle active-surface tint), `--ink #0a0b0d` (text on a light fill).

**Grayscale chrome that is not a surface:** `--outline-sel #ffffff` and `--outline-hover
rgba(255,255,255,.7)` (selection and hover outlines on media, which must read over any spell art);
`--icon-fallback #3a4150` (the fill behind a missing-art badge); `--tl-deadzone-line
rgba(255,255,255,.18)` + `--tl-deadzone-wash rgba(0,0,0,.26)` (the diagonal hatch marking the
timeline region outside a pull, one dial for both its edges); `--map-scrim rgba(0,0,0,.45)` (the
dark wash over review-map arena art, so marks and facing lines keep their contrast) and
`--map-halo rgba(0,0,0,.8)` (the outline under review-map lines, hollow marks and labels, for the
venom green and stone tan of the art).

**Data colors (the only chromatic colors allowed):**
- **Class identity** — `CLASS_COLORS` in `wow.ts` (player names, class icons, selected-row bar).
- **Spell icons** — real WoW art from the Wowhead CDN (the colorful elements in rows).
- `--green #48d17a` — phase markers, kills. `--green-pale #a8d8b0` — item level.
  `--danger #ff5c6c` — deaths. `--gold #d9a83c` — picked talent nodes (mirrors the in-game gold).
  `--wave #c8f03c` — the estimated wave trail on the review map: a poison green kept apart from
  `--green` (phases, kills); always labelled estimated, never a logged wave.
- **Fight progress** — six discrete buckets, not a gradient, via `bossPctColor()` in `wow.ts`, fed
  WCL's `fightPercentage` (not boss HP), matching WCL's own pull colors:
  `--pct-gray` 75-100% · `--pct-green` 50-75% · `--pct-blue` 25-50% · `--pct-purple` 10-25% ·
  `--pct-amber` 1-10% · `--pct-pink` 0-1%. Deeper progress climbs the spectrum. A kill is `--green`.
  `keystoneResultColor()` reuses the same buckets for M+ (timed / over timer / depleted).
- **Item quality** — `--q0`…`--q7`, the game's canonical rarity colors. Defined once in `:root`;
  `qualityColor()` in `wow.ts` returns the token, and the Wowhead tooltip's `.q0`-`.q6` classes
  consume the same tokens. Never re-declare the hex.
- `CATEGORY_META` colors (`categories.ts`) — **only** as the fallback badge tint when a spell icon
  404s. Never as chrome.

## 3. Typography

- **UI:** `system-ui` neutral sans. No characterful/gamer display fonts (they'd diverge from the
  references). Base 13px; dense.
- **Numbers & times:** `font-variant-numeric: tabular-nums` for `m:ss`, boss-%, durations.
- Weights: 600–700 for labels/identity, 400 for secondary. Group labels (roster groups, lane
  labels, section titles) are **sentence case at weight 600+** on a `--muted*` shade.
- **No eyebrows, no tracking.** An "eyebrow" is a small uppercase label set above or beside its
  content; "tracking" is any `letter-spacing`, positive or negative. Both are disallowed in
  `apps/web/**`: `text-transform: uppercase` and `letter-spacing` never appear in the stylesheet,
  and label text is written in its final case in the TSX. Size, weight and `--muted*` already
  separate a label from its content; caps and tracking read as decoration, not structure. A
  vitest lint (`apps/web/test/typography.lint.test.ts`) fails the build if either comes back.
- **Never write a raw px font-size.** Pick the nearest step of the nine-step scale. Sizes 9-13px do
  most of the work; anything above 15px is a title.

| Token | Size | Role |
|---|---|---|
| `--fs-micro` | 9px | card micro-labels: pull phase, clock, per-cast time |
| `--fs-label` | 10px | small group labels (roster groups, lane labels), sentence case, 600+ |
| `--fs-meta` | 11px | sub-labels, counts, timestamps |
| `--fs-ui` | 12px | the dominant control + secondary-text size |
| `--fs-base` | 13px | body default: names, row text |
| `--fs-head` | 14px | panel and row headings |
| `--fs-title` | 15px | section titles, brand wordmark |
| `--fs-page` | 16px | page titles |
| `--fs-hero` | 18px | largest heading: player name, landing |

## 4. Component stylings

- **Buttons:** `--bg-elev2` fill, `--border` edge, square; hover → `--border-strong`. Disabled → 50%.
- **Segmented control (tabs):** active = `--text` + 700 on a top-lit fill (`--surface-4` to
  `--surface-3`, 180deg) + faint inset top highlight. A grayscale shade step, *not* a colored fill;
  the gradient is what keeps a full-height bar tab from reading as a flat block.
- **Chrome bars** (context bar, phone top-bar context slot, rail strip): a **strip**, not a tray of
  buttons. Each cluster fills the bar's full height, drops its own border and fill, and separates
  from its neighbour with a 1px `--border-soft` hairline; the bar's outer edges carry none, so the
  end clusters own the bar's insets. Hover → `--bg-elev2` (the shade step replaces the border cue).
  A bordered button inside a bar is the §7 double-rectangle.
- **Inputs:** square, `--bg` fill, focus → `--accent` border + 2px `--accent-dim` ring.
- **Cards / panels** (player header, filter card, drawer): `--bg-elev`, `--border`, square.
- **Roster rows:** transparent; hover → `--bg-elev2`; active → `--surface-3` + a 3px left bar in the
  player's **class color** (identity cue). Class icon + class-colored name.
- **Cast marker:** `--ic-cast` (24px) square spell icon, thin dark border, hover → `--outline-hover`,
  selected → `--outline-sel`. A faint **neutral** duration bar behind it; small muted `m:ss` to the
  right.
- **Phase line:** dashed `--green`. **Death marker:** solid `--danger` vertical + skull.
- **Filters:** real ability icons grouped by lane (Defensive/Offensive/Utility); each toggles with a
  tooltip; the lane label toggles the group. No chips, no swatches, no pills.

## 5. Layout principles

- Two-pane: fixed `--rail-w` (244px) roster + fluid main; fixed top bar (`--topbar-h` 50px) +
  context bar (`--contextbar-h` 40px). Every one of these shrinks at the phone tier (§8).
- Review position maps: the main map grows to `--review-map-w` (560px) beside its side column on
  desktop and fills the width on phone; small multiples flow at `--review-card-w` (104px) minimum.
  The map's SVG viewBox is its measured pixel size, so marker, stroke and type tokens render as
  written at every width.
- Timeline: fixed `--tl-label-w` (150px, 108px on phone) label column + fluid track;
  `--tl-row-h` **25px** rows (18px on phone), `--tl-axis-h` 24px ruler.
- Density first. Spacing comes from the `--sp-*` ladder: **2 / 4 / 6 / 8 / 10 / 12 / 14 / 16 / 18 /
  20 / 24 / 28 / 32 px**, named by value so a declaration reads as it renders. `--sp-8` is the
  default gutter. Odd values (1/3/5/7/9/11/13px) are deliberate micro-nudges on dense rows and stay
  literal; do not introduce new ones.
- **Icon (media) sizes are a scale too**, because media anchors row height: `--ic-xs` 16 (list row) ·
  `--ic-sm` 18 (sub-row) · `--ic-md` 22 (filter/kit bar) · `--ic-lg` 28 (dropdown option) ·
  `--ic-xl` 32 (section header) · `--ic-2xl` 40 (player portrait). Two sizes sit outside the scale
  because geometry binds them: `--ic-cast` 24 (against `--tl-row-h`) and `--ic-node` 26 (the talent
  tree's layout math). React components take these from `ICON` in `src/tokens.ts`, never a literal.
- **Media sets the row height; no vertical gap around it.** When an icon, boss/spell art, or avatar
  anchors a row (boss panel header, roster row, cast marker), let *it* define the row's height and sit
  **flush top-to-bottom** — pad the row **horizontally only**. Never wrap row-anchoring media in
  vertical padding that leaves dead space above/below it; the row should hug the art (match the
  references' tight rows). This is a recurring ask — default to flush.
- Honor the **<100ms** interaction budget — memoize derived rows; avoid needless re-renders.

## 6. Depth & elevation

Flat. Depth reads from **surface shade + 1px borders**, not shadows. Shadows are reserved for true
overlays (the detail drawer). No glows. Sharp edges do the structural work. The one lighting cue is
a **top-lit vertical gradient across two adjacent grayscale surface tokens** (the top bar, the
active seg tab): it says "this face is raised" on a tall element without adding a shadow or a hue.

**Stacking is a token ladder, not a guess.** `--z-*` in `:root` holds the whole stack in one place.
A new overlay picks an existing layer; never invent a number.

| Band | Tokens | Layer |
|---|---|---|
| Inside the timeline track | `--z-art` 0 · `--z-content` 1 · `--z-cast` 2 · `--z-death` 3 · `--z-cast-sel` 4 | decoration, then markers |
| Timeline sticky chrome | `--z-tl-label` 5 · `--z-tl-sticky-row` 8 · `--z-tl-axis` 10 · `--z-tl-corner` 11 · `--z-tl-tools` 12 | label column, pinned boss row, ruler, corner cell, zoom reset |
| Page chrome | `--z-sticky-head` 15 · `--z-drawer` 20 · `--z-hit-tip` 30 · `--z-dropdown` 40 · `--z-bottomnav` 50 | sticky header, drawer, dropdowns, phone tab bar |
| Overlays | `--z-popover` 55 · `--z-rail-scrim` 59 · `--z-rail-drop` 60 · `--z-sheet-scrim` 70 · `--z-sheet` 71 | tooltips sit **under** sheets |
| Top | `--z-menu` 80 · `--z-modal` 81 · `--z-gate` 100 | right-click menu, confirm dialog, access gate |

The ordering carries a rule: a right-click menu must open **over** a sheet, because filter ops are
invoked from inside the filter sheet.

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
- ❌ Round corners (no `border-radius` other than `var(--radius)`; the two approved exceptions are
  `.tt-hero-toggle` and the review map's player marker, §1).
- ❌ Introduce a hue accent for chrome (no purple/teal/etc. brand color).
- ❌ Use "pills" or colored category chips/swatches.
- ❌ Add arbitrary/decorative color where an icon or shade conveys it.
- ❌ Leave a vertical gap around a row-anchoring icon/art. Media defines the row height and sits
  flush; pad horizontally only (§5).
- ❌ Nest a bordered box inside a bordered container with a gutter between them (the
  "double-rectangle" effect). Child panes sit **flush** with their container's edges and separate
  with 1px `--border-soft` dividers, not with gaps + their own borders (#user, talent panes).
- ❌ Use gamer display fonts or the chunky OS scrollbar (use the thin/implied one).
- ❌ Eyebrows and tracking: no `text-transform: uppercase`, no `letter-spacing` (positive or
  negative), no small-caps labels over content. Hierarchy comes from size, weight and shade (§3).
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
   missing (don't hardcode). Six ladders cover nearly everything: **color** (§2), **type**
   `--fs-*` (§3), **space** `--sp-*` (§5), **icon** `--ic-*` (§5), **structure** `--rail-w` /
   `--tl-*` / bar heights (§5, §8), and **stacking** `--z-*` (§6). A raw `px` in a font-size,
   padding, gap, z-index, or icon `size` prop is a bug.
   Values that reach React as props (icon sizes, inline colors) come from `src/tokens.ts`, which
   mirrors `:root`; tier-varying structure comes from `src/responsive.ts`. Edit the mirror and the
   CSS together.
2. Chrome = grayscale + square. Color only if it encodes data.
3. Icons + tooltips over text + color. No pills.
4. Verify by running the app (Playwright screenshot at :5173) and checking the console — color should
   appear only on data, corners should be square.
