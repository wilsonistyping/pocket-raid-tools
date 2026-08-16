# Pocket Raid Tools (PRT): Responsive & Adaptive Design System (RESPONSIVE.md)

Status: **Rev 3, as built** (branch `feat/responsive-design-system`; M0 through M5 implemented).
Extends `DESIGN.md` (the visual design system) and `docs/SPEC.md` §9 (product UI rationale). This
document is the source of truth for **how the UI adapts across viewport sizes and input types**.
`DESIGN.md` §8 ("Responsive behavior", currently "not mobile-optimized") is superseded by this file
and is rewritten to point here (see §11).

The visual language does not change: still sharp, square, grayscale chrome with color reserved for
data. What changes is **layout topology and interaction affordances** as the screen shrinks and the
input turns from mouse to finger.

Rev 2 incorporates the code-verified review: mobile viewport units, safe-area preconditions, a touch
multi-select model, the deaths phone layout, Overview and footer coverage, pan-clamp and
label-width sync in the timeline, and a guaranteed zoom entry point on touch.

---

## 0. Goals & non-goals

**Decided direction** (product forks resolved 2026-07-01):

- **Full parity.** Every desktop view (cross-pull cooldown timeline, per-player and by-pull filters,
  deaths, damage-taken) must be fully usable on a phone. The timeline gets a real touch rework,
  not a "good enough" scroll box.
- **Three first-class tiers:** phone, tablet / small window, desktop. The system adapts across all
  three, not a single mobile/desktop switch.
- **Native-app patterns on small screens:** a bottom section-nav, rails and drawers become sheets,
  context menus become long-press affordances.

**Goals**

1. One codebase, one component per feature. A component renders correctly at any width without a
   forked "mobile version."
2. An **extensible panel contract**: new panels/features declare a *slot* and inherit that slot's
   responsive behavior for free. Adding a section should require zero new responsive plumbing.
3. Preserve density and the <100ms interaction budget on desktop; earn back legibility on phone by
   trading horizontal density for vertical stacking, never by hiding data.
4. Input-aware, not just width-aware: hover/right-click affordances degrade cleanly to tap/long-press.

**Non-goals**

- No separate native app, no PWA offline story (may come later; out of scope here).
- No change to the server, data flow, or the taxonomy. This is purely `apps/web`.
- No new color, no rounding, no new fonts. The design system's hard stances hold at every size.

---

## 1. Breakpoint tiers & the responsive token layer

Three tiers, chosen around the two structural inflection points of *this* UI: where the two-pane
desktop layout stops fitting a fixed rail plus a legible timeline (≈1024), and where a horizontal
section-nav plus inline filters stop fitting a thumb (≈640).

| Tier | Range | Primary layout | Input assumption |
|---|---|---|---|
| **phone** | `< 640px` | single column, bottom section-nav, sheets | touch (`hover: none`) |
| **tablet** | `640px – 1023px` | single column, top section-nav, rail as slide-in sheet | touch or mouse |
| **desktop** | `≥ 1024px` | two-pane (rail + main), inline chrome | mouse (`hover: hover`) |

Tiers are the *default* mapping. The real driver is **input capability**, resolved independently
(§6): a large touchscreen still gets touch affordances, a small mouse window still gets hover
tooltips. Never assume "small width ⇒ touch"; query them separately.

### 1.1 New tokens (added to `styles.css` `:root`)

Breakpoints live as documented constants and are mirrored in one TS file (§7.1) so JS and CSS never
drift. CSS custom properties cannot be used inside `@media` queries, so the numbers are repeated as
literals in media queries by necessity; the mirror file plus the `:root` comment are the single edit
point and every `@media` cites them.

```css
:root {
  /* Breakpoints (documentation only; @media must repeat the literal).
     Mirrored in src/responsive.ts (BREAKPOINTS). Edit all together. */
  --bp-phone: 640px;   /* < this = phone */
  --bp-tablet: 1024px; /* < this = tablet; >= this = desktop */

  /* Responsive structural tokens. Desktop values here; overridden per tier below. */
  --rail-w: 244px;         /* left rail width (desktop grid column) */
  --tl-label-w: 150px;     /* timeline label column (already exists) */
  --topbar-h: 50px;        /* promote the existing literals to tokens */
  --contextbar-h: 40px;
  --bottomnav-h: 0px;      /* 0 on desktop/tablet; set on phone */
  --touch-target: 44px;    /* min hit size on touch (Apple HIG / Material) */

  /* Safe-area insets (notch / home indicator). Require viewport-fit=cover (§1.2). */
  --safe-top: env(safe-area-inset-top, 0px);
  --safe-bottom: env(safe-area-inset-bottom, 0px);
}

@media (max-width: 639px) {
  :root {
    --tl-label-w: 108px;     /* tighter label column on phone (mirrored: TL_LABEL_W) */
    --bottomnav-h: calc(46px + var(--safe-bottom));
  }
}
```

**Dimension tokens vs. topology.** Tokens carry *dimensions* only. Which slots render, and into what
container, is decided by `LayoutShell` in JS (§2.2), not by CSS `display:none` toggles. There is
deliberately **no** `--rail-w: 0` override: on tablet/phone the shell simply does not render the rail
into the grid, so CSS and JS never disagree about whether it exists.

**Rule (extends DESIGN.md §5):** structural dimensions that change across tiers must be tokens.
Components read `var(--rail-w)`, `var(--tl-label-w)`, etc.; they never hardcode `244px` again.

### 1.2 Viewport & app-shell preconditions (new; required for anything else to work)

Two code-verified traps that must be fixed in the substrate milestone, before any phone layout:

- **`100vh` is wrong on mobile.** `.app` is `height: 100vh; overflow: hidden`. On phone browsers the
  collapsing URL bar makes `100vh` taller than the visible viewport, pushing a fixed bottom nav
  partially off-screen. Use `height: 100dvh` with the `100vh` declaration kept on the previous line
  as the fallback for old engines. Identical on desktop, correct on phones.
- **`env(safe-area-inset-*)` evaluates to 0** unless the viewport meta opts in. `index.html` must
  become `<meta name="viewport" content="width=device-width, initial-scale=1.0, viewport-fit=cover" />`.
  Keep pinch-zoom of the page enabled (no `user-scalable=no`, no `maximum-scale`); page zoom is an
  accessibility feature and the timeline claims its own gestures via `touch-action`, not by disabling
  zoom globally (§5.1).

---

## 2. The Panel & Slot contract (the extensible core)

A system that translates panels between mobile and desktop so new features slot in without bespoke
responsive work.

### 2.1 Five structural slots

Every piece of UI belongs to exactly one **slot**. A slot is a role in the layout shell; each tier
decides how that slot is presented. Panels are slot-agnostic and never know which tier they are in.

| Slot | What lives here today | desktop | tablet | phone |
|---|---|---|---|---|
| **`nav`** | section tabs (By player / By pull / Deaths / Damage) | inline seg in context bar | inline seg, scrolls if tight | **bottom tab bar** (icon + label) |
| **`rail`** | `RosterSidebar`, `PullSidebar` | fixed left column (`--rail-w`) | slide-in left sheet via a selector chip | **bottom sheet** from a sticky selector chip |
| **`content`** | timeline, deaths list, Overview | fluid main column | full width | full width, single column |
| **`filter`** | `PlayerHeader`, `SpellFilter`, `BossAbilityBar`, `DamageMechanicBar` | inline, sticky under context bar | collapsed summary bar → sheet | collapsed summary bar → sheet |
| **`inspector`** | `DeathDrawer`, cast/damage detail, `ContextMenu` | floating right drawer / popover | bottom sheet | bottom sheet |

Views that lack a slot simply pass nothing: **Overview** is a content-only view (no rail, no filter,
no nav seg of its own), and it must go through the same shell so the topbar/footer adaptations (§4.1,
§4.8) apply to it. Full parity explicitly includes the Overview landing surface.

Adding a new section (say "Interrupts v2") means: register a `nav` entry, point it at a `rail` source,
render its view in `content`, and open its detail in `inspector`. Each slot already knows how to
present itself per tier. **Zero new media queries per feature.** That is the extensibility guarantee.

### 2.2 The `LayoutShell` component

The slots are wired by a single `LayoutShell` that owns tier selection and renders the slots into the
correct container per tier. Sketch:

```tsx
<LayoutShell
  tier={tier}                        // 'phone' | 'tablet' | 'desktop' from useBreakpoint()
  nav={{ items: SECTIONS, active, onSelect }}   // slot: nav (descriptor, not JSX; see §4.2)
  contextLeft={<BackButton />}       // stays in the context bar at every tier
  contextRight={<Switcher /* + meta */ />}
  rail={{ node: <RosterSidebar ... />, summary: <chip label> }}  // slot: rail (null = no rail)
  inspector={detail && { node: <DeathDrawer ... />, onClose }}   // slot: inspector
>
  <FilterSlot summary="12 of 40 shown" batch={batch}>            {/* slot: filter */}
    <PlayerHeader ... />
  </FilterSlot>
  <Timeline ... />                   {/* slot: content (children) */}
</LayoutShell>
```

As built, the `filter` slot is its own primitive (`FilterSlot`) rendered *inside* `content` rather
than a `LayoutShell` prop: the collapsed bar must live in the scrolling column so the sticky
`--tl-axis-top` measurement (§4.4) keeps working. The contract is identical: wrap a panel's filter
chrome in `FilterSlot` and it is inline on desktop, a collapsed bar (with inline detail rows and/or
a sheet, §4.4) on touch tiers.

- **desktop:** context bar = `contextLeft` + nav seg + `contextRight`; `rail.node` as the left grid
  column; `filter` inline above `content`; `inspector.node` as the floating drawer it is today.
- **tablet:** same top chrome, but the rail leaves the grid: the context bar gains the **selector
  chip** (`rail.summary`, e.g. "Pull 12 · 34%" or the player name + class icon); tapping it slides
  `rail.node` in as a left `Sheet`. `filter` renders collapsed (§4.4).
- **phone:** nav renders as the fixed bottom tab bar; the selector chip is a sticky strip under the
  context bar; `rail.node` and `inspector.node` render inside bottom `Sheet`s; `filter` renders
  collapsed; `content` is full width and bottom-padded by `--bottomnav-h`.

`EncounterView` stops hand-assembling `.body` / `.context-bar` / the drawer and instead hands these
props to `LayoutShell`. All per-tier branching lives in one place, tested once. The shell closes the
rail sheet automatically when a selection row inside it is clicked.

### 2.3 Sheet primitive

A single `<Sheet side="bottom|left" />` primitive backs every rail/inspector/filter overlay on touch
tiers. Square (no rounding, per DESIGN.md), `--bg-elev2`, hairline border on the leading edge, the
one allowed shadow (DESIGN.md §6, overlays only). Behaviors: scrim-tap and Escape to dismiss,
swipe-to-dismiss on the drag handle, focus trap, `--safe-bottom` padding, `max-height: min(88dvh, …)`
(dvh, not vh), its own thin scroll. `DeathDrawer` and the two sidebars become thin wrappers that
render into a `Sheet` on touch tiers and inline on desktop, from the same JSX; sheet-context CSS
neutralizes their desktop chrome (e.g. `.sheet .drawer { position: static; width: auto; box-shadow: none; }`,
`.sheet .roster { border-right: none; }`).

Known interaction: a text input inside a sheet raises the on-screen keyboard, which shrinks the
visual viewport. `max-height` in `dvh` tracks this on modern engines; do not try to out-clever the
keyboard beyond that (risk register, §10). The report-code form that first raised this now lives on
the home page rather than in the `⋯` sheet (§4.1), but the rule stands for any future sheet input.

---

## 3. Layout shells per tier

### 3.1 Desktop (≥ 1024): unchanged baseline

The current design, promoted to tokens:

```
┌ topbar (--topbar-h) ─────────────────────────────┐
├ context bar (--contextbar-h): nav + switcher +meta┤
├──────────┬────────────────────────────────────────┤
│  rail    │  filter (sticky)                        │
│ (--rail-w)  content (timeline / list)              │
├──────────┴────────────────────────────────────────┤
│ FAQ footer bar                                     │
└────────────────────────────────────────────────────┘
```

`.body { grid-template-columns: var(--rail-w) 1fr; }`. Behaviorally identical to today; only the
literals become tokens.

### 3.2 Tablet (640–1023)

- Rail leaves the grid. The context bar gains the leading **selector chip** (current pull/player);
  tapping slides the rail in as a left `Sheet` over `content`; picking an item closes it.
- Section `nav` stays an inline seg but becomes horizontally scrollable if the tabs plus the switcher
  exceed the width (overflow-x auto, edge fade, no wrap).
- `filter` renders as the collapsed summary bar (§4.4).
- Keep tap targets ≥ `--touch-target` when the pointer is coarse; density can otherwise stay near
  desktop.

### 3.3 Phone (< 640): native-app shell

```
┌ topbar (compact): brand mark (+ ⋯ actions) ──────┐
├ context strip: ‹ · boss switcher · refresh ───────┤   (sticky)
├ selector chip: "Pull 12 · 34%" / player ──────────┤   (sticky)
│  filter summary bar (tap → sheet)      (sticky)    │
│  content: single-column timeline / list            │
├ bottom nav: Player Pull Deaths Dmg ───────────────┤   (fixed, safe-area padded)
└────────────────────────────────────────────────────┘
```

- **Top bar** compacts: brand mark only (drop the "pocket raid tools" wordmark below `--bp-phone`)
  whenever the context slot is filled; on the home page the slot is empty, so the full wordmark
  centers like every other tier. Since 2026-08-16 the bar carries **nothing else** except the `⋯`
  sheet holding the Keystone Compare entry (and that only while `SHOW_MPLUS` is on): the guild
  browser, recents and the report-code form live on the home page, which is the single entry point.
- **Section nav** moves to a fixed **bottom tab bar** (`--bottomnav-h`): small monochrome inline-SVG
  glyph over a short label, active tab = brighter shade + top hairline (the `.seg` active grammar, no
  hue). The context bar no longer carries the seg.
- **FAQ footer:** the persistent `.app-footer` bar is not rendered on phone (it would stack against
  the bottom nav); the FAQ opens from the `⋯` sheet instead. Chrome may be relocated like this; data
  may not be (§8 rule 5 applies to data).
- **Content** is full width and never sits behind the bottom nav (the app shell reserves
  `--bottomnav-h`).
- **Inspector** (death detail, cast detail, context actions) is a bottom `Sheet`.

---

## 4. Component-by-component adaptation

Each entry: desktop behavior → what changes down-tier. All reuse existing class grammar; new classes
are namespaced (`.slot-*`, `.sheet-*`, `.bottomnav`, tier modifiers).

### 4.1 Top bar (`.topbar`)
- Promote `height` to `--topbar-h`. Below `--bp-phone`: hide `.brand-name` (keep `.brand-mark`) and
  keep the brand in flow ahead of the context slot; where that slot is empty (home page) the
  wordmark returns and centers. Applies on **every** view, including Overview.
- The bar is the brand (a Home button) plus at most one destination. Report actions do **not** live
  here — they were duplicate chrome next to the home page's own form/guild/recents, and were removed
  2026-08-16. Anything new that wants a slot up here has to justify itself against that.

### 4.2 Section nav (`nav` slot): `.seg.ctx-tabs` → `SectionNav`
- Extract the tab strip into a `SectionNav` fed by a `sections[]` descriptor
  (`{ key, label, icon, available }`). Desktop/tablet render the existing seg; phone renders the
  fixed bottom tab bar off the *same* descriptor. A section that only applies to some encounters
  gates its tab with a data flag on the descriptor.
  **New sections appear in both presentations automatically.** Icons are
  small inline SVGs drawn with `currentColor` (grayscale chrome; unicode glyphs are avoided because
  several render as color emoji on some platforms).

### 4.3 Rail (`rail` slot): `RosterSidebar` / `PullSidebar`
- No internal change; they render into the grid column (desktop) or a `Sheet` (tablet/phone) via
  `LayoutShell`. Rows already flex + ellipsize. Enforce ≥ `--touch-target` row height on coarse
  pointers (currently ~26–30px). The selector chip that opens the sheet always shows the current
  selection so the rail can stay closed.

### 4.4 Filter (`filter` slot): `PlayerHeader`, `SpellFilter`, `DamageMechanicBar`
The densest, most desktop-shaped chrome; needs the most care.
- **Collapsed summary (default on tablet/phone):** a sticky bar. The first row holds the category
  strip and trailing tools. Filter detail beyond that either rides a **second bar row**
  (`FilterSlot`'s `barDetail` + `SpellFilter`'s `inlineOnly` — the by-player view: one player's
  per-tab kit is small enough to stay directly tappable, so no sheet at all; minimize menus) or
  folds behind an opener into a bottom `Sheet`: a labeled **`Abilities`** button with a live
  "n off" hidden count (by-pull, 30+ icons), or the generic sliders opener for views without a
  category strip (Damage).
- The **category tab strip** (`CategoryTabs` → `.ph-lane-tabs`) stays on the summary bar itself in
  *both* the by-pull and by-player views (filter behavior parity: by-player uses the same
  single-select tabs) since switching category is the primary phone action. On the bar
  (`.filter-bar-tabs`) inactive tabs collapse to their SVG glyph and only the active tab keeps its
  label, so the strip holds **one row max**.
- **The sheet never repeats the bar** (a sheet that mirrors the bar's tabs is a wasted tap): via
  `FilterSlot`'s `sheet` prop it holds only what the bar can't — the lane segment (All/Healer/DPS
  etc.), the "Show all abilities" toggle, and the class/spec toggle rows, rendered always-open by
  `SpellFilter`'s `sheetVariant` (no disclosure inside the surface that *is* the disclosure).
- Boss-ability customization (`BossAbilityBar`) is **paused** and renders nowhere; the boss row
  always shows every tracked mechanic, and right-clicks/long-presses on boss casts are inert.
- Ability icons stay 22–28px visually but get invisible hit expansion to `--touch-target` in the
  sheet grid and in the bar-embedded inline strip alike.
- **Batch selection actions surface here**: when the touch multi-select (§4.6) has n > 0 abilities
  selected, the summary bar swaps its right side for "n selected · Show only · Hide · Clear".
- The `--tl-axis-top` machinery (EncounterView publishes the sticky header height so the timeline
  ruler pins below it) keeps working: on tablet/phone the *summary bar* is the measured element. The
  existing `ResizeObserver` handles the height change; only the measured element differs.

### 4.5 Content: lists (timeline is §5)
- **Deaths list**: the `.death-row` 7-column grid has ~490px of minimum width (columns + gaps +
  padding) and **overflows at 390px**; "reflow" is not free here. Below `--bp-phone` it becomes a
  **two-line row**: line 1 = pull#, time, player (icon + class-colored name), preventability; line 2 =
  killing blow (icon + name), overkill. Same data, stacked (§8 rule 5); no column is dropped. The
  filter bar above it already wraps.
- **Overview**: content-only slot. `.ov-head` wraps; pull cards (128px) already flex-wrap; boss-panel
  header rows ellipsize their summary text and keep the boss icon + best-% flush. Verify at 320px.
- **Damage sub-nav** (`.dmg-subnav`) already wraps; ensure target sizes on coarse pointers.

### 4.6 Inspector (`inspector` slot): `DeathDrawer`, cast detail, `ContextMenu`
- `DeathDrawer` (fixed, 360px wide) renders into a bottom `Sheet` on tablet/phone from the same
  content JSX.
- **Context menu** (right-click Isolate / Filter-out): right-click does not exist on touch. On coarse
  pointers, **long-press** (~450ms, cancelled by >10px movement) on an ability icon or cast marker
  opens the same actions as a bottom `Sheet`.
- **Touch multi-select model** (replaces shift-click, which has no touch equivalent): the long-press
  sheet gains a **"Select for batch"** action. Selecting one enters *selection mode*: while at least
  one ability is selected, a **plain tap on any ability icon/marker toggles its membership** instead
  of inspecting, and the filter summary bar shows "n selected · Show only · Hide · Clear" (§4.4).
  "Clear" (or applying an action) exits selection mode and restores tap-to-inspect. This mirrors the
  long-press-then-tap selection pattern native apps use, and keeps §4.6 long-press (menu) and §5.2
  tap (inspect) unambiguous.

### 4.7 Overview & report landing
Covered by §2.1 (content-only) and §4.5. Called out separately so it is not forgotten: full parity
includes the landing page, the error banner, and the loading states, all of which must render cleanly
at 320px with the compact top bar.

### 4.8 FAQ footer (`FaqFooter`)
Desktop/tablet: unchanged bottom bar. Phone: not rendered; the FAQ is an entry in the `⋯` sheet
(§3.3). The FAQ body content itself already reflows (max-width prose).

---

## 5. The timeline on touch (`content`, the hard part)

The timeline is intrinsically wide and is the one view where full parity on a phone is genuinely
hard. It zooms by **translating the track** (`--tl-pan` / `--tl-zoom`, commit `9d7e370`) rather than
scrolling, specifically so the sticky axis and boss row pin to the *page* scroll. We preserve that
invariant and layer touch on top.

### 5.1 Interaction mapping

| Intent | Desktop (today) | Touch (new) |
|---|---|---|
| Zoom | Ctrl + wheel | **Pinch** (two fingers); updates `--tl-zoom` anchored on the pinch midpoint |
| Pan | drag when zoomed; horizontal wheel | **One-finger horizontal drag** on the track (when zoomed) |
| Inspect a cast | hover tooltip | **Tap** the marker → cast detail in an inspector `Sheet` |
| Filter ops | right-click → menu | **Long-press** marker → context `Sheet` (incl. "Select for batch") |
| Batch select | shift-click | selection mode via long-press → taps toggle (§4.6) |
| Vertical scroll | page scroll | one-finger vertical drag = page scroll (rows) |

Gesture arbitration: `touch-action: pan-y` on `.tl-track` lets the browser own vertical scrolling
while Pointer Events own everything else; a horizontal-axis lock (~10px threshold) starts a pan; a
second pointer always starts a pinch, **including at zoom 1** (the current `onPointerDown` early-out
at `zoom <= 1` must not apply to two-pointer gestures). `pan-y` also blocks browser page-zoom from
starting *on the track*, without disabling page zoom elsewhere (§1.2).

Implementation notes (code-verified):
- **Pan clamp on resize/rotation:** `panMax` derives from `clientWidth` at event time, but nothing
  re-clamps the stored pan when the element resizes; on a phone, rotating mid-zoom strands the track
  past its content. A `ResizeObserver` on the timeline element re-clamps `panX` (and is also the
  natural place to re-anchor after a tier change).
- **`LABEL_W` sync:** `Timeline.tsx` hardcodes `LABEL_W = 150` while `--tl-label-w` changes to 108px
  at the phone tier **at runtime** (a rotation can cross the boundary). A module constant cannot
  track that: the component reads the width from `TL_LABEL_W[tier]` via `useBreakpoint()` (§7.1),
  and sets the CSS var from the same value so the two cannot drift.

### 5.2 Touch targets & tap-to-inspect

- Cast markers are 22–24px, below the 44px minimum. Do **not** enlarge the visual icon (density is
  the point); give `.tl-cast` an invisible expanded hit box on coarse pointers (`::before` overlay
  padded out to `--touch-target`). **Death skulls too**: `.tl-death-btn` is a 0-width border with an
  11px glyph, far below target size. Overlapping markers at low zoom resolve by zooming in; the hit
  box shrinks back as zoom raises effective spacing.
- **Tap replaces hover.** The hover Wowhead tooltip cannot survive on touch, and today it actively
  misbehaves: `useSpellTooltip` binds `onMouseEnter`/`onMouseLeave`, and mobile browsers synthesize
  `mouseenter` on tap, so a tap both selects a cast *and* opens a tooltip that only closes on scroll.
  On coarse pointers the hover binding is disabled entirely and a tap opens the same content (damage
  header + Wowhead card + "Open on Wowhead" link) in the inspector `Sheet`. The fetch/cache layer
  (`api.spellTooltip`, module cache) is shared; only the surface differs.

### 5.3 Label column

`--tl-label-w` shrinks to 108px on phone; labels already ellipsize. The sticky-left label column
keeps working (`position: sticky; left: 0`). The pan/zoom math reads the same per-tier value (§5.1),
so the clamp and anchor stay correct at 108px.

### 5.4 Zoom entry point & fallback

Pinch cannot be the *only* zoom path: if it misfires there is no way into zoom at all (the reset
control only renders when already zoomed). On coarse pointers the timeline always shows a compact
zoom cluster (top-right, where `.tl-zoom-reset` sits today): `−  1.0×  +`, with reset appearing once
zoomed. On fine pointers, behavior is unchanged (control appears only when zoomed). Ship pinch as
primary, buttons as the guaranteed path.

---

### 5.5 Phone density experiment (comments.md #50)

On the phone tier the timeline compresses so a full 20-player by-pull roster fits one screen:
rows drop from 25px to an 18px floor (`--tl-row-h`), the ruler shrinks with them (`--tl-axis-h`,
which also offsets the sticky boss row), cast icons drop from 24px to 16px, and the row label
folds to one line (main + sub side by side, ellipsizing) so text no longer sets the row height.
`rowIsDense` in `Timeline.tsx` uses a matching smaller cutoff (40px vs 52px) for hiding per-cast
time labels. Tap targets are unchanged: the invisible `--touch-target` hit expansion still applies,
so smaller glyphs do not mean smaller hit boxes. This is an experiment; if 18px rows prove too
cramped in practice, raise `--tl-row-h` in the phone `:root` override and the rest follows.

Two follow-ups ride the experiment:

- **Chrome parity.** Beside 18px rows and 16px cast icons, full-size chrome (encounter switcher,
  filter tabs, openers, bottom nav, zoom cluster) read comically large. The phone tier steps chrome
  down to the same scale: `--topbar-h` 40px, `--contextbar-h` 32px, `--bottomnav-h` 46px, 28px
  chip/filter rows, 10-12px chrome type, the switcher portrait at 22px, and 18px inline-strip
  ability toggles. Tap areas keep their invisible expansion or full-width rows throughout.
- **One-line pull labels.** The by-player row label ("#12 73% · 3:23 · P2") folds the boss % to 2
  significant figures on phone (`pct2sf` in `format.ts`), and the label's identity half keeps its
  natural width (`.tl-label-main:not(:only-child)` is `flex: 0 0 auto`) so the flexing time · phase
  sub can never squeeze it into a mid-glyph clip; the sub ellipsizes instead.

## 6. Input-capability model (independent of width)

Width picks the layout; **input capability picks the affordances**. Query them separately so a
touchscreen laptop and a small mouse window both behave correctly.

```css
@media (hover: hover) and (pointer: fine)   { /* mouse: hover tooltips, right-click menus */ }
@media (hover: none),   (pointer: coarse)   { /* touch: tap-to-inspect, long-press, 44px targets */ }
```

- **Tooltips:** gated behind `(hover: hover)` / `usePointerKind() === 'fine'`. On coarse pointers
  they are replaced by tap-to-inspect (§5.2). This is mandatory, not polish: the synthetic-hover
  tap-through bug in §5.2 exists today on any touchscreen.
- **Right-click menus:** fine pointers keep `onContextMenu`; coarse pointers use long-press (§4.6).
- **Never** infer touch from width alone, or mouse from width alone.

---

## 7. Implementation architecture

### 7.1 Source of truth for breakpoints: `src/responsive.ts`

```ts
export const BREAKPOINTS = { phone: 640, tablet: 1024 } as const; // px; mirrors styles.css tokens
export type Tier = 'phone' | 'tablet' | 'desktop';
/** Timeline label-column width per tier; mirrors --tl-label-w (styles.css). */
export const TL_LABEL_W: Record<Tier, number> = { phone: 108, tablet: 150, desktop: 150 };
export function useBreakpoint(): Tier;           // matchMedia on the two edges, subscribed
export function usePointerKind(): 'fine' | 'coarse'; // matchMedia('(hover: none), (pointer: coarse)')
```

`useBreakpoint` subscribes via `useSyncExternalStore` to two `MediaQueryList`s (not a resize
handler), so components re-render only on tier *crossings*, honoring the <100ms budget. Client-only
app, but keep an SSR-safe `desktop` default.

### 7.2 New files

- `src/responsive.ts`: breakpoints, `TL_LABEL_W`, `useBreakpoint`, `usePointerKind`.
- `src/components/LayoutShell.tsx`: the slot shell (§2.2).
- `src/components/FilterSlot.tsx`: the filter slot (collapsed bar + sheet, batch actions; §2.2, §4.4).
- `src/components/Sheet.tsx`: the bottom/left sheet primitive (§2.3).
- `src/components/SectionNav.tsx`: nav descriptor → seg (desktop/tablet) or bottom bar (phone).
- `src/hooks/useLongPress.ts`: delegated long-press → context action on coarse pointers.
- Pinch-zoom / drag-pan / resize re-clamp live in `Timeline.tsx` itself (the gesture math is
  entangled with its zoom/pan state; a separate `usePinchPan` hook bought nothing).

### 7.3 Changed files (non-exhaustive)

- `index.html`: `viewport-fit=cover` (§1.2).
- `styles.css`: tokens (§1.1), `100dvh` shell (§1.2), per-tier `@media` overrides, sheet +
  bottom-nav styles, touch-target rules, deaths two-line layout, kicks `minmax` fix.
- `App.tsx` / `EncounterView.tsx`: assemble via `LayoutShell`; Overview goes through the same shell.
- `Timeline.tsx`: label width from `TL_LABEL_W[tier]`; `usePinchPan`; pointer-kind-gated tooltips;
  tap-to-inspect; long-press; zoom button cluster.
- `SpellTooltip.tsx`: split the fetch/cache + card rendering out of the hover layer so the inspector
  sheet reuses them.
- `DeathDrawer.tsx`, `RosterSidebar.tsx`, `PullSidebar.tsx`, `ContextMenu.tsx`, `FaqFooter.tsx`:
  render through `Sheet` on touch tiers (thin wrappers, same content).
- `PlayerHeader.tsx` / `SpellFilter.tsx`: collapsed summary bar + sheet expansion + batch action bar.
- `DESIGN.md` §8, `.claude/rules/frontend.md`: §11.

### 7.4 CSS strategy

Desktop-first is retained (matches the existing file): base rules are the `≥1024` layout, and
`@media (max-width: …)` blocks *subtract* toward smaller tiers. This minimizes churn to the large
existing stylesheet and keeps desktop (the raid-night primary) as the untouched baseline. Reflow
happens by token override wherever possible; `@media` is reserved for genuine topology changes, and
topology itself (which slots render where) belongs to `LayoutShell`, not CSS (§1.1).

---

## 8. Design-system rules (additions to DESIGN.md)

These become part of the enforced design system (`.claude/rules/frontend.md` cites this file):

1. **Structural dimensions are tokens.** Any width/height that differs across tiers is a token;
   never hardcode the literal in a component. JS mirrors live in `src/responsive.ts` only.
2. **Panels declare a slot, not a layout.** A new panel picks one of the five slots and renders its
   content; it must not position itself against the viewport. `LayoutShell` owns placement; CSS owns
   dimensions.
3. **Input-aware, not width-aware, for affordances.** Hover/right-click behaviors must have a
   tap/long-press equivalent gated on `usePointerKind()` / `@media (hover)`.
4. **Sheets stay in the design language.** Square, grayscale, one shadow (overlay only), thin scroll,
   safe-area padded. No rounded corners, no hue.
5. **Density degrades by stacking, not by hiding.** Shrinking the screen may stack rows (deaths) or
   defer detail behind a tap (tooltips → sheet); it must not drop data. Relocating *chrome* (the FAQ
   bar into the `⋯` sheet) is allowed.
6. **Touch targets ≥ `--touch-target` (44px)** on coarse pointers, via invisible hit expansion where
   the visual must stay dense (timeline markers, death skulls, ability icons).
7. Every hard stance in DESIGN.md (sharp, grayscale chrome, color = data, no pills, real icons +
   tooltips) holds unchanged at every tier.

---

## 9. Milestones & acceptance criteria

Sequenced so each milestone is independently shippable and verifiable (typecheck + web build +
Playwright screenshots). Test widths: **390** (phone), **820** (tablet), **1440** (desktop); overflow
floor **320**.

### M0: Substrate: tokens, hooks, viewport
- Tokens (§1.1) with desktop values; literals (`244px` rail, `50/40px` bars) tokenized. `100dvh`
  shell + `viewport-fit=cover` (§1.2). `src/responsive.ts` with `useBreakpoint` / `usePointerKind` /
  `TL_LABEL_W`. **No phone token overrides yet** (the 108px label and `--bottomnav-h` land with the
  milestones that consume them, so every intermediate state is coherent).
- **Accept:** desktop screenshot pixel-identical to the branch base; typecheck + build green.

### M1: LayoutShell + SectionNav + Sheet
- The three primitives; `EncounterView` and Overview assemble via slots. Phone gets the bottom tab
  bar (`--bottomnav-h` override lands here), the selector chip + rail sheet, and the death drawer as
  a bottom sheet. Tablet gets the selector chip + left-sheet rail.
- **Accept:** at 390px, sections switch via the bottom bar; roster/pulls open as a sheet and close on
  selection; a death opens as a bottom sheet; content clears the bottom nav (incl. iOS safe area).
  At 1440px, nothing changed.

### M2: Filter slot responsive
- Collapsed summary bar on tablet/phone; category tabs scroll on the bar; ability toggles inline on
  a second bar row (by-player) or inside the sheet (by-pull); batch action bar (§4.4);
  `--tl-axis-top` measures the summary bar.
- **Accept:** at 390px the filter bar's toggles / isolate / show-only work (inline or via the
  sheet); the timeline ruler pins correctly under it.

### M3: Timeline touch rework
- `usePinchPan` (pinch incl. from 1×, drag-pan, resize/rotation re-clamp), tap-to-inspect via the
  shared spell card, long-press context sheet, selection mode, hit expansion (casts + skulls),
  `TL_LABEL_W` wiring + the 108px phone override, zoom button cluster on coarse pointers.
- **Accept:** emulated coarse pointer at 390px: pinch zooms about the midpoint, drag pans, rotation
  never strands the pan, tap opens the cast sheet, long-press opens filter ops, selection mode
  toggles by tap and applies from the summary bar; vertical drag still scrolls; axis + boss row stay
  pinned; `±` buttons zoom without pinch.

### M4: Chrome & list polish
- Compact top bar with `⋯` sheet (Guild/Recents/report form/FAQ); FAQ footer hidden on phone; deaths
  two-line rows; kicks `minmax` fix; Overview + banner pass at 320px; tablet seg overflow-scroll;
  coarse-pointer row heights (rail, deaths, recents).
- **Accept:** clean at 390 / 820 / 1440; **no horizontal page overflow at any width ≥ 320px**; no
  console errors; interactions < 100ms.

### M5: Docs & rule enforcement
- Rewrite `DESIGN.md` §8 to point here; add §8's rules to `.claude/rules/frontend.md`.
- **Accept:** DESIGN.md no longer says "not mobile-optimized"; the frontend rule references the slot
  contract and input-capability rule.

---

## 10. Risks & open questions

- **Timeline density on a 390px screen.** A 20-player by-pull view is a lot of rows even zoomed.
  Accepted per "full parity" (scroll + zoom); if it proves unusable we revisit a phone-only "focus one
  role" default. Flagged, not pre-solved.
- **Pinch reliability across Android browsers / iOS Safari.** Mitigated by the always-present `±`
  cluster on coarse pointers (§5.4). Validate on real Chrome-Android and iOS Safari in M3.
- **Long-press vs. iOS text-selection callout.** Needs `user-select: none` + `-webkit-touch-callout:
  none` on markers/icons; verify desktop text selection elsewhere is unaffected.
- **Wowhead `power.js`** is loaded globally in `index.html` and may attach its own hover handlers on
  touch; if it interferes with tap-to-inspect, scope or drop it on coarse pointers (our tooltips are
  server-proxied and do not need it).
- **On-screen keyboard vs. sheets.** The report form inside the `⋯` sheet relies on `dvh` tracking
  the visual viewport; older engines may cover the input. Acceptable; revisit with `visualViewport`
  only if it bites.
- **`overscroll-behavior`** on sheets and the bottom nav (pull-to-refresh hijack on Android): set
  `overscroll-behavior: contain` on sheet scrollers; verify.

## 11. DESIGN.md §8 replacement (proposed copy)

> **## 8. Responsive behavior**
> The UI adapts across three tiers (phone `<640`, tablet `640–1023`, desktop `≥1024`) and two input
> classes (fine / coarse pointer). Layout topology is owned by `LayoutShell` via five slots (nav,
> rail, content, filter, inspector); components declare a slot, never a viewport position. Affordances
> are input-aware: hover tooltips and right-click menus have tap-to-inspect / long-press equivalents.
> **See `docs/RESPONSIVE.md` for the full system.** Desktop / second-monitor remains the primary
> raid-night surface; phone has full parity via native-app patterns (bottom nav, sheets).
