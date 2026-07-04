# raid-analyst: Player Summary Page Spec

**Status:** DRAFT (2026-07-03), awaiting owner review before build. · **Owner:** Wilson
**Parent:** `docs/SPEC.md` (§1 vision, §4 M4 adjacency, §9 UI). **Source request:**
`comments/comments.md` #46:

> [Fable] We should add a Player Summary page, one that looks like how Warcraftlogs and Wowhead
> works. Like this.

`[ASSUMPTION]` marks a default we will run with unless you change it. `[CONFIRM]` marks a decision
to settle before or during build. `[VERIFY]` marks a data detail to confirm against the live API at
build time (never sourced from model memory: CLAUDE.md rule).

**`[CONFIRM]` The "Like this" reference image never landed in `comments/` (no image is attached to
#46).** This spec proposes a concrete design in its place, modeled on the WCL report-side player
summary pane (per-player breakdown within one report) rather than the wcl character/rankings page,
because rankings and parses are explicitly out of scope (parent §1: troubleshooting, not ranking).
If the missing screenshot showed something else, say so and this spec gets revised before build.

---

## 0. Where this sits in the roadmap

The parent's remaining milestone is **M4 "Tables & events"** (WCL-parity tables + raw events with
rich filtering). A Player Summary is not general slicing; it is a curated, opinionated rollup of
what we already compute (cooldowns, deaths, damage taken, kicks, consumables) pivoted onto one
player. It reuses M0-M3 data end to end and needs **no new WCL query types**, so it ships as its
own feature spec (call it **M4.0**) without blocking or waiting on the M4 tables work.

---

## 1. Goal & scope

One page that answers, for a single raider across the whole report: **"How did this player's night
go?"** Today that answer is smeared across five views (By player, By pull, Deaths, Damage taken,
Kicks), each of which must be re-filtered to the player by hand. The summary page is the join.

Questions it answers at a glance:

1. **Attendance & survival:** how many pulls were they in, how many did they survive, when and to
   what did they die, and how many deaths were no-fault?
2. **Cooldown discipline:** for each tracked ability in their kit, how often was it cast per pull,
   and how much of the pull time was it sitting ready? (explainable usage math, §5)
3. **Consumable discipline:** health potions / healthstones / power potions per pull.
4. **Mechanic exposure:** which tracked mechanics hit them most, and total damage taken per pull.
5. **Kicks:** interrupt casts contributed (and, on encounters with a kick view, their share).

**In scope:**
- A report-level **Player Summary page** (peer of Overview, not a section inside EncounterView),
  one player at a time, with a per-encounter breakdown and a report-wide header rollup.
- Entry points: player rows/names across the app (roster sidebar, death rows) plus a players menu
  on the Overview page. Deep link `/<code>/player/<actorId>` (#52 pattern).
- A new composing endpoint `GET /api/reports/:code/players/:actorId/summary` built entirely from
  already-cached raw responses.

**Out of scope (explicitly):**
- Rankings, parses, ilvl/gear, talents. Public client-credentials logs do not reliably carry
  `combatantInfo` (verified empty on both Midnight probes; see hero-talent notes in memory), and
  parent §1 rules out ranking tools.
- Cross-report history ("this player over the season"). The store is per-report; recents/guilds
  give navigation, not aggregation. Future follow-up if wanted.
- Editing/curation. Read-only analysis.

---

## 2. User journey

1. Load a report, land on Overview (#18).
2. Click a player anywhere a player is named (roster row context, death row, Overview players
   menu) → Player Summary for that player.
3. Header: spec icon + class-colored name, "Healer · Mistweaver Monk", report-wide tiles
   (pulls attended, deaths, no-fault share, avg CD readiness, pots used).
4. Below, one panel per encounter the player attended (mirrors Overview's per-boss panels):
   attendance line, kit usage table (per tracked ability: casts, casts/pull, readiness %),
   deaths list (time, killing blow, no-fault badge; click → the existing DeathDrawer),
   damage-taken top mechanics, consumables count.
5. Click-through affordances: encounter panel header → that encounter's By player view with this
   player preselected; a death → DeathDrawer; an ability row → By player view filtered to it.
6. Player switcher in the page header (same roster ordering as the sidebar) to hop players
   without leaving the page.

---

## 3. Data sources

**No new WCL queries.** Everything composes from queries the server already issues and caches per
encounter, keyed by `(query, variables)` in SQLite:

| Need | Source (existing) |
|---|---|
| Roster, roles, specs, encounters | `REPORT_QUERY` + `playerDetails` (`getReportMeta`) |
| Casts per player per pull | `EVENTS_QUERY` via `services/cooldowns.ts` |
| Boss casts / phases / durations | cooldown timeline payload (`bossUses`, `phases`) |
| Deaths + killing blows + no-fault | `DEATHS_TABLE_QUERY` via `services/deaths.ts` |
| Damage taken totals + per-mechanic | `DAMAGE_TAKEN_TABLE_QUERY` via `services/damageTaken.ts` |
| Ability kit + cooldownSec + categories | `GET /api/abilities` taxonomy (seed + WCL masterData) |

Cost note: a summary for a player who attended N encounters touches the same cached raw responses
the per-encounter views already fetched. Cold-cache worst case equals opening each encounter once;
warm case is zero WCL points. `?fresh=1` is not offered on the summary `[ASSUMPTION]` (it is a
rollup of immutable finished-report data; live-night users refresh per encounter).

---

## 4. Domain model (additions to `packages/core/src/types.ts`)

```ts
/** Report-wide summary for one actor. */
export interface PlayerSummary {
  actorId: number;
  name: string;
  class: string;              // WCL token, no spaces
  spec?: string;
  heroSpec?: string;
  role?: Role;
  totals: PlayerSummaryTotals;             // report-wide rollup
  encounters: PlayerEncounterSummary[];    // one per encounter attended
}

export interface PlayerSummaryTotals {
  pullsAttended: number;
  pullsTotal: number;         // pulls in encounters they attended at least once
  deaths: number;
  noFaultDeaths: number;
  timeAliveMs: number;        // sum of min(deathTime, pullDuration) across attended pulls
  timeTotalMs: number;        // sum of attended pull durations
  consumables: ConsumableCounts;
  kicks: number;
}

export interface PlayerEncounterSummary {
  encounterID: number;
  encounterName: string;
  difficulty?: number;
  pullsAttended: number;
  pullsTotal: number;
  kills: number;
  deaths: PlayerDeathBrief[];         // time, pull, killing blow id/name/icon, verdict
  kit: KitUsage[];                    // per tracked ability actually in their kit
  damageTaken: MechanicTaken[];       // top mechanics by total, descending
  consumables: ConsumableCounts;
  kicks: number;
}

export interface KitUsage {
  abilityId: number;
  abilityName: string;
  icon?: string;
  category: AbilityCategory;
  lane: LaneKind;
  casts: number;
  castsPerPull: number;               // casts / pullsAttended
  cooldownSec?: number;               // from taxonomy; absent => readiness omitted
  readinessPct?: number;              // §5; absent when cooldownSec unknown
  medianFirstCastMs?: number;         // consistency signal across pulls
}

export interface MechanicTaken {
  abilityId: number;
  abilityName: string;
  icon?: string;
  total: number;
  hits: number;
}

export interface ConsumableCounts {
  healthPotions: number;   // canonical folded id (#30)
  healthstones: number;
  powerPotions: number;
  manaPotions: number;
}

export interface PlayerDeathBrief {
  pullId: number;
  pullNumber: number;
  offsetMs: number;
  killingBlowId?: number;
  killingBlowName?: string;
  killingBlowIcon?: string;
  noFault: boolean;
}
```

---

## 5. Metric definitions (the linchpin: explainable, never a black box)

Same ethos as M2 preventability: every number has a stated formula, degrades to "not shown"
rather than guessing, and takes cooldown durations **only** from `AbilityDef.cooldownSec`
(taxonomy), never model memory.

**Readiness % (cooldown discipline).** For one ability in one pull:

```
possible(pull) = 1 + floor(max(0, pullDurationMs/1000 - cooldownSec) / cooldownSec)
readiness      = min(1, casts / possible)   aggregated as  sum(casts) / sum(possible)
```

- It is an **estimate** and the UI labels it as one (tooltip spells out the formula). It ignores
  charges, cooldown reduction, and encounter-forced downtime `[ASSUMPTION]`.
- Only computed when `cooldownSec` is present and `cooldownSec <= pullDuration` for at least one
  attended pull; otherwise the cell renders "·" (no fabricated precision).
- Short-pull guard: pulls shorter than `cooldownSec` contribute `possible = 1` only if the ability
  was actually cast in them, else they are excluded from the denominator `[CONFIRM]` (alternative:
  always count 1 possible per pull, which punishes 30-second resets).

**No-fault deaths** reuse the M2/#47 curated verdict exactly as the Deaths view shows it: the
badge appears only for curated no-fault deaths; every other verdict is not surfaced here (the
fault-likelihood trim from #47 applies to this page too).

**Kicks** = casts whose taxonomy category is `interrupt`, counted from the same cooldown payload.

**Consumables** = casts of the canonical folded consumable ids (#30 fold): variants resolve to
their canonical id server-side already, so counting is a filter on `category === 'consumable'`.

**Time alive** uses the pull's death list (a player's first death that pull); resurrections mid
pull are ignored for v1 `[ASSUMPTION]` (WCL resurrect events exist but we do not fetch them;
"alive %" is labeled "until first death").

---

## 6. Server & core changes

- `packages/core/src/summary.ts`: pure `buildPlayerSummary(meta, perEncounterInputs) →
  PlayerSummary`. Inputs are the already-normalized per-encounter payloads (cooldown timeline,
  death list, damage-taken table rollup), so the builder is testable without WCL.
- `apps/server/src/services/summary.ts`: orchestrates per attended encounter, reusing
  `getCooldownTimeline` / `getDeaths` / damage-taken mechanics services (all cache-backed).
  Skips encounters where the player never appears.
- Route: `GET /api/reports/:code/players/:actorId/summary` in `index.ts`.
- No DB migration. No new WCL query strings. `[VERIFY]` at build time that the damage-taken table
  rollup exposes per-victim totals in the shape §4 needs (M3 found the table is keyed by victim
  with nested `abilities[]`, which is exactly this pivot).

---

## 7. Endpoints

- `GET /api/reports/:code/players/:actorId/summary` → `PlayerSummary` (§4). 404 when the actor id
  is not in the report roster. No `fresh` param (§3).

---

## 8. UI / UX (DESIGN.md-compliant: read it before building)

- **Page, not section:** a third top-level report page alongside Overview and EncounterView in
  `App.tsx`. Breadcrumb "‹ Overview". Deep link `/<code>/player/<actorId>` wired through the #52
  `parseReportPath`/pushState mechanism.
- **Header band:** spec icon (existing `playerIconSlug`), class-colored name (the only color on
  the page besides icons and the no-fault/death accents, per the grayscale-chrome rule),
  "Role · Spec Class" sub-copy, then a row of stat tiles (pulls, deaths, no-fault, alive %,
  pots). Tiles are square, elevation-token surfaces, no arbitrary color.
- **Encounter panels:** reuse the Overview collapsible-panel pattern (boss icon, difficulty,
  pull counts). Inside: the kit-usage table (icon + name + casts + casts/pull + readiness bar),
  deaths as compact rows with skull marker and time (click → DeathDrawer), top damage-taken
  mechanics as icon+total rows, consumables line.
- **Tables are dense and neutral:** monospace-aligned numeric columns, no pills; readiness renders
  as a thin grayscale bar with the % printed beside it (color is not used to grade it)
  `[ASSUMPTION]`. Spell icons get the shared interactive Wowhead tooltip (#14 pattern).
- **Responsive:** panels declare slots per `docs/RESPONSIVE.md`; tables degrade by stacking
  columns (never dropping data); touch targets via `--touch-target` hit expansion; the player
  switcher uses the `Sheet` primitive on touch tiers.
- **Interaction budget <100ms:** the payload is one JSON fetch; panels render collapsed except
  the first `[ASSUMPTION]`.

---

## 9. Build sequence (atomic commits)

1. **core:** types (§4) + `summary.ts` builder + readiness math, with fixture-free unit
   assertions on the formula edge cases (short pulls, missing cooldownSec).
2. **server:** `services/summary.ts` + route; verify on `tHWrbwRdF68JxNLG` (37 pulls, 722
   deaths) and `GKbAR2kapTnCJrV6` against hand-checked counts for one player each.
3. **web:** page shell + routing + header band (deep link, breadcrumb, player switcher).
4. **web:** encounter panels (kit table, deaths, damage taken, consumables) + click-throughs.
5. **web:** responsive + tooltip pass, Playwright verification at 390/820/1440, 0 console errors.

---

## 10. Acceptance criteria

- [ ] Clicking a player name (roster, death row, Overview players menu) opens their summary; back
      returns to the prior view; `/<code>/player/<actorId>` deep-links cold.
- [ ] Header tiles match hand-computed values for one player on the test report (pulls attended,
      deaths, no-fault count, alive %).
- [ ] Kit table lists exactly the abilities the player cast plus their tracked kit (taxonomy
      overlay rules, including `excludeSpecs`/`specCategory`/hero-spec gates), with readiness
      shown only where `cooldownSec` exists and the tooltip states the formula.
- [ ] Deaths rows open the existing DeathDrawer with the correct death.
- [ ] Damage-taken mechanics ranked by total, per-encounter, matching the M3 table rollup.
- [ ] Consumable counts match the folded canonical-id casts (#30) for that player.
- [ ] Warm-cache summary issues zero WCL requests (server log clean); cold cache issues only the
      per-encounter queries the individual views would have issued.
- [ ] typecheck + web build pass; Playwright pass at 3 tiers with 0 console errors; grayscale
      chrome (color only in icons, class name, death/no-fault accents).

---

## 11. Decisions

- `[DECIDED]` (this spec) Report-scoped, per-encounter breakdown; no cross-report aggregation.
- `[DECIDED]` (this spec) No rankings/parses/gear/talents; troubleshooting only (parent §1).
- `[CONFIRM]` The missing #46 reference image (top of doc): does the proposed layout match what
  you had in mind?
- `[CONFIRM]` Readiness denominator treatment of short pulls (§5).
- `[CONFIRM]` Entry affordances: is click-on-name everywhere right, or should roster clicks keep
  their current select behavior with summary behind a context-menu item instead?
