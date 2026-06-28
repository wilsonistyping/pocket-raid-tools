# raid-analyst — Product & Technical Spec

**Status:** Draft v0.1 · **Last updated:** 2026-06-27 · **Owner:** Wilson

> A bespoke, interactive dashboard built on Warcraft Logs data — purpose-built to go beyond
> the stock WCL views for raid analysis and tailored to specific analytical tasks.

This is a living document. Sections marked **[DECISION NEEDED]** require sign-off; **[ASSUMPTION]**
records a default we'll run with unless changed.

---

## 1. Vision & goals

Warcraft Logs is the industry-standard data source, but its UI is general-purpose. raid-analyst
treats WCL as a **data backend** and builds analytical views tailored to the questions a raid
analyst actually asks — starting with cooldown usage and expanding toward death attribution,
avoidable damage, and positional replay.

**Goals**
- Make per-pull and cross-pull analysis fast and legible (e.g. "across 30 pulls, when did each
  player press defensives / major cooldowns / utility?").
- Provide the analytical primitives WCL has (summary, damage done/taken, healing, threat, buffs,
  debuffs, casts; table/timeline/event views; filtering by player/ability/source/type) but
  recomposed for specific workflows.
- Be **extensible and bespoke** — easy to add a new view tailored to a new analytical task.

**Non-goals (for now)**
- Not a public, multi-tenant SaaS competitor to WCL. Single analyst / small team use.
- Not a real-time/live-streaming tool. Operates on uploaded reports.
- Not re-implementing WCL's parse/ranking system.

---

## 2. Users & primary use cases

**Primary user:** the analyst (you) — technical, deep WoW raid knowledge, reviewing your team's
pulls between/after raid nights.

**Secondary (later):** raid leaders / officers viewing shared analysis.

**Jobs to be done**
1. *Cooldown review* — For an encounter, see when each player used defensives / majors / utility,
   across all pulls, to judge timing, consistency, and missed/late usage.
2. *Death review* — When someone died, what killed them, what was the damage sequence, and was it
   avoidable / their fault (mechanic hit, defensive available-but-unused, no external).
3. *Avoidable damage* — Who's taking avoidable mechanic damage, from what, how often.
4. *Positional review* — Where players were vs. where they should have been at key moments.
5. *General slicing* — Tables/timelines/events filtered by player/ability/source/type, like WCL but
   composed for a specific question.

---

## 3. Product surface (information architecture)

```
Top bar:  brand · report-code input · load · demo · (later) saved reports
Context:  encounter selector (pulls grouped by boss) · difficulty · pull range
Left:     roster sidebar grouped by role (Tanks / Healers / DPS), class-colored, class icons
Main:     view tabs →
            1. Cooldowns   (M1 — built first)
            2. Deaths      (M2)
            3. Damage taken / Avoidable (M3)
            4. Tables/Events (M3/M4)
            5. Replay      (M5)
Detail:   contextual right-rail / drawer (selected cast, death, player)
```

The roster sidebar + encounter selector are **shared chrome** across all views; each view renders
the same report/encounter through a different analytical lens.

---

## 4. Feature specs by milestone

Each milestone is independently shippable. Acceptance criteria are written to be testable.

### M1 — Cross-pull cooldown timeline  *(in progress)*

**What:** For a chosen encounter, visualize when each player used tracked abilities
(defensive / major-DPS / utility / interrupt / movement), across pulls.

**Two views**
- **Across pulls (per player):** rows = pulls, x = fight-time. Pick a player from the sidebar → see
  their casts in every pull, aligned, to judge timing/consistency. *(primary)*
- **By pull (per player roster):** rows = players, x = fight-time, for one selected pull.

**Visual language** (see §9): each cast is a **WoW ability icon** at its cast time, with a faint
buff/duration bar behind it and a small `m:ss` label; vertical **phase markers**; **death markers**
(red line + skull). Class-colored row/name labels. Dense, professional rows.

**Data needed:** fights (pulls) for the encounter; `Casts` events filtered to tracked ability IDs;
actors (id→name/class); roles (tank/healer/dps); phase transitions; death events. Ability taxonomy
(category + icon) from our curated store.

**Filters:** lane (Defensive / Offensive / Utility) + per-category toggles; player; (later) ability.

**Acceptance criteria**
- [ ] Load a report by code; pick an encounter; see all its pulls.
- [ ] "Across pulls" shows a selected player's casts as icons at correct fight-relative times.
- [ ] Buff/duration bars, phase markers, and death markers render where applicable.
- [ ] Roster sidebar groups by role with class colors + class icons; selecting a player updates the view.
- [ ] Lane/category filters hide/show casts live.
- [ ] Works against the demo endpoint with **no credentials**, and against a live report with creds.
- [ ] p95 interaction (filter toggle, player switch) < 100ms on a 30-pull encounter.

**Open items:** roles/spec come from WCL `playerDetails`; phase transitions from `fight.phaseTransitions`
(needs query addition); deaths from `Deaths` events. Currently demo-fabricated.

### M2 — Death analysis

**What:** For each death, reconstruct the timeline: killing blow, the last ~10s of damage taken,
overkill, which defensives/absorbs were active, and a fault heuristic.

**Data:** `table(dataType: Deaths)` + `events(dataType: DamageTaken, target=player)` in a window
before each death; buff state at time of death.

**UI:** death list (per pull / per player); a death detail panel with the damage sequence; a
"fault signal" badge (see §6 — avoidable-mechanic hit, defensive available-but-unused, no external).

**Acceptance:** every death shows killing ability, pre-death damage list, and active mitigations;
fault heuristic is explainable (shows the rule that fired), never a black box.

### M3 — Damage taken & avoidable

**What:** Damage-taken breakdown by source/ability; flag **avoidable** damage via a curated,
per-encounter mechanic rule set (there is **no API flag** for avoidable — see §5).

**UI:** sortable table (source, ability, hits, total, avoidable?); per-player avoidable-damage view;
drill into events. Reuse WCL `filterExpression` for server-side slicing.

**Acceptance:** avoidable classification is driven by an editable rule set; users can see/why an ability
is marked avoidable and override it.

### M4 — General tables & events

**What:** WCL-parity tables (DamageDone, Healing, Casts, Buffs, Debuffs, Threat) + raw event view,
with filtering by player/ability/source/type — composed into our chrome.

### M5 — Positional replay

**What:** 2D map replay of player positions over a pull, with optional **expected-position** overlays.

**Data/feasibility (see §5):** positions come from sparse `x/y` + `mapID` on events; the path is
**interpolated** between stamps. Map images are **not** served by WCL — we supply our own and do the
coordinate→pixel transform. Expected positions are **user-authored** (no canonical dataset).

**UI:** canvas map, time scrubber synced to the timeline, player dots colored by class, ghost markers
for expected positions; "drift" highlight when actual deviates from expected at a marked time.

**Acceptance:** scrub a pull and see players move; load a map image per `mapID`; author an expected
position for a timestamp and visualize deviation. Explicitly acknowledge interpolation jitter.

---

## 5. Data sources & WCL API mapping

**Decision: API-first** against the WCL v2 GraphQL API, ingestion abstracted so a raw `.txt`
combat-log parser can be added later (denser positions for M5).

**Auth:** OAuth2 **client-credentials** → `/api/v2/client`. Secret stays server-side (mandates the
backend proxy). **Decision: public reports only** for now (no user-OAuth login); design leaves room to
add `/api/v2/user` private/guild access later.

**Rate limit:** 3,600 points/hour (cost scales with data volume). Mitigation: report data is
**immutable once uploaded** → cache every response by `(query, variables)` in SQLite. Per-feature
budget kept low by server-side `filterExpression` (e.g. `ability.id in (...)` for M1 casts).

**Key queries**
| Need | Query | Notes |
|---|---|---|
| Pulls | `reportData.report.fights { id encounterID name kill fightPercentage startTime endTime difficulty friendlyPlayers }` | group by `encounterID` |
| Actors/roles | `report.masterData.actors` + `report.playerDetails` | class via `subType`; roles via playerDetails tanks/healers/dps |
| Casts (M1) | `report.events(dataType: Casts, hostilityType: Friendlies, fightIDs:[..], filterExpression)` | `data` is JSON; paginate via `nextPageTimestamp` |
| Phases (M1) | `report.fights { phaseTransitions { id startTime } }` | map phase id→name per encounter |
| Deaths (M2) | `report.table(dataType: Deaths)` + `events(dataType: DamageTaken)` | reconstruct pre-death window |
| Positions (M5) | `events` `x`,`y`,`mapID` on whatever events the actor generates | sparse; interpolate |

**Event fields we rely on:** `timestamp, type (cast/begincast/applybuff/removebuff/damage/heal/death),
sourceID, targetID, abilityGameID, amount, unmitigatedAmount, absorbed, overkill, hitType, x, y, mapID`.

**Not in the API (must curate):** ability tactical category (defensive/major/utility), "avoidable"
classification, expected positions, map images.

---

## 6. Domain data model

Normalized, source-agnostic (same shapes whether from API or raw logs). Implemented in
`packages/core`.

- **AbilityDef** `{ id, name, category, class?, cooldownSec?, durationSec?, icon? }` — the taxonomy entry.
- **Actor** `{ id, name, type, subType(class), petOwner? }`.
- **Role** `tank | healer | dps`.
- **Fight (pull)** `{ id, encounterID, name, kill, fightPercentage, startTime, endTime, difficulty, friendlyPlayers }`.
- **CooldownUse** `{ pullId, actorId, abilityId, abilityName, category, lane, offsetMs, durationMs?, icon? }`.
- **PlayerPullTimeline** `{ actorId, name, class?, role?, uses[], deaths?[] }`.
- **PhaseMarker** `{ name, offsetMs }`.
- **TimelinePull** `{ pullId, pullNumber, label, kill, fightPercentage, durationMs, phases[], players[] }`.
- **EncounterCooldownTimeline** `{ encounterID, encounterName, pulls[] }`.

**Fault heuristic (M2)** — derived signals, each an explicit rule (never a black box):
`took-avoidable-mechanic`, `defensive-available-but-unused` (off-cooldown at hit time),
`no-external-active`, `overkill-large`. The UI shows which rule(s) fired.

---

## 7. Ability taxonomy strategy

The classification WCL doesn't provide is the linchpin of M1.

- **Schema:** `spellID → { category, class?, cooldownSec?, durationSec?, icon }`.
- **Storage:** seeded into SQLite on first run (`SEED_ABILITIES` in `packages/core`), **editable at
  runtime** via server endpoints (so per-patch tuning needs no code change).
- **Seed sources to expand from:** LibPlayerSpells-1.0 (SURVIVAL/COOLDOWN/BURST/INTERRUPT/DISPEL
  flags), WeakAuras defensive packs, Wowhead categorized lists. Icons via Blizzard/WCL slugs.
- **Coverage plan:** start with evergreen high-signal abilities (done, ~76); expand to full per-class
  coverage for **retail, current tier** (locked); add an in-app editor (M1.5).
- **Categories:** immunity, defensive_personal, defensive_external, raid_cd, major_dps, movement,
  interrupt, dispel, utility, other → grouped into lanes defensive/offensive/utility.

---

## 8. Architecture

Monorepo (pnpm workspaces).

- **`apps/web`** — Vite + React + TS. Views, timeline/replay rendering, filtering. Talks only to the server.
- **`apps/server`** — Hono (Node). Holds WCL credentials; OAuth token manager; GraphQL client; **SQLite
  cache** of immutable report data; ability taxonomy store; per-feature services (report, cooldowns,
  later deaths/positions); REST endpoints.
- **`packages/core`** — shared types, event normalizers, ability taxonomy. Consumed by both.

**Caching:** `(query,variables)` → response in SQLite; no TTL for finished reports (add `?fresh=1`
bypass for still-uploading logs). Keeps us well under the rate limit and makes the UI snappy.

**Deployment (hosted):** single small VPS or a platform (Render/Fly/Railway). Frontend static build +
Node server + SQLite volume. Secrets via env. **[DECISION NEEDED]** host target.

**Endpoints (current + planned)**
- `GET /health`, `GET /api/abilities` (taxonomy), `GET /api/demo/cooldowns`
- `GET /api/reports/:code` (encounters + actors)
- `GET /api/reports/:code/encounters/:id/cooldowns` (M1 payload)
- *(planned)* `…/deaths`, `…/damage-taken`, `…/positions`, `PUT /api/abilities/:id` (edit taxonomy)

---

## 9. UI / UX design spec

**Direction (locked): match the reference tools closely.** Mirror the Lorrgs/Consistency look
faithfully — players already know it; familiarity is the feature. Blend the two —
- **Lorrgs.io** for the *timeline rendering*: rows are pulls; each cast is a real ability **icon** at
  its cast time; faint buff/duration bar behind the icon; small `m:ss` cast label; vertical phase
  markers (green); death markers (red line + skull); dense, scannable rows; class-colored labels.
- **Consistency-wow** for the *organization*: a left **roster sidebar grouped by role** (Tanks /
  Healers / DPS) with class colors and class icons; a **selected-player header** showing that player's
  tracked Offensive / Defensive / Utility ability icons; pull rows labeled with pull #, duration,
  boss %, phase; boss-% color-coded by progress.

**Visual language**
- **Theme:** dark, near-black layered surfaces; depth via subtle elevation, not heavy borders.
- **Color:** WoW **class colors** for player identity (Warrior #C69B6D, Paladin #F48CBA, Hunter
  #AAD372, Rogue #FFF468, Priest #FFFFFF, DK #C41E3A, Shaman #0070DD, Mage #3FC7EB, Warlock #8788EE,
  Monk #00FF98, Druid #FF7C0A, DH #A330C9, Evoker #33937F); category accent colors for cast markers.
- **Icons:** WoW spell/class icons from the Wowhead CDN (`…/icons/large/<slug>.jpg`); graceful colored-
  badge fallback on miss. For live data, icon slugs come from WCL `masterData`.
- **Typography (match-references):** the references use clean, neutral sans typography — so a modern
  grotesque/sans for UI (system-ui / a neutral webfont), plus a **mono** for time/`m:ss` labels for
  tabular crispness. No characterful gamer display fonts (that would diverge from the references).
- **Accent:** Lorrgs leans magenta/purple over near-black; we'll use a restrained purple accent for
  chrome with WoW class colors carrying player identity.
- **Density:** information-dense but calm — Lorrgs-level rows without visual noise; generous time-axis.
- **Motion:** restrained; staggered reveal on load; icon hover-scale + tooltip; no gratuitous animation.

**Core components**
- `RosterSidebar` (role groups, class-colored entries, class icons, selection)
- `EncounterBar` (boss selector, difficulty, pull-range)
- `PlayerHeader` (portrait/name class-colored, spec, tracked ability-icon groups as filters)
- `Timeline` (axis, pull rows, phase lines; `CastIcon` w/ duration bar + label; `DeathMarker`)
- `SpellIcon` (CDN image + fallback badge + tooltip)
- `DetailDrawer` (selected cast/death/player)

---

## 10. Non-functional requirements

- **Performance:** 30-pull encounter renders < 1s after data load; filter/switch < 100ms.
- **Rate-limit budget:** typical encounter load ≪ 3,600 pts/hr via filtered queries + cache.
- **Secrets:** WCL secret server-only; never shipped to the browser.
- **Resilience:** clear errors (missing creds, report not found, rate-limited); demo mode always works.
- **Accessibility:** keyboard-navigable roster/filters; color is not the *only* signal (icons + labels too).
- **Persistence:** SQLite for cache + taxonomy + (later) user-authored rules/expected positions.

---

## 11. Tech decisions (locked) & rationale

| Decision | Choice | Why |
|---|---|---|
| Build mode | Mostly autonomous | Your preference |
| Deployment | Hosted web app | Shareable |
| Stack | TS + React (Vite) + Hono + SQLite | Best for interactive timelines/replay; cache-friendly |
| Data source | WCL v2 API-first, raw-log later | API covers M1–M4; raw logs only denser for M5 |
| Backend | Required (OAuth secret + cache) | Hosted + OAuth mandates server-side |
| Viz | Custom SVG/DOM (M1–M4), Canvas (M5) | Bespoke timeline/replay; avoid heavyweight chart libs |

---

## 12. Risks & mitigations

- **Taxonomy maintenance** (per-patch churn) → editable store + seed from community lists + in-app editor.
- **Avoidable damage has no API flag** → curated, explainable, per-encounter rule set; user-overridable.
- **Replay jitter** (sparse positions) → interpolate + label as approximate; raw-log path later for density.
- **Rate limits** → aggressive immutable-report caching; filtered queries; surface points usage.
- **Icon slug accuracy** → CDN fallback to badge; pull slugs from WCL for live data.
- **Scope creep** → strict milestone gating; each view ships independently.

---

## 13. Resolved decisions (2026-06-27)

1. **Game flavor:** ✅ **Retail, current tier.** Taxonomy/encounters/phases target current retail.
2. **Log access:** ✅ **Public reports only.** Client-credentials, server-side; no user login. Private
   access left as a future option.
3. **Design fidelity:** ✅ **Match the references closely.** Faithful Lorrgs/Consistency styling; neutral
   typography; familiarity prioritized over a distinct identity.
4. **After M1:** ✅ **Death analysis (M2).**

Still open (defer): **hosting target** (Render / Fly / Railway / VPS) — decide at deploy time.

---

## 14. Milestone sequencing (rough)

1. **M1 cooldown timeline** — *building.* Demo done; redesign to Lorrgs/Consistency look; then wire live
   data (needs WCL creds + a report code) incl. phases/roles/deaths from the API.
2. **M1.5** — taxonomy editor; expand per-class coverage for target tier.
3. **M2 deaths** — death timelines + explainable fault heuristic.
4. **M3 damage-taken/avoidable** — curated rule set + tables.
5. **M4 tables/events** — WCL-parity slicing in our chrome.
6. **M5 replay** — positions + expected-position overlays.

---

## 15. What exists today (as of this draft)

- Monorepo scaffolded; server (OAuth token mgr, GraphQL client, SQLite cache, taxonomy seed of ~76
  abilities), `packages/core` (types, normalizers, taxonomy w/ icons), web (current first-pass UI).
- Endpoints: health, abilities, demo cooldowns, report meta, encounter cooldowns.
- **Not yet:** the Lorrgs/Consistency UI redesign (paused for this spec); live WCL data (needs creds);
  phases/roles/deaths from the API; M2–M5.
