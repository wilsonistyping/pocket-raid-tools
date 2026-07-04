# Pocket Raid Timelines (PRTL) — M2 Death Analysis Spec

**Status:** BUILT & verified (2026-06-28) · **Owner:** Wilson
**Parent:** `docs/SPEC.md` (§4 M2, §5 WCL mapping, §6 model, §9 UI). This is the dedicated
spec the parent required before M2 code; M2 has since shipped — see §10 (all criteria met).

> Reconstruct each death and answer the analyst's real question: **what killed this player,
> and was it preventable?** — not as a black-box score, but as an explainable list of facts.

`[ASSUMPTION]` marks a default we'll run with unless you change it. `[CONFIRM]` marks a
decision to settle before/while building. `[VERIFY]` marks a WCL schema detail to confirm
against the live API at build time (never sourced from model memory — CLAUDE.md rule).
`[DECIDED]` marks a decision the owner has locked (see §11).

**Locked decisions (2026-06-28):** avoidable-mechanic classification is **deferred to M3**;
data fetch is **two-tier (lazy per-death detail)**; v1 ships **player + source + preventability**
filtering. See §11 for the full record.

---

## 1. Goal & scope

Per parent §1, this is a **troubleshooting** tool: the death view exists to find *why* a pull
failed and *who* needs to change behavior. M2 answers, per death:

1. **What was the killing blow** (ability, source, amount, overkill, absorbed)?
2. **What was the damage sequence** leading into it (the last few seconds)?
3. **What survival tools were active or available** — personal defensive up? external received?
   absorb present? immunity off cooldown?
4. **Was it preventable**, expressed as *explainable signals* (took avoidable mechanic /
   defensive available-but-unused / no external / massive unavoidable burst), not a verdict.

**In scope (M2):**
- A **Deaths view** (new main tab) + click-through death detail.
- Killing-blow + pre-death damage window reconstruction from real WCL events.
- "Active defenses" (buffs/absorbs on the victim at death) and "available-but-unused"
  reasoning, **reusing the M1 taxonomy + cast timeline**.
- An **explainable preventability panel** — a list of factual signals with severities.
- Wiring the existing death markers on the M1 cooldown timeline to open this detail.

**Out of scope (deferred):**
- `[DECIDED]` The **curated per-encounter "avoidable mechanic" rule set** — that's M3's linchpin
  (parent §4 M3). M2 surfaces *what* hit you and *how much*; it does **not** assert "this specific
  ability was avoidable" until M3 supplies that classification. M2's preventability signals
  lean on tool-usage facts (defensive up? external? overkill size?), which need no avoidable flag.
- Healer-coverage attribution ("was a healer watching you") — interesting but noisy; revisit later.
- Cross-pull death *aggregation* analytics ("you die to X on 60% of pulls") — `[CONFIRM]` whether
  this belongs in M2 or M4. Default: ship per-death first, add a simple recurrence rollup if cheap.

---

## 2. User journey (parent §2 step 6, elaborated)

1. Analyst has the encounter loaded (M1). Switches to the **Deaths** tab.
2. Sees deaths grouped by pull (most-recent or worst pull first), each row: victim (class
   color + class icon), time `m:ss`, phase, killing-blow icon, overkill magnitude.
3. Clicks a death → **detail drawer** (right rail, reusing M1's drawer slot):
   - **Killing blow:** icon + name + source, amount, overkill, absorbed.
   - **Pre-death timeline:** the last N seconds of damage taken as a compact sequence
     (icons + amounts), with the victim's own defensive casts overlaid.
   - **Survival audit:** what was active (absorb/defensive/external) and what was
     **available-but-unused** (personal CD off cooldown, external never received).
   - **Preventability signals:** the explainable list (§5).
4. From the M1 cooldown timeline, clicking a **death marker** (skull) opens the same detail —
   one death model, two entry points.

---

## 3. WCL data sources & queries

`[DECIDED]` **Two-tier fetch** to respect the 3,600 pts/hr budget (parent §5): a **cheap list
query** for all deaths, then a **scoped detail query** per death only when opened. (With 700+
deaths in a progression report this keeps both the rate-limit cost and the client payload small —
the list is light, detail is paid for only on the deaths an analyst actually inspects.)

### Tier 1 — death list (one batched query per encounter)
- **`report.table(dataType: Deaths, fightIDs: [...])`** → for every death: victim id/name,
  death timestamp, **killing-blow ability** (name/guid/icon), **overkill**, and a damage-taken
  summary for the death window. `[VERIFY]` exact field names/shape against the live schema —
  the table payload is opaque JSON; do not assume fields from memory.
- We already fetch `events(dataType: Deaths)` in M1 for the markers; the **table** adds the
  killing blow + overkill the events stream alone doesn't give us cleanly. Keep both: events
  for marker offsets (have it), table for blow/overkill detail.
- This tier alone powers the Deaths **list** and enriches the existing timeline skull tooltips.

### Tier 2 — per-death detail (scoped, lazy, cached per death)
Fetched when a death is opened; bounded to a small window so points stay tiny:
- **`events(dataType: DamageTaken, targetID: <victim>, startTime: death - W, endTime: death)`**
  → the pre-death damage sequence (ability, source, amount, unmitigated, absorbed, overkill).
  `W` = pre-death window, `[ASSUMPTION]` **10s** (configurable constant).
- **Active defenses at death:** the victim's auras in `[death-W, death]`. `[CONFIRM]` source —
  either `events(dataType: Buffs, targetID)` (begin/refresh/remove → reconstruct what's active)
  or `report.table(dataType: Buffs, ...)`. Prefer the events stream for precise active-at-T.
  `[VERIFY]` schema. Cross-reference aura ids against the taxonomy to label them
  (personal/external/immunity/absorb).
- **Externals received:** cast events with `targetID == victim` and category `defensive_external`
  in the window — note that M1's `normalizeCasts` currently **drops `targetID`**; M2 needs it
  (see §6 changes). Reuse the already-cached Casts stream from M1 rather than re-querying.

### Reuse, not re-fetch
The M1 cooldown service already caches the Casts + Deaths streams per `(query,variables)`.
M2's detail tier reuses those cached responses for the victim's own casts and death offsets;
only DamageTaken + Buffs are genuinely new queries. Caching is immutable-report-safe; `?fresh=1`
bypasses for live reports, same as M1.

---

## 4. Domain model (additions to `packages/core/src/types.ts`)

Source-agnostic, mirroring the M1 shapes. Names indicative; finalize during build.

```ts
/** The fatal hit. */
interface KillingBlow {
  abilityId: number; abilityName: string; icon?: string;
  sourceId?: number; sourceName?: string;     // boss/add that dealt it
  amount: number;                              // damage of the blow
  overkill?: number;                           // how far past 0 hp (burst size signal)
  absorbed?: number;
  hitType?: number;                            // crit/normal (WCL code)
}

/** One entry in the pre-death damage sequence. */
interface DamageTakenEntry {
  offsetMs: number;                            // from pull start (consistent with CooldownUse)
  msBeforeDeath: number;                       // convenience for the drawer
  abilityId: number; abilityName: string; icon?: string;
  sourceId?: number; sourceName?: string;
  amount: number; unmitigated?: number; absorbed?: number; overkill?: number;
}

/** A survival tool relevant to the death. */
type DefenseKind = 'personal' | 'external' | 'immunity' | 'absorb' | 'raid_cd';
interface ActiveDefense {
  abilityId: number; name: string; icon?: string; kind: DefenseKind;
  state: 'active' | 'available_unused';        // up at death, vs off-cd-and-not-used
  // for active: when it started / remaining; for available_unused: how long since last use
  sinceLastUseMs?: number; remainingMs?: number;
}

/** An explainable preventability finding — NOT a verdict. */
type SignalSeverity = 'info' | 'warn' | 'crit';
interface PreventabilitySignal {
  code: string;                                // stable key, e.g. 'personal_defensive_unused'
  severity: SignalSeverity;
  label: string;                               // short, human ("Shield Wall was available")
  detail?: string;                             // one-line elaboration with the numbers
}

/** Full reconstruction of one death. */
interface DeathReport {
  pullId: number; pullNumber: number;
  actorId: number; name: string; class?: string; role?: Role;
  offsetMs: number;                            // death time from pull start
  phase?: string;                              // phase label at death, from phaseTransitions
  killingBlow?: KillingBlow;
  recentDamage: DamageTakenEntry[];            // populated in the detail tier
  defenses: ActiveDefense[];                   // active + available_unused
  signals: PreventabilitySignal[];
  preventability: 'likely' | 'partly' | 'unlikely' | 'no_fault' | 'unknown'; // rollup of signals, explainable
}

/** Encounter-level payload (list tier; detail merged in lazily or returned whole — see §7). */
interface EncounterDeaths {
  encounterID: number; encounterName: string;
  deaths: DeathReport[];                       // across all pulls, chronological
}
```

---

## 5. Preventability heuristic (explainable, deterministic)

The product principle (parent §1, §12): **explainable, not magic.** Each death yields a list of
factual `PreventabilitySignal`s derived from data we already have; the `preventability` rollup is
a transparent function of those signals, and the UI always shows the signals — never just the label.

**Signals (v1):**

| code | severity | fires when | data source |
|---|---|---|---|
| `personal_defensive_unused` | warn | victim's class kit has a personal defensive whose `cooldownSec` had elapsed (or never used this pull) at death | M1 taxonomy + cast timeline |
| `immunity_available` | warn | victim had an immunity (e.g. Ice Block) off cooldown and unused | taxonomy + casts |
| `no_external` | info | no `defensive_external` buff active and none cast on victim in window | buffs + targeted casts |
| `defensive_active_still_died` | info | a personal defensive *was* active and they still died (burst exceeded mitigation) | active defenses |
| `massive_overkill` | info | overkill ≫ victim max HP fraction → likely one-shot/unavoidable burst | killing blow |
| `chip_death` | warn | death from accumulated small hits (no single dominant blow) → healing/defensive pacing issue | damage window |
| `repeated_source` | info | same killing-blow ability across many of this player's deaths (recurrence) | list-tier rollup |

**Rollup (explainable, `[CONFIRM]` thresholds):**
- `likely` preventable — a `warn` signal present (defensive/immunity available-but-unused).
- `partly` — only `no_external` / `chip_death` (shared responsibility: healers/externals).
- `unlikely` — `massive_overkill` with no available personal tool (`defensive_active_still_died`).
- `no_fault` — a curated, encounter-specific wipe mechanic (e.g. L'ura's Dissonance / Terminate /
  Naaru's Lament): a raid-wide death someone else triggered, so it is exempted rather than scored
  against the victim's tools. Matched by encounter + killing-blow name (community-sourced, never
  model memory); overrides the signal rollup and replaces the "Why" with the curated note.
- `unknown` — insufficient data (taxonomy gap for the class, missing aura data).

**Honesty about gaps:** if the victim's defensive kit isn't in the taxonomy, we say
`unknown` and show "limited taxonomy coverage for <class>" rather than implying they had nothing.
This ties to the recurring spell-pass chore (`project-spell-pass-reminder`). We must **not**
infer cooldown availability from model memory — only from `AbilityDef.cooldownSec` in the
versioned taxonomy; where it's absent, downgrade the signal to `unknown`, don't guess.

---

## 6. Server & core changes

- **`packages/core`**
  - Add the M2 types (§4) to `types.ts`; export from `index.ts`.
  - New `deaths.ts` normalizer: build `DeathReport[]` from death-table + damage-taken events +
    casts + taxonomy. Pure functions, mirroring `normalize.ts` (testable offline).
  - **Extend `normalizeCasts`** (or add a sibling) to retain `targetID` on casts, so externals
    cast *on* the victim are attributable. Keep the M1 `CooldownUse` shape backward-compatible
    (add optional `targetId?`), don't break the timeline.
- **`apps/server`**
  - `wcl/queries.ts`: the Deaths-table query + a DamageTaken/Buffs events use (the generic
    `EVENTS_QUERY` already takes `dataType`; add `Buffs`/`DamageTaken` to the union and a
    `targetID` arg `[VERIFY]` the arg name).
  - `services/deaths.ts`: orchestrate the two tiers, reuse `getReportMeta` + the cached Casts
    stream from `cooldowns.ts` (factor out a shared `fetchEvents` if convenient).
  - `index.ts`: new routes (§7).
- **No DB migration expected** — taxonomy already carries `cooldownSec`/`durationSec`. If the
  spell pass reveals missing cooldown numbers, that's a data fill, not a schema change.

---

## 7. Endpoints

`[DECIDED]` **Two-tier.** A light list endpoint, then a per-death detail endpoint fetched on click.

- **`GET /api/reports/:code/encounters/:id/deaths`** — **list tier**: all `DeathReport`s for the
  encounter with killing blow, overkill, phase, and the *cheap* signals (taxonomy/cast-based) only.
  `recentDamage` is left empty and `defenses`/full signals are deferred to the detail call. This
  one query (Deaths table) powers the Deaths list and enriches the timeline skull tooltips.
  `?fresh=1` bypass for live.
- **`GET /api/reports/:code/encounters/:id/deaths/:deathKey`** — **detail tier**: the scoped
  DamageTaken window + active defenses + available-unused reasoning + full signals + rollup for
  one death. `deathKey` = `pullId:actorId:offsetMs` (stable, derivable client-side from the list).
  Each detail response is cached per `(query,variables)` like everything else; opening a death
  twice spends no extra points. `?fresh=1` honored.

The web client fetches the list on tab open, and lazily fetches detail when a death is selected
(and caches it client-side for the session so re-opening is instant).

---

## 8. UI / UX (DESIGN.md-compliant — read it before building)

Grayscale chrome, **color is data only**, deaths red, sharp/angular (radius 0), no pills,
icons + tooltips over text+color chips, <100ms interactions.

- **Deaths tab** added to the main view tabs (alongside Cooldowns). Roster sidebar + encounter
  bar are shared chrome (parent §3) — reuse as-is.
- **Death list:** dense rows (match Timeline density), grouped by pull. Each row: class-icon +
  class-colored name, `m:ss` (mono), phase tag, killing-blow **icon** (Wowhead CDN via existing
  `SpellIcon` + fallback), overkill shown as a red-weighted magnitude (color = data: red = death).
  No pills — severity via icon/weight, with a tooltip.
- **Death detail drawer** (reuse the M1 `DetailDrawer` slot):
  - Killing blow block (big icon, name, source, amount/overkill/absorbed, mono numbers).
  - **Pre-death strip:** a mini horizontal timeline of the last `W`s — damage-taken icons below
    the axis, the victim's own defensive casts above it, death at the right edge (red line +
    skull, reusing the timeline's marker treatment). This is the analytical centerpiece.
  - **Survival audit:** active defenses (icon, "active") vs available-unused (icon, dimmed +
    "available" tooltip with time-since-last-use). Wowhead tooltips on icons (existing power.js).
  - **Signals:** a compact list, each = severity glyph + label + detail. Severity by
    monochrome weight/glyph, **not** arbitrary color (warn/crit may use the death-red data color).
- **Timeline integration:** the existing skull death markers become clickable → open this drawer
  (today they're tooltip-only). Selecting a death cross-highlights it in both views.
- `[DECIDED]` **Filters ship in v1: player + killing-blow source/ability + preventability**
  (reuse SpellFilter patterns + roster selection). Filtering operates on the **list tier** data
  (all available without detail fetches), so toggles stay <100ms and spend no points. Filter
  controls follow DESIGN.md (icon + tooltip, label-row/icon-row stacking like the M1 filters; no
  pills). Richer slicing (free-form event filtering) still belongs to M4.

---

## 9. Build sequence

1. **Core types + normalizer skeleton** (`deaths.ts`) with the signal functions, unit-exercised
   against a saved real event fixture from `tHWrbwRdF68JxNLG` (parent allows a non-authoritative
   offline fixture for rendering/logic tests only — real data, captured, never fabricated).
2. **Death-table query + list-tier service + `/deaths` endpoint** → verify killing blow /
   overkill / phase resolve on the real report, plus the cheap taxonomy/cast signals.
   (`[VERIFY]` table schema here, first.)
3. **Detail-tier endpoint** (`/deaths/:deathKey`): DamageTaken + Buffs window → populate
   `recentDamage` + active defenses for one death.
4. **Reuse cast timeline** for available-unused + externals (extend cast normalize w/ `targetID`).
5. **Signals + rollup** (cheap signals in the list tier, full set in detail); tune thresholds
   against real deaths in the test report.
6. **Web: Deaths tab + filterable list + lazy detail drawer**, DESIGN.md-compliant; wire timeline
   skull → drawer; client-cache detail per death for the session.
7. **Verify** via Playwright on `tHWrbwRdF68JxNLG` (722 deaths): typecheck + web build pass,
   0 console errors, 0 broken icons, p95 interaction <100ms, signals read sensibly on real deaths.

Each step is an **atomic commit** (CLAUDE.md). Steps 1–5 are server/core; 6 is web; 7 verifies.

---

## 10. Acceptance criteria — all met (verified on `tHWrbwRdF68JxNLG`, 722 deaths)

- [x] Loads a **real** encounter; every death shows victim, time, phase, and killing blow
      (ability + source + overkill) from real WCL data. *(722/722 killing blows resolved.)*
- [x] Opening a death shows the pre-death damage sequence (last `W`s) with real amounts.
      *(Falls back to the table's embedded lethal events when the 10s window is empty.)*
- [x] Active defenses/absorbs at death are detected; available-but-unused personal CDs are
      identified using taxonomy `cooldownSec` (never model memory).
- [x] Each death shows explainable preventability **signals**; the rollup label is always
      accompanied by the signals that produced it.
- [x] Where taxonomy coverage is thin for a class, the tool says `unknown`, not a false verdict.
- [x] Death markers on the M1 timeline open the same death detail.
- [x] No fabricated-data path; `?fresh=1` works for live reports; cache reused (no extra points
      on a second load).
- [x] DESIGN.md compliance (grayscale chrome, color=data, no pills, radius 0); p95 <100ms
      (filter toggle ~91ms; 0 console errors; 0 broken icons).

**Build notes (deltas from the plan):**
- The Deaths *table* already embeds `killingBlow`, `overkill`, a damage breakdown, and a short
  lethal-event sequence — richer than expected, so the list tier needs no separate damage query.
- The all-fights table **caps at ~200 entries**, so the list tier queries **per-fight** for
  complete coverage (722 vs a capped 200).
- `DamageTaken` requires `hostilityType: Enemies` (the boss is the source); `Friendlies`/default
  return 0. Some deaths (DoT/delayed) have an empty 10s window → fall back to the embedded events.
- Preventability is computed in the **list tier** from casts + taxonomy (no buffs needed: an
  off-cooldown defensive is necessarily not active). The detail tier's auras only *display*
  active tools + add `defensive_active_still_died`; they never change the available-unused verdict.

---

## 11. Decisions

**Locked (2026-06-28):**
1. `[DECIDED]` **Avoidable-mechanic classification → deferred to M3.** M2 surfaces what hit you
   and how hard, plus tool-usage signals, but won't label a specific ability "avoidable."
2. `[DECIDED]` **Two-tier fetch.** Light `/deaths` list + lazy `/deaths/:deathKey` detail (§7).
3. `[DECIDED]` **v1 filtering = player + killing-blow source/ability + preventability** (§8).

**Still open (settle during build, low-risk):**
4. **Cross-pull recurrence rollup** ("dies to X repeatedly") in M2 vs M4. (`[ASSUMPTION]`: a light
   `repeated_source` signal in M2; full aggregation later.)
5. **Active-defense source:** Buffs events vs Buffs table — settle after `[VERIFY]` of the schema.
6. **Preventability thresholds** (overkill fraction for `massive_overkill`, etc.) — tune on real
   data; owner reviews the first pass.
```
