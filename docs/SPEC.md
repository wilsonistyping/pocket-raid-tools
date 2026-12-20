# Pocket Raid Tools (PRT) — Product & Technical Spec

**Status:** Draft v0.3 · **Last updated:** 2026-07-04 · **Owner:** Wilson

> A timeline-first, mobile-first tool built on Warcraft Logs data. Purpose-built to go beyond
> the stock WCL views for raid analysis, usable on a phone mid-raid instead of a second monitor.

This is a living document. **[ASSUMPTION]** records a default we'll run with unless changed.
M2+ are intentionally high-level here and each will get its **own full spec** before implementation.

---

## 1. Vision & goals

Warcraft Logs is the industry-standard data source, but its UI is general-purpose. PRT
treats WCL as a **data backend** and builds analytical views tailored to the questions a raid
analyst actually asks — starting with cooldown usage and expanding toward death attribution and
avoidable damage.

Two commitments define the product:

- **Timeline-first.** The timeline is the centerpiece and organizing idiom, not one view among
  many. New analytical questions should be answered by enriching or recomposing timelines
  (lanes, markers, overlays) before inventing a different presentation.
- **Mobile front and center.** The primary raid-night device is a **phone**: an analyst mid-raid
  glancing between pulls, without a second monitor. Phone is a first-class design target for every
  view (see `docs/RESPONSIVE.md`), not a degraded afterthought; desktop remains fully supported
  for deep post-raid review.

This is an **analyst / troubleshooting tool**, not a performance-ranking tool. The question is never
"how do I rank vs. others" — it's "**where is execution going wrong, and was it preventable?**"
(late/missing cooldowns, broken rotations, deaths — did they have a defensive up when they died?).

**Goals**
- Make per-pull and cross-pull analysis fast and legible (e.g. "across all pulls, when did each
  player press defensives / major cooldowns / utility?").
- Recompose WCL's primitives (summary, damage done/taken, healing, threat, buffs, debuffs, casts;
  table/timeline/event views; filtering by player/ability/source/type) into task-specific views.
- **Match the mental models players already have** by closely emulating familiar tools (Warcraft
  Logs, Lorrgs, Consistency) — see §9.
- Be **extensible** — easy to add a new view tailored to a new analytical task.
- Be usable **during** a raid (on a phone between pulls, or on a second monitor), not only in
  post-mortem.

**Non-goals**
- **No parse/ranking comparison.** Not "how am I performing relative to others." Analyst view only.
- **No general positional replay.** (Descoped, see §1.1. Fight-specific review windows are the one exception.)
- Not a public multi-tenant SaaS competitor to WCL. Single analyst / small team.
- Not a sub-second real-time streaming engine — but it **does** support in-progress (live) reports
  with refresh (see M0), for phone / second-monitor use during raid night.

### 1.1 Explicitly descoped: positional replay

WCL's replay overlays player positions on a boss map. Reconstructing this from the API's **sparse**
`x/y` event stamps (plus sourcing/aligning map images ourselves, and authoring "expected" positions
by hand) is high implementation overhead for limited analytical payoff. **Cut.** May revisit far in
the future if a low-effort path appears; not a planned milestone.

**Amended 2026-11-23: fight-specific review windows are in scope.** A probe of Mythic Ula'tek logs
found the `x/y` stamps are not sparse (7 to 10 samples per player per second), and a short window
on a blank scaled floor needs no map image and no authored positions. So a tool may plot one short,
server-chosen window of one pull to answer one assignment question. A whole-fight replay stays cut.
First use: `docs/SPEC-ULATEK-REVIEW.md`.

---

## 2. Persona & user journey

### Primary persona — "The Analyst-Officer"
An officer/analyst for a progression-focused raid team. Deep class and encounter knowledge. Reviews
logs after raid — and increasingly **during** raid on a phone or second monitor — to find *why* a pull failed
and *who* needs to change behavior. Fluent in WCL but frustrated clicking through its general-purpose
UI to answer the same few questions every night. Does **not** care about parse colors; cares about
execution: cooldown timing, rotation breaks, deaths, and preventability.

### Core user journey (M1 — cooldown review)
1. A pull/raid ends; the analyst has the WCL report code or link.
2. Paste into PRT → encounter list loads (pulls grouped by boss).
3. Pick the boss they're progressing → see every pull.
4. Select a healer from the roster → **across-pulls** view shows when they used raid CDs each pull;
   analyst spots a pull where a key CD was late/missing relative to a phase transition.
5. Switch to **by-pull** for the wipe → see the whole raid's defensive usage around the damage event.
6. *(M2)* Click a death marker → what killed them, and whether a defensive/external was available.
7. **Live use:** pull it up on a phone (or keep it on a second monitor); refresh between pulls to
   review the pull that just happened, immediately.

### Jobs to be done
1. *Cooldown review* — timing/consistency of defensives, majors, utility across pulls. **(M1)**
2. *Death review* — what killed a player; was it preventable (mechanic, defensive available-but-unused,
   no external, healer absent)? **(M2)**
3. *Avoidable damage* — who's eating avoidable mechanics, from what, how often. **(M3)**
4. *General slicing* — tables/timelines/events filtered for a specific question. **(M4)**

---

## 3. Product surface (information architecture)

```
Top bar:  brand · report-code/URL input · load · refresh (for live reports) · saved reports (later)
Context:  encounter selector (pulls grouped by boss) · difficulty · pull range
Left:     roster sidebar grouped by role (Tanks / Healers / DPS), class-colored, class icons
Main:     view tabs →
            1. Cooldowns   (M1 — built first)
            2. Deaths      (M2)
            3. Damage taken / Avoidable (M3)
            4. Tables / Events (M4)
Detail:   contextual right-rail / drawer (selected cast, death, player)
```

The roster sidebar + encounter selector are **shared chrome** across all views. A **refresh** control
re-fetches an in-progress report (cache bypass) so the tool stays current during a live raid.

---

## 4. Milestones

Each milestone is independently shippable. **M0 and M1 are fully specced below; M2–M4 are high-level
and will each get their own full spec before work begins.**

### M0 — Live WCL report ingestion  *(#1 PRIORITY — do this before anything else)*

**What:** Read **real** data from an actual Warcraft Logs report. This is the foundation; everything
else renders real data on top of it. **No fabricated/demo data in the product.**

**Scope**
- OAuth2 **client-credentials** against `/api/v2/client` (server-side; public reports).
- Accept a report **code or full URL**; extract the code.
- Fetch + normalize: **fights** (pulls, grouped by `encounterID`), **actors** (id→name/class),
  **roles** from `playerDetails` (tanks/healers/dps + spec), **phase transitions** from
  `fight.phaseTransitions`, and **deaths** from `Deaths` events.
- **Cache** every response in SQLite keyed by `(query,variables)`; immutable for finished reports.
- **Live/in-progress reports:** a refresh path bypasses cache so a still-uploading raid log updates.
- Surface clear errors: missing creds, report not found/private, rate-limited.

**Acceptance criteria** *(all met; M0 shipped and is the base of every view, see §15)*
- [x] With valid creds, loading a real public report code returns its encounters and pulls.
- [x] Actors resolve to name + class; players carry a role (tank/healer/dps) and spec.
- [x] Phase transitions and deaths are present on the normalized payload.
- [x] A second load of the same report is served from cache (no extra API points spent).
- [x] A `refresh` re-fetches an in-progress report and reflects new pulls.
- [x] No code path depends on fabricated data.

**Dependencies (needed from user):** a WCL API client `client_id`/`client_secret`
(warcraftlogs.com/api/clients) and at least one report code to validate against.

### M1 — Cross-pull cooldown timeline

**What:** For a chosen encounter, visualize when each player used tracked abilities
(defensive / major-DPS / utility / interrupt / movement) — across pulls — on **real data**.

**Why it needs care:** "when did each player press defensives/majors/utility across N pulls" has a
lot of visual latitude. We resolve that latitude by **closely emulating the reference tools** (WCL /
Lorrgs / Consistency) so it maps onto the mental model players already have (§9). We are *matching*,
not reinventing, the timeline metaphor.

**Two views**
- **Across pulls (per player):** rows = pulls, x = fight-time. Pick a player from the sidebar → their
  casts in every pull, aligned, to judge timing/consistency/late-or-missing usage. *(primary)*
- **By pull (per roster):** rows = players, x = fight-time, for one selected pull.

**Rendering (Lorrgs/Consistency style)**
- Each cast = a real **WoW ability icon** at its cast time, with a faint buff/duration bar behind it
  and a small `m:ss` label.
- Vertical **phase markers** (from real `phaseTransitions`); **death markers** (red line + skull,
  from real death events).
- Class-colored row/name labels; dense, scannable rows; boss-% color-coded by progress.
- Pull rows labeled: pull #, duration, boss %, phase (mirroring Consistency).

**Roster (Consistency style):** left sidebar grouped Tanks / Healers / DPS, class colors + class
icons; selecting a player drives the across-pulls view. Selected-player header shows that player's
tracked Offensive / Defensive / Utility ability icons (which double as filters).

**Filters:** lane (Defensive / Offensive / Utility) + per-category toggles; player; (later) ability.

**Ability taxonomy (see §7):** categories + icons come from current/live sources, **not** the
assistant's training memory. Ability names/icons for a given report come from WCL itself (always
current); category classification is seeded from versioned community datasets and validated.

**Acceptance criteria** *(all met; M1 is the shipped Pull and Player sections, see §15. The budget
was measured 2026-08-20 by `bench-raid.mjs`: a filter click costs ~17ms above the paint floor.)*
- [x] Loads a **real** encounter; "across pulls" shows a selected player's casts as icons at correct
      fight-relative times, across all pulls.
- [x] Buff/duration bars, real phase markers, and real death markers render where applicable.
- [x] Roster groups by role with class colors + class icons; selecting a player updates the view.
- [x] Selected-player header shows their tracked ability icons grouped Offensive/Defensive/Utility.
- [x] Lane/category filters hide/show casts live.
- [x] Visual treatment is recognizably faithful to the reference tools.
- [x] p95 interaction (filter toggle, player switch) **< 100ms** on a 30-pull encounter.

### M2 — Death analysis  *(high-level — needs its own full spec)*
Reconstruct each death: killing blow, pre-death damage sequence, overkill, active defensives/absorbs,
and an **explainable** preventability heuristic (took avoidable mechanic, defensive available-but-
unused, no external, etc.). → **Elaborate into a dedicated spec before building.**

### M3 — Damage taken & avoidable  *(high-level — needs its own full spec)*
Damage-taken breakdown by source/ability; flag **avoidable** damage via a curated, editable,
per-encounter rule set (no API flag exists). → **Dedicated spec before building.**

### M4 — Tables & events  *(high-level — needs its own full spec)*
WCL-parity tables (DamageDone, Healing, Casts, Buffs, Debuffs, Threat) + raw event view, with rich
filtering, composed into our chrome. → **Dedicated spec before building.**

### M5 — Mythic+ dungeon analysis  *(spec: `docs/SPEC-MPLUS.md`)*
The cooldown-timeline idiom applied to keystone runs: one run segmented by its real trash packs and
bosses (WCL `dungeonPulls`), boss segments as green marquee bands with expandable enemy ability
rows, key level / affixes / timed-or-depleted identity throughout. Scope locked 2026-07-09
(cooldown timing, single-run deep dive, any log); see the dedicated spec.

### M6 — Keystone Compare  *(spec: `docs/SPEC-MPLUS-COMPARE.md`)* — **BUILT v1 (2026-07-18)**
Warcraft Logs × Lorrgs for keystones: pick a dungeon in the current M+ pool and a class/spec and see
how the top-ranked players of that spec spend their cooldowns across whole runs, aligned at run start,
with a runs→pulls segment-focus rail, a taxonomy-eligible kit filter, an anchor-your-own-run pin, and
drill-in to the built single-run view (M5). Server owns an auto-curated, quota-bounded ranking scan;
the web board reuses the M5 timeline substrate. **BUILT with a recorded performance exception:** on
the default board (n=10) segment focus meets the < 100ms budget but the lane filter straddles it, and
the maximum board (n=25, still a supported route) clearly exceeds it — a shared `Timeline` cost
tracked as an open follow-up (SPEC-MPLUS-COMPARE §8, §11).

---

## 5. Data sources & WCL API mapping

**Decision: WCL v2 API, live-first, real data only.** The ingestion layer is abstracted, but there is
no fabricated-data product path. (A minimal synthetic fixture may exist **solely** for offline
component/rendering tests; it is non-authoritative and never shown as real analysis.)

**Auth:** OAuth2 **client-credentials** → `/api/v2/client`. Secret stays server-side (mandates the
backend proxy). **Public reports only** for now; `/api/v2/user` (private/guild) left as future option.

**Rate limit:** 3,600 points/hour (cost scales with data volume). Mitigation: finished report data is
**immutable** → cache by `(query,variables)` in SQLite; in-progress reports use a refresh/bypass.
Per-feature budget kept low via server-side `filterExpression` (e.g. `ability.id in (...)` for casts).

**Key queries**
| Need | Query | Notes |
|---|---|---|
| Pulls | `report.fights { id encounterID name kill fightPercentage startTime endTime difficulty friendlyPlayers phaseTransitions { id startTime } }` | group by `encounterID` |
| Actors/roles | `report.masterData.actors` + `report.playerDetails` | class via `subType`; roles via playerDetails tanks/healers/dps + spec |
| Casts (M1) | `report.events(dataType: Casts, hostilityType: Friendlies, fightIDs:[..], filterExpression)` | `data` is JSON; paginate via `nextPageTimestamp` |
| Deaths (M2) | `report.table(dataType: Deaths)` + `events(dataType: DamageTaken)` | reconstruct pre-death window |
| Ability meta | `gameData.ability` / `masterData` icons & names | **current** names/icons — don't rely on training memory |

**Not in the API (must curate):** ability tactical category (defensive/major/utility) and "avoidable"
classification. Curated from current sources into the seed-authoritative store (§7).

---

## 6. Domain data model

Normalized, source-agnostic. Implemented in `packages/core`.

- **AbilityDef** `{ id, name, category, class?, cooldownSec?, durationSec?, icon? }`.
- **Actor** `{ id, name, type, subType(class), petOwner? }` · **Role** `tank | healer | dps`.
- **Fight (pull)** `{ id, encounterID, name, kill, fightPercentage, startTime, endTime, difficulty, friendlyPlayers }`.
- **CooldownUse** `{ pullId, actorId, abilityId, abilityName, category, lane, offsetMs, durationMs?, icon? }`.
- **PlayerPullTimeline** `{ actorId, name, class?, role?, uses[], deaths?[] }`.
- **PhaseMarker** `{ name, offsetMs }`.
- **TimelinePull** `{ pullId, pullNumber, label, kill, fightPercentage, durationMs, phases[], players[] }`.
- **EncounterCooldownTimeline** `{ encounterID, encounterName, pulls[] }`.

---

## 7. Ability taxonomy strategy

The classification WCL doesn't provide is the linchpin of M1 — and it must stay **current**.

- **Don't trust training memory for live-patch specifics.** Ability **names/icons** for a report come
  from **WCL itself** (`masterData`/`gameData`), which is always current. Exact cooldowns/durations and
  brand-new spells change per patch and must come from live/versioned sources, not the assistant.
- **Category classification** (defensive/major/utility) is more stable than numbers but still seeded
  from **versioned community datasets** (LibPlayerSpells-1.0 flags, WeakAuras defensive packs, Wowhead
  categorized lists) tracking the live patch — then validated against the loaded report.
- **Storage:** SQLite, **seeded read-only** from `packages/core/src/taxonomy.ts` (the seed is
  authoritative for categories/lanes; the DB is reseeded from it on startup). `GET /api/abilities`
  serves it read-only. The earlier runtime editor (M1.5) was built and then removed: tuning happens by
  editing the seed and regenerating `docs/TAXONOMY.md` (`pnpm gen:taxonomy`), so changes are reviewable
  in git rather than mutating a runtime store.
- **Hero-talent scoping** is a third axis on top of class/spec. `packages/core/src/heroTalents.ts`
  detects a player's hero tree from WCL `combatantInfo.talents` (`detectHeroSpec`, sourced from the
  trusted spell DB, never memory); `AbilityDef.heroSpec` then AND-gates an ability to its tree when the
  player's hero spec is known, falling back to class/spec rules on older logs that carry no talent data.
- The seed expands per-class against live data for the retail current tier; cooldown/duration seconds
  still drift per patch and are validated against the loaded report, not trusted from the seed.

---

## 8. Architecture

Monorepo (pnpm workspaces).

- **`apps/web`** — Vite + React + TS. Views, timeline rendering, filtering. Talks only to the server.
- **`apps/server`** — Hono (Node). WCL credentials; OAuth token manager; GraphQL client; **SQLite cache**;
  ability taxonomy store; per-feature services; REST endpoints.
- **`packages/core`** — shared types, event normalizers, ability taxonomy.

**Caching** uses SQLite keyed by query and variables. On a cold raid timeline, prioritize the
latest two pulls or the linked pull and a neighbor. If at least 30 minutes of combat remain
across two or more other pulls, load the priority pair first. Split the remaining
fights into two groups by active combat time, or three above 50 minutes, and read them in
parallel. Each group requests casts, deaths and boss casts together. Short encounters and
manual refreshes read the three streams across the full encounter.
An index links completed fights (`inProgress: false`) to their verified event pages.
Updates read new, changed and unfinished fights together. Each stream follows its own cursor to
an explicit null before the pages and index are committed together. A changed filter, missing
page, or re-export invalidates affected coverage. Manual Refresh rereads the whole encounter.
Player details use the upload and fight list to detect changes even when the fight IDs stay the same.

**Deployment (hosted):** always-on Node server with embedded SQLite on a persistent volume, static
web build served alongside, secrets via env. Architecture decided; exact host pick (Railway-leaning)
deferred to deploy time. Full rationale + deploy checklist: `docs/DEPLOYMENT.md`.

**Endpoints (current + planned)**
- `GET /health`, `GET /api/abilities` (taxonomy)
- `GET /api/reports/:code` returns encounters, actors and abilities. Overview passes `?overview=1`
  to skip player details and receive empty actor and ability lists with `playersDeferred: true`.
- `GET /api/reports/:code/encounters/:id/cooldowns` returns the timeline. The first encounter
  requests `includeReport=1` to get the full report with it. Report-wide specs load alongside
  encounter roles and events. Manual Refresh also sets `fresh=1` to bypass cached reads.
  With `stream=1`, a split read can return `application/x-ndjson`. The first line contains
  a `preview` with positions and roster for every pull. Only `readyPullIds` have event data.
  The next line carries a complete replacement (`complete`) or an `error`. A truncated stream
  is a failed load. A pull link can supply `pullId` to prioritize that fight. Other reads
  return ordinary JSON, including when another viewer is already loading a different pair.
  The timeline supports Brotli (quality 5), gzip and uncompressed responses. At equal
  preference it chooses Brotli first. Compression flushes each line as soon as it is ready.
- *(planned)* `…/deaths` (M2), `…/damage-taken` (M3), tables/events (M4), `PUT /api/abilities/:id`
- *(to retire)* `GET /api/demo/cooldowns` — removed once M0 lands

---

## 9. UI / UX design spec

**Direction (locked): match the reference tools closely.** Players already know Warcraft Logs,
Lorrgs, and Consistency; familiarity is the feature. We mirror their density and metaphors faithfully.

- **Lorrgs.io** for the *timeline rendering*: rows are pulls; each cast is a real ability **icon** at
  its cast time; faint buff/duration bar behind it; small `m:ss` cast label; vertical phase markers;
  death markers (red line + skull); dense, scannable rows; class-colored labels.
- **Consistency-wow** for the *organization*: left **roster sidebar grouped by role** (Tanks /
  Healers / DPS) with class colors and class icons; **selected-player header** with that player's
  tracked Offensive / Defensive / Utility ability icons; pull rows labeled pull #, duration, boss %,
  phase; boss-% color-coded by progress.

**Visual language**
- **Theme:** dark, near-black layered surfaces; depth via subtle elevation.
- **Color:** WoW **class colors** for player identity (Warrior #C69B6D, Paladin #F48CBA, Hunter
  #AAD372, Rogue #FFF468, Priest #FFFFFF, DK #C41E3A, Shaman #0070DD, Mage #3FC7EB, Warlock #8788EE,
  Monk #00FF98, Druid #FF7C0A, DH #A330C9, Evoker #33937F); category accents for cast markers.
  Restrained magenta/purple chrome accent (à la Lorrgs).
- **Icons:** WoW spell/class icons from the Wowhead CDN; colored-badge fallback on miss. Live icon
  slugs come from WCL `masterData`.
- **Typography (match-references):** clean neutral sans for UI (system-ui / neutral webfont) + a mono
  for time/`m:ss` labels. No characterful gamer display fonts (would diverge from the references).
- **Density & motion:** information-dense but calm; restrained motion (staggered load, icon hover +
  tooltip). Honor the **<100ms** interaction budget — virtualize/limit re-renders on large encounters.

**Core components:** `RosterSidebar`, `EncounterBar`, `PlayerHeader`, `Timeline`
(`CastIcon` + duration bar + label, `PhaseLine`, `DeathMarker`), `SpellIcon` (CDN + fallback +
tooltip), `DetailDrawer`.

---

## 10. Non-functional requirements

- **Performance:** 30-pull encounter renders < 1s after data load; filter/switch **< 100ms** (p95).
  Treat presentation efficiency as a first-class concern (virtualization, memoization, minimal reflow).
- **Rate-limit budget:** typical encounter load ≪ 3,600 pts/hr via filtered queries + cache.
- **Live use:** refresh path keeps an in-progress report current for second-monitor raid use.
- **Secrets:** WCL secret server-only; never in the browser.
- **Resilience:** clear, actionable errors; no dependence on fabricated data.
- **Accessibility:** keyboard-navigable roster/filters; color never the only signal (icons + labels too).
- **Persistence:** SQLite for cache + taxonomy + (later) user-authored rules.

---

## 11. Tech decisions (locked) & rationale

| Decision | Choice | Why |
|---|---|---|
| Build mode | Mostly autonomous, **spec-first for big features** | Your preference |
| Deployment | Hosted: always-on Node + embedded SQLite on a volume (see `docs/DEPLOYMENT.md`) | Shareable; second-monitor use; fastest data path |
| Stack | TS + React (Vite) + Hono + SQLite | Interactive timelines; cache-friendly |
| Data | WCL v2 API, **live-first, real data only** | Can't fabricate current-patch-accurate data |
| Game flavor | Retail, current tier | Your call |
| Access | Public reports only | Simplest auth; sufficient for now |
| Design | Match references closely | Familiar mental model = the feature |
| Replay | **Descoped**, except fight-specific review windows (§1.1) | Overhead ≫ payoff for a whole-fight replay |

---

## 12. Risks & mitigations

- **Taxonomy currency** → names/icons from live WCL; categories from versioned datasets in the seed store;
  never from assistant memory for live specifics.
- **Avoidable damage has no API flag** (M3) → curated, explainable, per-encounter, user-overridable rules.
- **Rate limits** → aggressive immutable-report caching; filtered queries; surface points usage.
- **Live report staleness** → explicit refresh/bypass; don't cache in-progress indefinitely.
- **Perf on large encounters** → virtualization + memoization to hold the <100ms budget.
- **Scope creep** → strict milestone gating; M2–M4 each require their own spec first.

---

## 13. Resolved decisions (2026-06-27)

1. **Game flavor:** ✅ Retail, current tier.
2. **Log access:** ✅ Public reports only.
3. **Design fidelity:** ✅ Match the references closely; neutral typography.
4. **After M1:** ✅ Death analysis (M2).
5. **Live data:** ✅ **M0 live ingestion is the #1 priority; real data only; retire demo.**
6. **Replay:** ✅ Descoped. Fight-specific review windows allowed since 2026-11-23 (§1.1).
7. **Live/second-monitor use:** ✅ In-scope via in-progress report refresh.

Deployment architecture decided (always-on Node + embedded SQLite on a volume; see
`docs/DEPLOYMENT.md`). Still open (defer): the exact host pick (Railway-leaning vs Fly), at deploy time.

---

## 14. Milestone sequencing

Updated 2026-10-16 to match §15. The original order (M0, M1, M1.5, M2, M3, M4) is kept for history;
the status column is what changed.

| # | Milestone | Status | Where |
|---|---|---|---|
| 1 | **M0 live ingestion** | Shipped. Demo path retired. | §15 |
| 2 | **M1 cooldown timeline** | Shipped, with the automatic Boss row (2026-08-16). | §15, `docs/SPEC-BOSS-ROW-AUTO.md` |
| 3 | **M1.5 taxonomy hardening** | Partly done. Seed is read-only and authoritative (runtime editor removed). **Open:** hero-talent scoping is dead in production; per-class coverage grows as reports reveal gaps. | `docs/BUG-HERO-SPEC-DETECTION.md` |
| 4 | **M2 deaths** | Built 2026-06-28. **Hidden** on production builds (dev only). | `docs/SPEC-M2.md`, §15 |
| 5 | **M3 damage taken** | Built 2026-06-29 as M3.1. **Hidden** on production builds. M3.2 avoidable classification deferred. | `docs/SPEC-M3.md`, §15 |
| — | **Player Summary** (added, "M4.0") | Shipped 2026-07-03, talents and gear included. | `docs/SPEC-PLAYER-SUMMARY.md` |
| — | **M5 / M6 Mythic+** (added) | Built 2026-07-09 and 2026-07-18. **Off** in dev and prod since 2026-08-16. | `docs/SPEC-MPLUS.md`, `docs/SPEC-MPLUS-COMPARE.md` |
| 6 | **M4 tables and events** | Not started. Needs its own spec first. | §4 |

**What is next is an owner decision**, not a queue: the candidates are (a) polish and un-hide M2/M3,
(b) polish and re-ship Mythic+, (c) fix hero-spec detection, (d) spec M4. Nothing is in flight as
of the audit date.

---

## 15. What exists today (audited 2026-10-16 against `main` @ 0974b35)

Audited from the code, not from the feature specs' status lines: the route table in
`apps/server/src/index.ts`, the component tree in `apps/web/src/components/`, the two build-time
gates (`apps/web/src/flags.ts` and `SHOW_WIP_SECTIONS` in `EncounterView.tsx`), and the tier
registry `packages/core/src/tiers.ts`. On that commit `pnpm typecheck` is clean and `pnpm test`
passes (242 server, 90 web). To re-audit: diff the route list below against `grep "^app.get"` on
`index.ts`, and check each gate's current value.

**Shipped on the public site** (Railway, root `Dockerfile`, `docs/DEPLOY.md`)

- **M0 live ingestion.** `GET /api/reports/:code`, `GET /api/guilds/lookup`,
  `GET /api/guilds/:id/reports`; SQLite response cache; `?fresh=1` for in-progress logs; `/health`
  and `/api/health/wcl`. Web: `Landing`, `GuildBrowser`, `Overview`, browser-local history
  (`history.ts`). The demo path is gone; no `demo` code path remains in any package.
- **M1 cross-pull cooldown timeline.** `GET .../encounters/:id/cooldowns`; the **Pull** and
  **Player** sections of `EncounterView`; `Timeline`, `RosterSidebar`, `PullSidebar`, `PlayerHeader`,
  `SpellFilter`, `AbilitySelect`. The **Boss row is derived automatically** for uncurated encounters
  (`docs/SPEC-BOSS-ROW-AUTO.md`, built 2026-08-16, `core/bossAbilityDerive.ts`); the hand-curated
  `bossAbilities.ts` seed remains as the override. Taxonomy seed: 290 abilities in `taxonomy.ts` (12.1 live-log pass 2026-10-16),
  rendered to `docs/TAXONOMY.md` by `pnpm gen:taxonomy`. Hero-talent detection exists in
  `core/heroTalents.ts` but is **dead in production** (see open items).
- **Player Summary** (`docs/SPEC-PLAYER-SUMMARY.md`). `GET .../players/:actorId/summary`,
  `PlayerSummaryView`, `TalentTrees` (WCL talent ids joined to Raidbots `talents.json`,
  `server/services/talents.ts`), gear enchants from Raidbots (`services/enchants.ts`), and
  `GET /api/spells/:id`, `/api/spells/:id/tooltip`, `/api/items/:id/tooltip` behind `SpellTooltip`.
- **Responsive and adaptive layout** (`docs/RESPONSIVE.md` rev 3): `LayoutShell`, `SectionNav`,
  `FilterSlot`, `Sheet`, `responsive.ts`. Visual system is `DESIGN.md`; tokens in `styles.css` and
  `tokens.ts`; the one approved rounding exception is `.tt-hero-toggle`.
- **Tier registry** (`core/tiers.ts`): The Venomous Abyss (zone 53) is `active`; Midnight S1
  (zones 46/50) is `archived` with its curation intact. `phases.ts`, `bossAbilities.ts`, and the
  `deaths.ts` no-fault notes are the only encounter-keyed data, plus `reviewTools.ts` once the
  Ula'tek review tools land.

**Built, but hidden from production builds**

- **M2 Deaths** (`docs/SPEC-M2.md`, built 2026-06-28) and **M3 Damage taken** (`docs/SPEC-M3.md`,
  built 2026-06-29). Server routes are live: `.../deaths`, `.../deaths/:key`, `.../damage-taken`,
  `.../damage-taken/mechanics`. The web sections (`DeathsView`, `DeathDrawer`, `DamageMechanicBar`,
  the Deaths and Damage tabs in `EncounterView`) sit behind
  `SHOW_WIP_SECTIONS = import.meta.env.DEV`, so they render in `pnpm dev` only. Nothing in the
  specs records a decision to hide them; the gate comment calls them "unfinished work" awaiting
  polish.
- **M5 single-run Mythic+** (`docs/SPEC-MPLUS.md`, built 2026-07-09) and **M6 Keystone Compare**
  (`docs/SPEC-MPLUS-COMPARE.md`, built 2026-07-18). `CompareView`, the dungeon mode of
  `EncounterView`, `services/mplusCompare.ts`, `mplusRankings.ts`, `mplusSeason.ts`, `mdt.ts`, and
  every `/api/mplus/*` route exist and are tested (the web test suite drives them). Both halves are
  **off in dev and prod** since 2026-08-16 by owner decision: `SHOW_MPLUS` in `flags.ts` is open
  only under vitest, and `mplusEnabled()` in `index.ts` 404s the routes on the same condition.
  Flip both together to re-ship.

**Not started**

- **M4 tables and events.** No spec, no code. `docs/SPEC-PLAYER-SUMMARY.md` §1 took the "M4.0"
  gear-table slice on its own; the WCL-parity tables and raw event view remain unbuilt.

**Open follow-ups** (each has a home; none is scheduled)

- Hero-spec detection returns `undefined` in production, so every hero-gated path silently never
  activates: `docs/BUG-HERO-SPEC-DETECTION.md` (found 2026-07-14).
- `Timeline` interaction budget: the n=25 Compare board exceeds 100ms after the 2026-08-20 node cut;
  `docs/SPEC-MPLUS-COMPARE.md` §11 and §11.1 hold the measurements.
- Damage taken still reads the hand-curated boss seed through `getBossUsesByPull`, not the derived
  row: `docs/SPEC-BOSS-ROW-AUTO.md` closing note.
- Avoidable-damage classification (M3.2) was deferred out of M3: `docs/SPEC-M3.md`.
- Over-timer keystone completions are handled defensively but have never been observed in a log:
  `docs/SPEC-MPLUS.md` §8.

**Activity.** Commits by month: Aug 40, Sep 2, Oct 3 before this audit (last product change: deploy
hardening, 2026-10-13).
`comments.md` is absent, so the feedback queue is empty.
