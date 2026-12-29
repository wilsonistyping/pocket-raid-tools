# Pocket Raid Tools (PRT): Player Summary Page Spec

**Status:** READY TO BUILD (rev 2, 2026-07-03: reference image received, §1a reconciliation
added, open decisions settled). · **Owner:** Wilson
**Parent:** `docs/SPEC.md` (§1 vision, §4 M4 adjacency, §9 UI). **Source request:**
`comments/comments.md` #46:

> [Fable] We should add a Player Summary page, one that looks like how Warcraftlogs and Wowhead
> works. Like this.

`[ASSUMPTION]` marks a default we will run with unless you change it. `[CONFIRM]` marks a decision
to settle before or during build. `[VERIFY]` marks a data detail to confirm against the live API at
build time (never sourced from model memory: CLAUDE.md rule).

**`[RESOLVED 2026-07-03]` The reference image landed** (chat attachment; drop a copy into
`comments/` as `image-46.png` when convenient). It is the **WCL fight-scoped player Summary tab**
(Analyze → Tables → Summary with one player selected), showing top to bottom:

1. a per-second line chart (Damage Done / Damage Taken / Healing Done / Healing Received) with an
   "Ignore Events After Player Deaths" toggle,
2. a **Stats** row (Intellect, Stamina, Crit, Haste, Mastery, Versatility, Avoidance, Leech, Speed),
3. a **Talents** panel: full class + spec trees plus the hero-talent subtree, with Export/Edit,
4. a **Gear** table (ilvl, slot, item name, gems/enchants) with an overall Item Level and
   "Export to SimC".

§1a reconciles that reference with the report-scoped rollup this spec originally proposed: the
loadout sections (stats/gear/talents) are **feasible** — a 2026-07-03 API probe on both test
reports confirmed `combatantInfo` events carry the full stat block, 18 gear items (id, ilvl, icon,
enchants, gems), and the raw `talentTree` — and are added to scope; the per-second chart and a
faithful talent-tree render are deferred with stated reasons.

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
go?"** Today that answer is smeared across four views (By player, By pull, Deaths, Damage taken),
each of which must be re-filtered to the player by hand. The summary page is the join.

Questions it answers at a glance:

1. **Attendance & survival:** how many pulls were they in, how many did they survive, when and to
   what did they die, and how many deaths were no-fault?
2. **Cooldown discipline:** for each tracked ability in their kit, how often was it cast per pull,
   and how much of the pull time was it sitting ready? (explainable usage math, §5)
3. **Consumable discipline:** health potions / healthstones / power potions per pull.
4. **Mechanic exposure:** which tracked mechanics hit them most, and total damage taken per pull.
5. **Kicks:** interrupt casts contributed.

**In scope:**
- A report-level **Player Summary page** (peer of Overview, not a section inside EncounterView),
  one player at a time, with a per-encounter breakdown and a report-wide header rollup.
- Entry points: player rows/names across the app (roster sidebar, death rows) plus a players menu
  on the Overview page. Deep link `/<code>/player/<actorId>` (#52 pattern).
- A new composing endpoint `GET /api/reports/:code/players/:actorId/summary` built entirely from
  already-cached raw responses.

### 1a. Reconciling the WCL reference image (added 2026-07-03)

The reference is fight-scoped (one pull); this page stays **report-scoped** (§1 goal: "how did the
night go"), so the WCL sections map on as follows. Data feasibility was probed live on both test
reports (`tHWrbwRdF68JxNLG`, `GKbAR2kapTnCJrV6`) — the old "combatantInfo is empty" note was wrong
in scope: only the WCL-processed `talents` name-array is empty; `gear`, the stat block, and the raw
`talentTree` node list are fully populated via `events(dataType: CombatantInfo)`.

| WCL section | Here | Status |
|---|---|---|
| Stats row | Header-adjacent **Stats** row, snapshot from the player's latest attended pull | **In scope** |
| Gear table | **Gear** panel: ilvl, slot, icon, item name via Wowhead tooltip, enchant/gem markers, overall avg ilvl | **In scope** |
| Talents panel | **Shipped (2026-07-03 follow-up):** WCL `talentTree` node/entry ids joined against **Raidbots talents.json** (versioned community dataset; live probe matched 78/79 nodes, 80/81 entries) → class/hero/spec panes with dataset positions, edges, rank badges; picked nodes in color, unpicked dimmed grayscale. `core/talents.ts` (pure join) + `server/services/talents.ts` (24h-TTL cached fetch, best-effort: band omitted on any miss) + `web/TalentTrees.tsx`. | **In** |
| Per-second chart | Deferred: needs one `graph` query per pull per player (new query type, N-per-page WCL cost) and duplicates what the cooldown/damage-taken timelines already show | **Deferred** `[DECIDED]` |
| Export to SimC / Edit | Out of scope (ranking/theorycraft tooling, parent §1) | Out |

Loadout snapshot semantics: gear/stats come from the **latest attended pull's** combatantinfo
event, labeled "Snapshot · Pull N" `[ASSUMPTION]` (gear rarely changes mid-night; per-pull diffs
are a non-goal for v1).

**Out of scope (explicitly):**
- Rankings, parses, talent-tree rendering (see §1a), SimC export. Parent §1 rules out ranking
  tools.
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

**One new WCL query type** (CombatantInfo events, for the §1a loadout sections); everything else
composes from queries the server already issues and caches per encounter, keyed by
`(query, variables)` in SQLite:

| Need | Source (existing) |
|---|---|
| Roster, roles, specs, encounters | `REPORT_QUERY` + `playerDetails` (`getReportMeta`) |
| Casts per player per pull | `EVENTS_QUERY` via `services/cooldowns.ts` |
| Boss casts / phases / durations | cooldown timeline payload (`bossUses`, `phases`) |
| Deaths + killing blows + no-fault | `DEATHS_TABLE_QUERY` via `services/deaths.ts` |
| Damage taken totals + per-mechanic | `DAMAGE_TAKEN_TABLE_QUERY` via `services/damageTaken.ts` |
| Ability kit + cooldownSec + categories | `GET /api/abilities` taxonomy (seed + WCL masterData) |
| Gear + stat block (§1a) | **NEW** `COMBATANT_INFO_QUERY`: `events(dataType: CombatantInfo, fightIDs: [...])`, one query per attended encounter, cached like every other raw response. Probed 2026-07-03: `gear[]` has id/quality/icon/itemLevel/permanentEnchant/gems/bonusIDs/setID; stat fields are flat on the event (`intellect`, `stamina`, `critSpell`, `hasteSpell`, `mastery`, `versatilityDamageDone`, `leech`, `avoidance`, `speed`). `[VERIFY]` per-class stat variants (melee vs spell crit/haste; str/agi vs int) at build time. |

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
  loadout?: PlayerLoadout;                 // §1a snapshot; absent when no combatantinfo event
  encounters: PlayerEncounterSummary[];    // one per encounter attended
}

/** Gear + stats snapshot from the latest attended pull's combatantinfo event (§1a). */
export interface PlayerLoadout {
  pullNumber: number;          // which pull the snapshot came from
  encounterID: number;
  avgItemLevel: number;        // mean of equipped ilvls, shirt/tabard (ilvl<=1) excluded
  stats: PlayerStatBlock;
  gear: PlayerGearItem[];      // equipped order as WCL sends it
}

export interface PlayerStatBlock {
  // flat combatantinfo fields, class-appropriate variant picked server-side [VERIFY]
  primary: number;             // int / agi / str per class-spec
  primaryLabel: 'Intellect' | 'Agility' | 'Strength';
  stamina: number;
  crit: number;
  haste: number;
  mastery: number;
  versatility: number;
  leech: number;
  avoidance: number;
  speed: number;
}

export interface PlayerGearItem {
  id: number;                  // 0 => empty slot (skip)
  slot: number;                // WCL gear array index; label map client-side
  itemLevel: number;
  quality?: number;
  icon?: string;               // WCL icon slug
  enchantId?: number;          // permanentEnchant
  gemIds?: number[];
  bonusIds?: number[];         // needed for exact Wowhead tooltip variant
  setId?: number;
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
- Short-pull guard `[DECIDED 2026-07-03, default adopted]`: pulls shorter than `cooldownSec`
  count toward the denominator only if the ability was actually cast in them. In plain terms: if a
  pull lasted 25 seconds and the ability has a 3-minute cooldown, not pressing it there is not a
  missed use, so that pull does not lower the readiness score; pressing it there still counts as a
  use. The alternative (every pull always counts as one possible use) would make readiness look
  bad on nights with many quick resets.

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
- `apps/server/src/wcl/queries.ts`: NEW `COMBATANT_INFO_QUERY` (events, dataType CombatantInfo,
  fightIDs for the encounter's pulls); `services/summary.ts` picks the player's latest event and
  maps it to `PlayerLoadout` (§4), choosing the class-appropriate primary stat and crit/haste
  variants `[VERIFY]`.
- No DB migration. `[VERIFY]` at build time that the damage-taken table
  rollup exposes per-victim totals in the shape §4 needs (M3 found the table is keyed by victim
  with nested `abilities[]`, which is exactly this pivot).

---

## 7. Endpoints

- `GET /api/reports/:code/players/:actorId/summary` → `PlayerSummary` (§4). 404 when the actor id
  is not in the report roster. No `fresh` param (§3).
- The player page requests `?loadout=1` for `PlayerLoadoutSummary`. It keeps the same identity,
  role and optional loadout, and skips encounter analysis and totals.

---

## 8. UI / UX (DESIGN.md-compliant: read it before building)

- **Page, not section:** a third top-level report page alongside Overview and EncounterView in
  `App.tsx`. Breadcrumb "‹ Overview". Deep link `/<code>/player/<actorId>` wired through the #52
  `parseReportPath`/pushState mechanism.
- **Header band:** spec icon (existing `playerIconSlug`), class-colored name (the only color on
  the page besides icons and the no-fault/death accents, per the grayscale-chrome rule),
  "Role · Spec Class" sub-copy, then a row of stat tiles (pulls, deaths, no-fault, alive %,
  pots). Tiles are square, elevation-token surfaces, no arbitrary color.
- **Stats + Gear band (§1a):** directly under the header, mirroring the WCL reference order.
  Stats render as the same dense single-row strip WCL uses (label: value pairs, grayscale). Gear
  is a dense table: ilvl (monospace), slot label, square icon + item name with the shared Wowhead
  tooltip (item id + bonusIDs so the tooltip shows the exact variant; the tooltip also supplies
  the name text `[VERIFY]` Wowhead item-name fetch via the existing tooltip pattern), enchant/gem
  presence as icon markers with tooltips — no green/purple text, quality shows through the icon
  border only `[ASSUMPTION]` (grayscale-chrome rule; WCL's colored names violate it). Header of
  the band shows "Item Level NNN · Snapshot Pull N".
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
2. **server:** `COMBATANT_INFO_QUERY` + `services/summary.ts` + route; verify on
   `tHWrbwRdF68JxNLG` (37 pulls, 722 deaths) and `GKbAR2kapTnCJrV6` against hand-checked counts
   for one player each, including the loadout snapshot.
3. **web:** page shell + routing + header band (deep link, breadcrumb, player switcher).
4. **web:** stats + gear band (§1a).
5. **web:** encounter panels (kit table, deaths, damage taken, consumables) + click-throughs.
6. **web:** responsive + tooltip pass, Playwright verification at 390/820/1440, 0 console errors.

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
- [ ] Stats + gear band matches the WCL site's Summary tab for the same player at the snapshot
      pull (spot-check ilvl, primary stat, 3 items with enchants/gems).
- [ ] Warm-cache summary issues zero WCL requests (server log clean); cold cache issues only the
      per-encounter queries the individual views would have issued.
- [ ] typecheck + web build pass; Playwright pass at 3 tiers with 0 console errors; grayscale
      chrome (color only in icons, class name, death/no-fault accents).

---

## 11. Decisions

- `[DECIDED]` (this spec) Report-scoped, per-encounter breakdown; no cross-report aggregation.
- `[DECIDED]` (this spec) No rankings/parses; troubleshooting only (parent §1).
- `[DECIDED 2026-07-03]` Reference image received (WCL fight-scoped Summary tab): stats + gear
  added to scope (§1a); per-second chart and SimC export stay out; talent-tree render deferred.
- `[DECIDED 2026-07-03]` Readiness short-pull treatment: exclude-unless-cast (§5, default adopted
  after plain-language review).
- `[DECIDED 2026-07-03]` Entry affordances: click-through everywhere — player names link to the
  summary; roster keeps its select behavior via the existing row mechanics.
- `[DECIDED 2026-07-03]` Talents section (§1a): shipped same day on owner request, via the
  Raidbots talents.json dataset (see the §1a table row for the implementation shape).
- Acceptance addition for §1a: gear/stat values on the page match the WCL site's Summary tab for
  the same player and the snapshot pull.
