# Pocket Raid Tools (PRT) — M2 Death Analysis Spec

**Status:** BUILT & verified (2026-06-28), revised 2026-12-19 to match the shipped code · **Owner:** Wilson
**Parent:** `docs/SPEC.md` (§4 M2, §5 WCL mapping, §6 model, §9 UI). This is the dedicated
spec the parent required before M2 code; M2 has since shipped — see §10 (all criteria met).
Sections marked **Original design** record the plan as written on 2026-06-28; **Shipped** blocks
state what the code does now. Where they differ, Shipped wins.

> Reconstruct each death and answer the analyst's real question: **what killed this player,
> and was it preventable?** — not as a black-box score, but as an explainable list of facts.

`[ASSUMPTION]` marks a default we'll run with unless you change it. `[CONFIRM]` marks a
decision to settle before/while building. `[VERIFY]` marks a WCL schema detail to confirm
against the live API at build time (never sourced from model memory — CLAUDE.md rule).
`[DECIDED]` marks a decision the owner has locked (see §11).

**Locked decisions (2026-06-28):** avoidable-mechanic classification is **deferred to M3**;
data fetch is **two-tier (lazy per-death detail)**; v1 ships **player + source + preventability**
filtering.
**Later decision (2026-07-02, comments.md #47; core followed 2026-12-19):** the log does not
establish fault, so no verdict is inferred from tool availability. Only curated no-fault deaths
carry a preventability value. See §5 and §11 for the full record.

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

**Shipped:** question 4 is answered with evidence, not a verdict. The drawer lists the defensive
auras that were active at impact, the casts before impact, and the options that may have been
ready, each with the numbers behind it. The only fault value is the curated `no_fault` (§5).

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
- Cross-pull death *aggregation* analytics ("you die to X on 60% of pulls"). `[DECIDED]` a light
  version shipped in M2 as the client-side Repeats view (§8). Fuller aggregation stays in M4.

---

## 2. User journey (parent §2 step 6, elaborated)

1. Analyst has the encounter loaded (M1). Switches to the **Deaths** tab.
2. Sees deaths grouped by pull (most-recent or worst pull first), each row: victim (class
   color + class icon), time `m:ss`, phase, killing-blow icon, overkill magnitude.
3. Clicks a death → **detail drawer** (right rail, reusing M1's drawer slot):
   - **Killing blow:** icon + name + source, amount, overkill, absorbed.
   - **Pre-death hits:** the last five hits before the fatal one, as a table of time before
     death, ability, source and damage. (Original design: a compact timeline with the victim's
     defensive casts overlaid.)
   - **Survival audit:** what was active (personal, immunity, external, raid), the casts made
     before impact, and the options that **may have been ready** (§5).
   - **Signals:** the curated no-fault note when one applies (§5).
4. From the M1 cooldown timeline, clicking a **death marker** (skull) opens the same detail —
   one death model, two entry points.

---

## 3. WCL data sources & queries

`[DECIDED]` **Two-tier fetch** to respect the 3,600 pts/hr budget (parent §5): a **cheap list
query** for all deaths, then a **scoped detail query** per death only when opened. (With 700+
deaths in a progression report this keeps both the rate-limit cost and the client payload small —
the list is light, detail is paid for only on the deaths an analyst actually inspects.)

### Tier 1: death list (original design: one batched query per encounter)
- **`report.table(dataType: Deaths, fightIDs: [...])`** → for every death: victim id/name,
  death timestamp, **killing-blow ability** (name/guid/icon), **overkill**, and a damage-taken
  summary for the death window. `[VERIFY]` exact field names/shape against the live schema —
  the table payload is opaque JSON; do not assume fields from memory.
- We already fetch `events(dataType: Deaths)` in M1 for the markers; the **table** adds the
  killing blow + overkill the events stream alone doesn't give us cleanly. Keep both: events
  for marker offsets (have it), table for blow/overkill detail.
- This tier alone powers the Deaths **list** and enriches the existing timeline skull tooltips.

**Shipped:**
- **One table query per pull** (`fightIDs: [pull]`, at most 6 in flight), because the all-fights
  table caps near 200 entries. A pull whose response has no `entries` array is an error, never an
  empty list.
- **Table entry fields in use:** `id` (report actor), `name`, `type` (class), `icon`
  (pull-scoped `Class-Spec`, the source of the spec on that pull), `timestamp`, `fight`,
  `overkill`, `killingBlow` (`name`, `guid`, `abilityIcon`), `damage` (`total`, `abilities[]`,
  `sources[]`) and `events[]`, the embedded lethal sequence. Embedded events carry nested
  `source { id, name }` and `ability { name, guid, abilityIcon }`, so an Environment hit reads as
  source `-1` / "Environment".
- **The Deaths events stream is the authority for who killed and when.** Each `death` event
  carries `killerID`, `killerInstance`, `killingAbilityGameID` and, for a delayed death, the
  `deathSaveTime` and `deathSaveAbilityGameID` of the aura that intercepted the original blow
  (for example Shroud of Purgatory). A death joins its table entry by
  `pullId:actorId:offsetMs`. A player the table omitted still gets a row from the marker, so every
  skull stays navigable. Non-player actors are skipped.
- **The table's first damage source is not necessarily the killer.** The killing blow is the
  marker's ability and source, and its amount, absorb and overkill come from the one matching hit
  (§5, Fatal hit). When no hit matches, those numbers stay empty. They are never borrowed from
  another spell.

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

**Shipped:**
- **Victim scoping.** Both streams are `events(hostilityType: Friendlies, sourceID: <victim>)`.
  WCL binds the friendly subject to `sourceID` whatever the damage direction. `Enemies` +
  `targetID` returns the victim's outgoing damage, and `Friendlies` + `targetID` returns only
  self-buffs and drops externals cast on them. This replaces the earlier build note that
  `DamageTaken` needs `hostilityType: Enemies`. Pages are followed to the end; a missing page or a cursor
  that does not advance is an error, never a shorter history.
- **Damage window.** `[death - 10s, death]` (`PRE_DEATH_WINDOW_MS`), clamped to the pull start.
  Hits at or before the victim's previous death on the same pull are dropped, so a resurrected
  player's earlier life never shows. The drawer shows the **last five** hits by time, with the
  fatal hit kept in the set (§5, Fatal hit). When the window is empty, the table's embedded lethal
  events stand in.
- **Buffs window.** Pull start to death, not the damage window. An aura applied before the window
  is still active inside it.
- **Aura ids differ from cast ids for some spells.** Taxonomy `aliases` cover most. Four pairs are
  mapped explicitly, taken from paired casts and buff streams: Rallying Cry 97462 → 97463,
  Fortifying Brew 115203 → 120954, Blur 198589 → 212800, Anti-Magic Zone 51052 → 145629. An aura
  is an effect, never an extra press.
- **Active at impact.** An aura is active if it was applied, refreshed or stacked at or
  before impact and not removed before it. WCL clears auras during death cleanup, sometimes 1 ms
  before the fatal hit, so the fatal damage event's own `buffs` snapshot (aura ids joined by `.`)
  also counts as evidence even after a removal.
- **Who cast it comes from the aura, not the nearest cast.** The aura's `sourceID` names the
  caster. In a captured Obsidian Scales (363916) death, the nearest cast in time was from player 7
  and the aura came from player 10. A personal or immunity aura whose caster is not the victim is
  shown as **External**, and as **Source unknown** when the caster is not an actor (Environment,
  `-1`).
- **Externals cast on the victim** come from the cast stream's `targetID`, which `normalizeCasts`
  now keeps. A press that buffs an ally and also logs a self-targeted event at the same instant
  (Power Infusion) is folded to the ally-targeted marker. An external cast inside the 10 s before
  impact, after the previous death, is listed as a cast unless its aura is already listed as
  active.

### Reuse, not re-fetch
The M1 cooldown service already caches the Casts + Deaths streams per `(query,variables)`.
M2's detail tier reuses those cached responses for the victim's own casts and death offsets;
only DamageTaken + Buffs are genuinely new queries. Caching is immutable-report-safe; `?fresh=1`
bypasses for live reports, same as M1.

**Shipped:** the list tier also reuses the M1 `Casts` stream, the `Deaths` events and a
`CombatantInfo` stream (raid encounters only; if it fails, only cross-pull evidence is lost).
`?fresh=1` refreshes the cached responses and writes them back instead of skipping the cache, so
the next viewer reads the repaired entry.

---

## 4. Domain model (additions to `packages/core/src/types.ts`)

Source-agnostic, mirroring the M1 shapes. The block below is the shipped model; `types.ts` is the
source of truth. What the original design had and the code does not: `hitType`,
`DefenseUse.remainingMs`, the `available_unused` state, and a preventability rollup beyond
`no_fault` and `unknown`.

```ts
/** The fatal hit. */
interface KillingBlow {
  abilityId: number; abilityName: string; icon?: string;
  sourceId?: number; sourceName?: string;      // boss/add that dealt it; -1 = Environment
  sourceInstance?: number;                     // separates two copies of one NPC
  deathSave?: string;                          // aura that delayed the death, e.g. Shroud of Purgatory
  offsetMs?: number;                           // time of impact; precedes the death time on a delayed death
  amount?: number;                             // the lethal hit, when exactly one hit matches
  absorbed?: number; unmitigated?: number;
  overkill?: number;                           // how far past 0 hp (burst size signal)
}

/** One ability's share of the death-window damage (table aggregate, list tier). */
interface DamageSourceEntry {
  abilityId: number; abilityName: string; icon?: string; sourceName?: string; total: number;
}

/** One entry in the pre-death damage sequence. */
interface DamageTakenEntry {
  offsetMs: number;                            // from pull start (consistent with CooldownUse)
  msBeforeDeath: number;                       // convenience for the drawer
  abilityId: number; abilityName: string; icon?: string;
  sourceId?: number; sourceInstance?: number; sourceName?: string;
  amount: number; unmitigated?: number; absorbed?: number; overkill?: number;
}

/** A survival tool relevant to the death. */
type DefenseKind = 'personal' | 'external' | 'immunity' | 'raid_cd' | 'absorb' | 'unknown';
interface DefenseUse {
  abilityId: number; name: string; icon?: string; kind: DefenseKind;
  state: 'active'      // aura up at impact
       | 'cast'        // pressed before impact (or cast on the victim)
       | 'possible';   // not pressed, and the evidence says it may have been ready
  fromActorId?: number; fromActorName?: string; // caster, when not the victim
  sinceLastUseMs?: number;                     // cast to impact
  cooldownMs?: number;                         // nominal taxonomy cooldown
  observedPull?: number;                       // another pull where the same build pressed it
}

/** An explainable finding. A fact with its numbers, never a score. */
type SignalSeverity = 'info' | 'warn' | 'crit';
interface PreventabilitySignal { code: string; severity: SignalSeverity; label: string; detail?: string }

/** The log does not establish preventability. Only explicit encounter exemptions are scored. */
type Preventability = 'no_fault' | 'unknown';

/** Full reconstruction of one death. */
interface DeathReport {
  key: string;                                 // `${pullId}:${actorId}:${offsetMs}`
  pullId: number; pullNumber: number;
  actorId: number; name: string; class?: string; spec?: string; role?: Role;
  offsetMs: number;                            // death time from pull start
  phase?: string;                              // phase label at the death time, from phaseTransitions
  killingBlow?: KillingBlow;
  damageBreakdown: DamageSourceEntry[];        // list tier, from the table
  recentDamage: DamageTakenEntry[];            // embedded lethal events; widened in the detail tier
  previousDeathMs?: number;                    // earlier death this pull; bounds this life
  defenses: DefenseUse[];                      // casts in the list tier, plus auras in detail
  signals: PreventabilitySignal[];
  preventability: Preventability;
  detailed: boolean;                           // detail tier merged
}

/** Encounter-level payload (list tier). */
interface EncounterDeaths {
  encounterID: number; encounterName: string;
  deaths: DeathReport[];                       // across all pulls, by pull then time
  totalDeaths: number;                         // WCL's count; the UI shows any gap
}
```

---

## 5. Preventability

The product principle (parent §1, §12): **explainable, not magic.** Each death yields a list of
facts derived from data we already have, and the UI shows the facts, never just a label.

The section has two parts that disagree on purpose. **Original design** is the verdict system
planned on 2026-06-28. **Shipped** is what the code does after the decision that the log cannot
establish fault. The original is kept so the reasoning stays
readable. Only `no_fault` ships as designed.

### Original design (superseded)

**Signals (v1):**

| code | severity | fires when | data source | shipped as |
|---|---|---|---|---|
| `personal_defensive_unused` | warn | victim's class kit has a personal defensive whose `cooldownSec` had elapsed (or never used this pull) at death | M1 taxonomy + cast timeline | `possible_defensive`, info, worded "may have been ready" |
| `immunity_available` | warn | victim had an immunity (e.g. Ice Block) off cooldown and unused | taxonomy + casts | same `possible_defensive` |
| `no_external` | info | no `defensive_external` buff active and none cast on victim in window | buffs + targeted casts | dropped |
| `defensive_active_still_died` | info | a personal defensive *was* active and they still died (burst exceeded mitigation) | active defenses | `defensive_active`, info, without the "still died" inference |
| `massive_overkill` | info | overkill ≫ victim max HP fraction → likely one-shot/unavoidable burst | killing blow | dropped; overkill shows as a number |
| `chip_death` | warn | death from accumulated small hits (no single dominant blow) → healing/defensive pacing issue | damage window | dropped |
| `repeated_source` | info | same killing-blow ability across many of this player's deaths (recurrence) | list-tier rollup | the client-side Repeats view; the server never emits the signal |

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

### Decision: no inferred blame (2026-07-02, #47; core 2026-12-19)

The `likely`, `partly` and `unlikely` verdicts were computed from tool availability and burst size.
Neither says who was at fault: the log records casts and auras, not intent, and the taxonomy's
base cooldown excludes charges, resets and modifiers.

- **UI (2026-07-02).** Only curated no-fault deaths render a verdict: a badge on the list row, the
  No-fault / Hide no-fault scope, and the curated note in the drawer. The survival audit stays,
  as facts.
- **Core (2026-12-19).** `Preventability` is `'no_fault' | 'unknown'`. Nothing else is computed.
- **No new tuning.** No overkill fraction, chip threshold or cooldown comes from model memory.
  Cooldowns are `AbilityDef.cooldownSec` from the versioned taxonomy; aura ids are the pairs
  observed in WCL (§3). Reintroducing a verdict needs a new decision and real-log evidence.

### Shipped behavior

**No-fault.** `NO_FAULT_MECHANICS` in `packages/core/src/deaths.ts` lists Dissonance, Terminate
and Naaru's Lament for L'ura. The boss matches on the encounter name or the killing-blow source
("Midnight Falls" is the encounter; many of these are sourced to "Environment"), and the ability
matches by name. A match sets `preventability: 'no_fault'`, replaces the signals with the curated
note, and suppresses `possible` options and `readiness_unknown`. Other encounters are not curated
(`docs/TODO.md`).

**Fatal hit.** The marker names the victim, ability and killer. Among the victim's hits for that
ability, source and source instance:
- with no death save, the fatal hit is the latest one with overkill, the larger overkill winning a
  tie at the same instant;
- with a death save, the intercepted hit shows no overkill in the captured logs, so the fatal hit
  is the single damaging hit at the logged trigger time. Two damaging hits at that instant (a full
  absorb beside it is common) leave the amount unknown instead of choosing one.

The killing blow takes the hit's source, time, amount, absorb, unmitigated amount and overkill.
Other simultaneous hits stay separate rows. The M3 damage timeline links the same hit by the same
rule (`fatalImpact`), so the two views agree.

**Delayed deaths.** `killingBlow.offsetMs` is the time of impact and `offsetMs` is the death time,
which can be later by the length of the save. Hits after impact are not shown. Defenses, casts and
`sinceLastUseMs` are measured to impact, and the aura snapshot comes from the impact hit. The
drawer says the save delayed death by the difference.

**One life.** A resurrection on the same pull creates a second death. `previousDeathMs` bounds each
life: earlier hits, auras and external casts are left out, and a press from an earlier life is not
listed as a cast this life. It still counts for cooldown arithmetic, because the cooldown kept
running.

**Defense evidence** (`survivalAudit`, list tier from casts and builds, detail tier adds auras):
- `active`: the aura was up at impact (§3). The aura is not counted as a press.
- `cast`: the victim pressed a personal defensive or immunity this life, before impact, and it
  does not qualify as `possible`, usually because the nominal cooldown had not elapsed. With no
  cooldown in the taxonomy, only presses within 10 s of impact are listed.
  External casts on the victim are `cast` rows naming the caster.
- `possible`: not pressed, not active, and one of two pieces of evidence holds (below). The label
  is "Possibly ready" and the drawer notes that charges and cooldown resets can change readiness.
  - The last press this pull was at least `cooldownSec` before impact. The comparison is exact:
    120.000 s since a 120 s cooldown is possible, 119.999 s is a cast.
  - It was never pressed this pull, and the same player pressed it on another pull with an
    identical talent build (see Per-pull eligibility).
- Never `possible`: consumables (a Healthstone press does not establish inventory), a death with
  no known spec, no matched fatal hit (so no impact time), a no-fault death, an ability with no taxonomy cooldown, and a
  hero-talent ability unless the player's hero spec on that pull is confirmed as the ability's.

**Per-pull eligibility.** Spec and talents change between pulls, so eligibility is decided per
death:
- The kit is `eligibleKit` for the class, the spec on that pull (from the table icon) and the hero
  spec. A Shadow ability is not offered to a Discipline priest, and category overrides (a healer
  category for one spec) are applied before kind is assigned.
- A talent entry is not a spell id, and one talent can replace another button. So an uncast option
  needs a successful press by the same actor on another pull whose `CombatantInfo` matches on spec
  and on every `nodeID/id/rank` talent entry (order ignored). A different spec, actor or rank, or
  missing build data, gives no evidence. `observedPull` names that pull.

**Uncertainty.** The audit never turns missing evidence into a finding. When it has no `possible`
option for a death that is not no-fault, it emits `readiness_unknown` (info), and the detail
drawer reads "Defensive readiness unknown". That line means the log could not show readiness. It
does not mean the player had nothing available. The list tier has no aura data, so a `possible`
row there can still turn out to be active once the detail tier loads.

**Signals now emitted:** `no_fault`, `possible_defensive`, `defensive_active` and
`readiness_unknown`, all `info`. `warn` and `crit` are unused.

**Repeats.** Recurrence is counted in the web client (`DeathsView`), not the server. A pattern is
one player and one killing-blow ability. Its count is the number of distinct pulls, so a
resurrected player dying twice on one pull is one pull. First deaths counts the pulls where the
death was the pull's first by time. Spell ids that share a name are told apart as "name #id".
Counts are computed before filters apply, and the Repeats view lists patterns with two or more
pulls. The drawer steps through deaths to the same ability.

---

## 6. Server & core changes

**Shipped:** core holds `deaths.ts` (list and detail builders, fatal-hit resolution, the no-fault
list), `survival.ts` (the audit and build evidence), `kit.ts` (`eligibleKit`) and `deathRecord` in
`normalize.ts`. `normalizeCasts` keeps `targetId`. The server's `services/deaths.ts` orchestrates
both tiers on top of `cooldowns.ts` (`fetchEvents`, `getDeathsByPull`). The queries are
`DEATHS_TABLE_QUERY` and `TARGET_EVENTS_QUERY` (§3). The web client is `useEncounterDeaths` (list
and per-death detail cache), `DeathsView` and `DeathDrawer`. The original plan follows.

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

**Shipped:** both routes take `?difficulty=N` (a boss shares one encounterID across difficulties,
so the encounter is `(encounterID, difficulty)`; with none given, the highest difficulty pulled
wins) and `?fresh=1`. The key must match `pullId:actorId:offsetMs` with all three numeric. The
list tier returns casts-based `defenses` and the `readiness_unknown`, `possible_defensive` and
`no_fault` signals, and `recentDamage` holds the table's embedded lethal events rather than being
empty. The detail call loads the list for that pull only, then adds the damage window and auras.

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

**Shipped (differences from the plan above):**
- **List.** One row per death, newest pull first. Columns: pull, order within the pull (1st,
  2nd, ...), time to a tenth of a second, phase, player, killing blow, source, hit, overkill and
  the number of pulls where the same player died to the same ability. Pages of 50. A banner shows
  when WCL's death count exceeds the loaded list.
- **Views.** Deaths, Latest pull and Repeats (§5). Repeats groups a player and killing blow, with
  pulls, first deaths and matching deaths, and expands to the deaths behind it.
- **Filters.** The player comes from the roster rail. The rest are a multi-select **Killed by**
  ability filter, **First deaths per pull** (hide each pull's deaths after the Nth by time, to cut
  the trailing deaths after a wipe is called) and the scope All / No-fault / Hide no-fault. The
  preventability filter is the no-fault scope only. All of it runs on the list tier.
- **Drawer.** Killing blow with hit, absorbed and overkill; the death-save note on a delayed
  death; the curated no-fault note; a **Compare damage** button that opens that ability in the
  damage view; the same-player, same-ability step buttons; the last five hits as a table (the
  fatal one marked, time before death to the millisecond); and the defense lists headed "Active at
  impact", "Casts before impact" and "Possibly ready". The pre-death strip is a table, not a mini
  timeline. Severity glyphs and the signal list were not built, because every signal is `info`.
- **Timeline integration.** A skull opens the death by its exact key, and so does a link
  (`/<code>/encounter/<id>/<difficulty>/deaths/player/<actor>/death/<key>`). The key is matched
  exactly and never falls back to another death.
  Cross-highlighting between the two views was not built.
- **Loading.** The list loads when the Deaths tab is active or a death is open. Detail is cached
  per death for the session, a response from before a refresh is dropped, and a failure offers a
  retry.

---

## 9. Build sequence

Steps 1-7 are done. Step 5 shipped without thresholds or a verdict rollup (§5).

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
   against real deaths in the test report. *(Superseded by the §5 decision.)*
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

**How the checks read after the 2026-12-19 revision** (the checks above are unchanged):
- Check 3: active defenses come from victim-scoped aura events and the fatal hit's buff snapshot,
  and the casters come from the aura source (§3). "Available-but-unused" is now "possibly ready"
  (§5). Absorb shields appear as absorbed damage on the hit, not as a defense kind.
- Check 4: the only rollup label shown is No-fault, with its note. Every other death shows its
  evidence rows without a label.
- Check 5: thin coverage shows "Defensive readiness unknown" (`readiness_unknown`), never a
  verdict.

**Build notes (deltas from the plan):**
- The Deaths *table* already embeds `killingBlow`, `overkill`, a damage breakdown, and a short
  lethal-event sequence — richer than expected, so the list tier needs no separate damage query.
- The all-fights table **caps at ~200 entries**, so the list tier queries **per-fight** for
  complete coverage (722 vs a capped 200).
- **Corrected 2026-06-28 (5b75d49):** victim-scoped `DamageTaken` and `Buffs` use
  `hostilityType: Friendlies` + `sourceID: <victim>` (§3). The first build's `Enemies` scoping
  returned the victim's outgoing damage. Some deaths (DoT/delayed) have an empty 10s window → fall
  back to the embedded events.
- The **list tier** builds its cast evidence from casts + taxonomy + builds, with no buffs. The
  detail tier adds auras, which can mark a list-tier `possible` option as `active` (§5). The
  list-tier verdict computation this note described no longer exists.

---

## 11. Decisions

**Locked (2026-06-28):**
1. `[DECIDED]` **Avoidable-mechanic classification → deferred to M3.** M2 surfaces what hit you
   and how hard, plus tool-usage signals, but won't label a specific ability "avoidable."
2. `[DECIDED]` **Two-tier fetch.** Light `/deaths` list + lazy `/deaths/:deathKey` detail (§7).
3. `[DECIDED]` **v1 filtering = player + killing-blow source/ability + preventability** (§8).

**Later decisions:**
7. `[DECIDED]` **No inferred blame (2026-07-02, comments.md #47).** The UI shows a fault value only
   for curated no-fault deaths and keeps the survival audit as facts. Core followed on 2026-12-19:
   `Preventability` is `no_fault | unknown`, and the `likely`, `partly` and `unlikely` verdicts and
   their signals no longer exist. The Player Summary page follows the same trim
   (`docs/SPEC-PLAYER-SUMMARY.md`). Settles item 6 and amends item 3's "preventability" filter to
   the no-fault scope.

**Open items settled while building:**
4. **Cross-pull recurrence** → client-side Repeats view over player + killing blow + distinct
   pulls (§5, §8). No `repeated_source` signal is emitted. Fuller aggregation stays in M4.
5. **Active-defense source** → Buffs **events**, victim-scoped, pull start to death, plus the
   fatal hit's buff snapshot (§3).
6. **Preventability thresholds** → dropped with the verdicts. No overkill fraction or chip
   threshold ships, and none is to be set from memory (§5).
