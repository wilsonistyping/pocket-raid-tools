# Pocket Raid Tools (PRT) — Keystone Compare Spec

**Status:** **BUILT v1 (2026-07-18)** — **performance exception recorded** (§8 p95 criterion left
unchecked, §11 follow-up): the default board's segment focus meets the < 100ms budget; its lane filter
straddles the boundary; the maximum (n=25) board exceeds it. n=10 is the default; **n=25 remains a
supported production route**. Steps 1–10 shipped and tested (196 server + 74 web tests; critical
contracts mutation-verified, including production wiring boundaries).
Spec history: v7 signed off 2026-07-15; v5 rejected for seven contracts (→ v6), v6 for four more
(→ v7), four localized corrections folded into v7 at sign-off (§10). **Owner:** Wilson
**Parent:** `docs/SPEC.md` (§1 vision, §5 WCL mapping, §9 UI) and `docs/SPEC-MPLUS.md` (the built
single-run keystone view this extends).

> Pick a dungeon in the current M+ pool and a class/spec, and see how the top-ranked players of that
> spec spend their offensives, defensives, and utility over a whole keystone run, so you can compare
> where they send cooldowns. Zoom into any one key for the by-pull, five-player view.

`[VERIFIED 2026-07-14/15]` measured live (probes: `apps/server/scripts/phase0-mplus-compare.ts`,
`phase0b-deaths-and-spec.ts`; raw in ignored `data/phase0/`; sanitized fixtures in
`apps/server/test/fixtures/wcl/`). `[ASSUMPTION]` a default we run with unless changed.

---

## 1. Goal & scope

**In scope (v1):**
- A top-level **Keystone Compare** mode, not tied to a pasted report. Pickers: dungeon (current
  season), class/spec, dps/hps metric.
- **Compare board:** rows = ranked runs in WCL's own order, each a whole keystone run aligned at run
  start, showing **only the ranked player's** casts and deaths, with that run's per-pull segment
  bands. No enemy row, no other four players.
- **Your own run:** add a log, select run + player, render as a highlighted pinned row.
- **Drill-in:** tap a key for that run's five-player by-pull timeline (`SPEC-MPLUS.md`).
- The **class/spec-eligible** kit filter (no hero-tree scoping; §3).
- Runtime discovery of the season pool.
- Honest partial results: unusable rows skipped with a reason, the board backfills, every bound
  reports what it truncated.

**Out of scope (deferred):** cross-run boss/segment snapping; manual curation of ranked rows;
fastest-time and io-score pools; whole-comp board comparison; in-game-note export; cross-region and
historical seasons; role-aware metric defaulting; **hero-spec scoping** (own bug:
`docs/BUG-HERO-SPEC-DETECTION.md`); the Lorrgs cooldown-availability glyph and cross-row marker.

**Locked decisions:**
1. **Curation: auto only**, plus one own-run slot.
2. **Row selection: WCL's own order** (key level, then throughput), never re-sorted.
3. **Dedupe key = `(code, fightID, character)`** `[FIXED v6]`. v5 said `(code, fightID)`, which
   **collapses two same-spec players from the same run** and contradicted both this decision and its
   own acceptance criterion. **A run reference is not a row identity.** See §3.
4. **Metric: dps or hps**, selecting which throughput WCL ranks within a level. Copy never says
   "top DPS".
5. **Alignment: at run start.** No cross-run snapping in v1 (§9 fallback).
6. **Anchor your own run.**
7. **No enemy ability rows on the board**; per-pull segment bands stay.
8. **Single spec, current season.**
9. **No hero-spec scoping.** Compare is not blocked on that bug.

---

## 2. User journey

1. Open **Compare** from the nav (no report needed).
2. Pick dungeon, class, spec, metric (dps default). The board fills in WCL's order.
3. Read down the rows. A footer reports honestly, e.g. "12 rows, 3 skipped (private or archived),
   scanned 140 ranking rows, stopped at the scan cap."
4. Paste your own log, pick the run, then your character, and it pins as a highlighted row.
5. Filter to Defensives or one lane in under 100ms.
6. Tap a key for its five-player by-pull view. Back restores the board.
7. Phone-first: opens at a ~120s window; the rail moves the window (§6 jump semantics).

---

## 3. WCL data mapping

### Season discovery: difficulty 10 is a discovery constant `[HONEST CONTRACT, FIXED v6]`

v5 claimed "never hardcode difficulty 10". **That was false**: the probe finds M+ zones *by*
`d.id === 10`, so the design has no non-hardcoded way to recognise which difficulty means keystone.
It only reads the *selected* zone's value after using 10 to find it, which is circular.

**The honest contract:** **WCL difficulty id `10` is a verified discovery constant.** No WCL field
identifies a zone as Mythic+; the name is `"Dungeon"` (not "Keystone"/"Mythic+"), so name matching is
worse, not better.

- **`[VERIFIED]`** Rule: `worldData { zones { id name frozen difficulties { id name } encounters { id
  name } } }` → the **unfrozen zone whose `difficulties` contains id 10**. Of 42 zones, 14 carry it
  and 13 are frozen, leaving exactly **zone 47 "Mythic+ Season 1" (Midnight)**, 8 dungeons.
- Downstream, pass the **selected zone's own difficulty value** (`season.difficulties[0].id`) rather
  than re-hardcoding 10 at each call site. Every M+ zone had exactly one difficulty: `{id: 10, name:
  "Dungeon"}`.
- **`[VERIFIED 2026-08-20]` "Exactly one unfrozen" is a steady-state rule, not a permanent one.**
  WCL does not freeze a season's zone when the next season opens: zone **55 "Mythic+ Season 2"** and
  zone **47 "Mythic+ Season 1"** were both unfrozen for at least the first days of Season 2. So the
  rollover window is a normal state that discovery must survive, not an anomaly.
  - **>1 unfrozen: break the tie on evidence.** Fetch `reportData { reports(zoneID:) { data {
    startTime } } }` per candidate and take the zone logged most recently. On 2026-08-20 zone 55 had
    logs from that morning and zone 47 nothing newer than 2026-08-10. Prefer this over "highest zone
    id", which is an assumption about WCL's id allocation rather than an answer to the question.
  - `reports()` is **NOT ordered by start time** (zone 55 returned 07:02, 12:03, 10:50). Take the
    **max** of the page, never the first row.
  - The tiebreak costs one cheap query per candidate and **only during a rollover**; the
    single-unfrozen-zone path short-circuits before it and stays free.
- If the constant itself ever breaks, discovery yields **0** unfrozen zones, or >1 with **none
  logged**. **Fail loudly** with that count; never guess.
- Dungeon `encounterID`s are synthetic and non-contiguous (10658 Pit of Saron, 112526 Algeth'ar
  Academy, 361753 Seat of the Triumvirate). Always discover.
- **`[VERIFIED]` Pickers:** `gameData { classes(zone_id: <seasonZone>) { id name slug specs { id name
  slug } } }` → all **13** classes and specs (incl. **Devourer**, a Demon Hunter spec). `GameSpec`
  exposes **no role** → role-aware metric defaulting stays deferred. The taxonomy fallback is
  deleted (it could silently omit a spec with no tracked ability; Devourer makes that concrete).

### `characterRankings`

`worldData.encounter(id).characterRankings(className, specName, metric: dps|hps, difficulty, page)`.
`className` is the space-less WCL token (`DemonHunter`). **Cost: 1 pt / 100-row page, ~220ms.**

- **`[VERIFIED]` `report { code, fightID }` is the whole keystone fight.** Entry #1
  (+24, 268,089 dps) → `dGhgbkAz2NpW1QR3` fight 14, confirmed by REPORT_QUERY: full run, 10
  `dungeonPulls`.
- **`[VERIFIED]` Order is bracket-aware, not DPS-ordered:** +24 @ 268,090 ranks **above** +23 @
  272,198. Consumed as-is, never re-sorted.
- **`[VERIFIED]` Envelope:** `{ page, hasMorePages, count, rankings }`; `count` is the **page
  length** (100), not a total. No "N of M" label is possible (§5 scan accounting).
- **`[VERIFIED]` Entry fields** (100/100 unless noted): `name`, `class`, `spec`, `amount`,
  `duration`, `startTime` (absolute epoch ms), `report { code, fightID, startTime }`,
  `server { id name region }`, `bracketData` (key level), `hardModeLevel` (also key level),
  `affixes`, `medal`, `score`, `faction`, `leaderboard`; `guild` 69/100.
- **`[VERIFIED]` Named rows have no `rank`** → rank is **positional** (page offset + index). Only
  hidden rows carried one.
- **`[VERIFIED]` Anonymous rows carry `hidden: true`** and an unfetchable **`a:`-prefixed** code
  (`a:AGb1cBWVpZTF7Cd3`), no `server`. 4/300. **Detect on `hidden === true`**, not on the name.

### Row identity and dedupe `[FIXED v6]`

**The identity is the row, not the run:**

```
dedupeKey = (code, fightID, character.name, character.server, character.region)
```

Two players of the selected spec in one group share `(code, fightID)` and **must both render**
(locked decision #3). v5's `(code, fightID)` key would have deleted one of them.

**This is close to, but not the same as, `rowId`** (v6 wrongly said "exactly"). Dedupe runs on
**ranking rows, pre-resolution**, so it keys on **character identity**; `rowId` is built
**post-resolution** and uses the **resolved numeric `actorId`**. They are different keys computed at
different stages, and conflating them would imply dedupe can wait for resolution, which would spend
quota on rows it then discards.

### Two dedupe boundaries, not one `[REVISED step 5/6]`

v6 implied the pre-resolution pass alone prevents every `rowId` collision. **It does not, and by
design.** The unknown-identity policy above deliberately **preserves** rows it cannot identify, so
two preserved candidates can later resolve to the **same `(code, fightID, actorId)`** and mint the
same `rowId`, i.e. a duplicate UI key.

That is not a flaw in the policy; it is the policy working. The two boundaries answer different
questions:

| Boundary | Stage | Key | On uncertainty |
|---|---|---|---|
| **1. Candidate dedupe** (`dedupeRankings`) | pre-resolution | `(code, fightID, character)` | **Preserve.** We cannot prove two unidentified namesakes are one person, and deleting a real row is worse than showing a duplicate. |
| **2. Entry dedupe** (`dedupeEntries`) | post-resolution | `rowId` = `(code, fightID, actorId)` | **Collapse.** Resolution *removed* the uncertainty: the same actor in the same fight is the same row, now proven rather than guessed. Keep the earlier WCL-ranked entry. |

So boundary 1 never deletes on a guess, and boundary 2 collapses only on proof. A duplicate `rowId`
must never reach the client.

Phase 0 evidence (300 rows, 3 pages, Pit of Saron / Havoc; 234 unique named characters, 56 repeats):

| Check | Result |
|---|---|
| Same character, **same bracket**, named | **0** |
| Same character, exact same `(code, fightID)` | **0** |
| Same character, different codes, **overlapping** windows (multi-upload) | **0** |
| Same character, different brackets (separate attempts) | **77** (all of them) |
| Two **different** same-spec characters sharing one run | **0** (possible in principle; unobserved) |

**The sample is consistent with WCL emitting at most one entry per (character, bracket)**, under
which a character's same real run cannot appear twice. (v6 stated this as fact; §3 elsewhere admits
the evidence is inductive, so the claim is scoped to the sample.) On that basis the multi-upload
machinery designed across three review rounds (`RowCandidate.refs`, `refCount`, rank-ordered ref
fallback, the overlap identity rule, the A/B/C branch tree) had nothing to operate on and is
**deleted**.

Dedupe on the full key is therefore a **safety net, not a mechanism**: with zero exact duplicates
observed, its only job is preventing a `rowId` collision. Deliberately **not** keyed on
(character, bracket): if WCL ever returns two same-bracket entries with different refs, those are
most plausibly **legitimate separate attempts**, which decision #3 says to keep. **Preserve both,
emit telemetry, revisit only with evidence.** The failure mode must be a visible duplicate, never
deleted data.

*Inductive limit:* one dungeon, one spec, 300 rows. `startTime`/`duration` stay on `RankingMeta` for
labeling and disambiguating repeat characters, not identity.

**Incomplete identity never dedupes `[step 5]`.** The parser tolerates a missing realm, and a name
alone does not identify a person (cross-realm namesakes are real). So `characterKey` is **null**
when server or region is absent, and a null key means **do not dedupe this row**. Substituting a
placeholder realm would collide two unknown-realm namesakes in one run onto a single key and
silently delete one, inverting the governing rule: **uncertainty must produce a visible duplicate,
never deleted data.** Identity keys are serialised with `JSON.stringify` over a tuple rather than a
delimiter, since names are opaque input and a hand-rolled separator invites collisions.

**Field domains are validated, not merely typechecked `[step 5]`.** "Finite number" is not
validation: a fractional/zero/negative `fightID`, a key level of `-3`, or negative throughput are
all finite and all impossible, and accepting one turns a malformed row into a real, **paid** report
resolution that can only fail. `fightID` and `keyLevel` must be positive integers, `amount`
non-negative (0 dps is legitimate), and timing strictly positive or omitted.

### Actor resolution: fast path verified

- **`[VERIFIED]`** `REPORT_QUERY` already returns `fights { friendlyPlayers }` and `masterData {
  actors { id name type subType } }`. For the tested row, `friendlyPlayers` = 5 and a **name + class**
  match within them yielded **exactly 1** actor (`id: 4`). **No `playerDetails` call needed.**
- **`playerDetails` is an ambiguity-only fallback.** `masterData.actors` carries **no server field**,
  and cross-realm characters can share a name, so name-only matching is not an identity contract. If
  the match count is **≠ 1**, fall back to fight-scoped `playerDetails` for server/region.
  (Live data had no collision: 234/234 unique. The fixture for this case is **synthetic** and labeled
  so.)
- **`[VERIFIED]` Scope events by numeric `sourceID`, never `source.name`** (cross-realm ambiguity;
  escaping; live Unicode names 보오롱 / Mikæl / Vändest).

### Death scoping `[VERIFIED 2026-07-15, Phase 0b]`

v5 asserted sourceID-scoped deaths from a probe that returned **0 events on a run where the player
never died**, which proved cost, not correctness. Re-measured on fight 4 of `dGhgbkAz2NpW1QR3`
(9 deaths; victim actor 1 died 3x):

| Approach | Raw rows | After local `targetID` filter | Verdict |
|---|---|---|---|
| a) unscoped + local filter (**ships today**, [`cooldowns.ts:367`](../apps/server/src/services/cooldowns.ts#L367)) | 9 | 3 | reference |
| b) **`sourceID`-scoped** | **3** | 3 | **EFFECTIVE** |
| c) `targetID`-scoped | **9** | 3 | **IGNORED by the server** |

**Beware the shape:** a death event is `{ type: 'death', sourceID: -1, targetID: <victim>, killerID:
<killer> }`. The **payload's** `sourceID` is `-1`, yet the **`sourceID` argument** scopes to the
dying actor. Argument semantics and payload semantics differ. Conversely the `targetID` **argument is
silently ignored** (returns all 9), and only "passes" if you also filter locally, which is exactly how
an ignored arg masquerades as working. **Judge scoped params on raw row counts.**

**Contract:** a board row fetches deaths **`sourceID`-scoped** to its actor (1 pt, verified
effective), and still reads the victim from **`targetID`** in the payload. The shipped
`getEncounterCooldowns` path is unchanged.

### Own-run spec resolution `[FIXED v7]`

Spec cannot come from `ReportMeta`: [`report.ts:186`](../apps/server/src/services/report.ts#L186)
hydrates scope with `playerDetails` over **all** fights, so a spec-swapper resolves to "multi" and
spec is **deliberately dropped** (report.ts:118, 139) — precisely the case this flow must handle.

**`[VERIFIED]` Do NOT compare `specID` to the picker: the id spaces differ.** v6 proposed
CombatantInfo's `specID`, but:

| Source | Havoc is | Space |
|---|---|---|
| CombatantInfo events | **577** | canonical game spec id |
| `gameData.classes(zone_id:)` (the picker) | **1** | **per-class-local** (Havoc 1, Vengeance 2, Devourer 3) |

Comparing them is meaningless, and v6 never defined a mapping. Bridging via the Raidbots
`specId → className/specName` dataset would work (`RaidbotsSpec` carries all three, and
`talents.ts` already joins on `specId`), but it adds an external-dataset dependency and a failure
mode for nothing, because:

**`[VERIFIED]` Fight-scoped `playerDetails` returns spec NAMES directly.**
`playerDetails(fightIDs: [fightID])` yields, per player:

```json
{ "name": "…", "id": 4, "specs": [{ "spec": "Havoc", "count": 1 }], "icon": "DemonHunter-Havoc" }
```

`specs[].spec` is the spec **name** and `icon` is a `Class-Spec` token. `report.ts` already has
`specFromIcon`/`classFromIcon` for this shape. Cost **2.01 pts / ~92ms**. The all-fights call at
report.ts:186 collapses swappers only because of its **fight scope**, not its shape.

**Normalization rule (the two sources differ on multiword specs):**

| Compare | Against | Normalization |
|---|---|---|
| `specs[].spec` (e.g. `"Beast Mastery"`) | picker `spec.name` (`"Beast Mastery"`) | **none**, compare as-is |
| `specFromIcon(icon)` (e.g. `"Hunter-BeastMastery"` → `"BeastMastery"`) | picker `spec.name` | **strip whitespace**: `spec.name.replace(/\s+/g, '')` |
| `classFromIcon(icon)` (`"Hunter"`) | picker `class.slug` (`"Hunter"`) | none (both space-less WCL tokens) |

Prefer `specs[].spec`; use the icon only as a fallback, and only with the whitespace strip. **The
Havoc fixture cannot expose this** (single word), so a **Beast Mastery-style unit case is required**
(§7). Live multiword specs today: Beast Mastery.

**Two-stage flow:**
1. `GET /api/mplus/own-run?code` → the report's keystone runs (from base metadata, §5; no per-fight
   spec yet).
2. `GET /api/mplus/own-run/players?code&fightID` → one **fight-scoped `playerDetails`**; returns
   **every** `friendlyPlayer` with a **resolved class and spec name**. It takes **no class/spec
   parameter and does no filtering** (v6's signature claimed to filter by a spec it was never
   given). The client shows all five and highlights matches, which is also friendlier when the log
   holds no player of the selected spec.

`/pinned-run` validates the actor's spec against the **same fight-scoped source**, never
`ReportMeta`, so a spec-swapper is accepted correctly. This is a **real added query** in the cost
model (§5). CombatantInfo is **not needed by Compare at all**; it remains only the hero-spec bug's
repair path.

### Hero spec: excluded (own bug)

Dead in production for two independent reasons: `PLAYER_DETAILS_QUERY` never requests
`combatantInfo` (absent 0/5), and even with `includeCombatantInfo: true` (5/5) `combatantInfo.talents`
is `[]` because modern WCL puts selections in `talentTree` as **trait-entry ids**, while
[`detectHeroSpec`](../packages/core/src/heroTalents.ts#L55) matches **spell** ids/names. Repair needs
the existing Raidbots join plus fight-scoped semantics, for **one** gated ability (Celestial Conduit,
the only `HERO_SPECS` entry). **Compare ships without hero scoping.** Full analysis:
`docs/BUG-HERO-SPEC-DETECTION.md`.

### Access and failure modes

**Private** reports unreadable (client-credentials = public only). **Unlisted** reports **are**
readable by code and are not a failure. **Archived** reports can fail on event fetch though the
ranking row exists. **Hidden** rows carry `hidden: true` + an `a:` code that cannot be fetched. Each
is a **per-row skip with a reason**, never a board failure.

### Reuse reality

`getEncounterCooldowns` cannot serve a board row: at
[`cooldowns.ts:288`](../apps/server/src/services/cooldowns.ts#L288) it builds
`fightIDs = encounter.pulls.map(f => f.id)`, i.e. **every run of that dungeon in the report** (the
tested report holds **11 keystone runs**), plus all five players' casts, all deaths, roles, and enemy
casts. A row needs one fight, one actor, no enemies. §5 specifies the shared builder.

---

## 4. Domain model (`packages/core`)

```ts
/** Provenance is a union: a pinned run is often unranked and cannot carry rank/amount. */
export type CompareSource =
  | { kind: 'ranked'; ranking: RankingMeta }
  | { kind: 'pinned' };

export interface CompareEntry {
  /** UI identity AND the dedupe key's rendering: `${code}:${fightID}:${actorId}`. */
  rowId: string;
  source: CompareSource;
  run: CompareRunMeta;
  player: PlayerPullTimeline;   // existing core shape; the ONE player
}

export interface RankingMeta {
  code: string;
  fightID: number;
  rank: number;              // positional; WCL provides none on named rows
  keyLevel: number;          // `bracketData`
  character: CharacterRef;
  amount: number;
  metric: 'dps' | 'hps';
  /**
   * Absolute epoch ms / duration. Display only: they disambiguate one character's repeated
   * attempts in the UI. NOT identity (§3).
   *
   * `[OPTIONAL, revised at step 5]` v6 declared these required. They are optional because the
   * payload is opaque and mutable, nothing downstream depends on them (resolution keys on
   * code+fightID), and dropping an otherwise-valid row over a cosmetic field is the wrong trade.
   * Live data has them 100/100, so this only bites if the shape shifts. A nonsensical value
   * (<= 0) is omitted rather than shown. **UI fallback (§6):** a row with no timing disambiguates
   * by rank, which is always present.
   */
  startTime?: number;
  durationMs?: number;
}

export interface CharacterRef {
  name: string;
  server?: string;
  region?: string;
  class: string;
  spec: string;
  // No heroSpec: unavailable in production (§3).
}

export interface CompareRunMeta {
  code: string; fightID: number;
  dungeon: { encounterID: number; name: string };
  keystone: KeystoneInfo;     // existing
  segments: SegmentMarker[];  // existing
  durationMs: number;
}

export interface CompareBoard {
  dungeon: { encounterID: number; name: string };
  class: string; spec: string; metric: 'dps' | 'hps';
  season: { zoneId: number; name: string; difficultyId: number };
  entries: CompareEntry[];
  scan: {
    loaded: number;
    skipped: SkippedRow[];
    rowsScanned: number;
    candidatesResolved: number;
    predictedPointsSpent: number;
    hasMorePages: boolean;
    stoppedBy: 'satisfied' | 'row_cap' | 'candidate_cap' | 'cost_cap' | 'deadline' | 'aborted' | 'exhausted';
  };
}

export interface SkippedRow {
  rank: number; code?: string; fightID?: number;
  reason: 'hidden' | 'private' | 'archived' | 'no_actor' | 'fetch_failed' | 'timeout';
}
```

**Dedupe key** is `(code, fightID, character.name, character.server, character.region)` (§3), i.e.
the tuple `rowId` renders. `actorId` stays **numeric**
([`CooldownUse.actorId`](../packages/core/src/types.ts#L373)); only string UI keys are namespaced.
No `refs`, no `refCount`, no `RowCandidate`, no `duplicate_run` skip reason.

---

## 5. Server (`apps/server`)

### Cache TTL

| Data | Policy |
|---|---|
| Completed report meta + events | Immutable (today's behavior) |
| Season/zone/class discovery | TTL ~24h `[ASSUMPTION]` |
| Rankings pages | TTL ~10 min `[ASSUMPTION]` |

No migration: `cache.created_at` already exists ([`db.ts:17`](../apps/server/src/cache/db.ts#L17))
and `getCache` ignores it. Add `getCache(key, maxAgeMs?)` (select `created_at`; `last_used_at` is
recency-of-use, the wrong clock) and `wclRequest(..., { ttlMs })`. **Default undefined = immutable =
byte-identical today**, so no call site changes. db.ts edit ⇒ **restart-the-server gotcha**.

### Scoped builder

```ts
buildCooldowns(code, {
  fightIDs: number[],       // encounter path: all pulls. Board: exactly one.
  sourceActorId?: number,   // board: one player, by numeric id (casts AND deaths, §3)
  includeEnemies: boolean,  // board: false
  includeDeaths: boolean,
  includeRoles: boolean,
  signal?: AbortSignal,
  fresh?: boolean,
})
```

`getEncounterCooldowns` becomes a wrapper passing the encounter's full fight list, preserving
batching, cost, and cache keys (regression gate, §8). **`REPORT_QUERY` overfetch is accepted**
(1.01 pts): the fight list, `friendlyPlayers`, keystone fields and `dungeonPulls` are all needed, and
it is **one cached query per code, shared by every row from that report**.

### Base metadata path `[NEW v7]`

**v6's cost model was wrong because `getReportMeta` is not free.** It **always** calls
`getPlayerScopeMap` ([`report.ts:186`](../apps/server/src/services/report.ts#L186)), which issues
`PLAYER_DETAILS_QUERY` **over every fight in the report** ([report.ts:129](../apps/server/src/services/report.ts#L129)).
So a board built on `getReportMeta` pays `playerDetails` (**2.01 pts**) on **every cold report**,
contradicting v6's "no `playerDetails` on the fast path". Cold 25-row across unique reports is
**~128 pts, not 78**.

A board row **does not need player scope at all**: the ranking already supplies class and spec, and
actor resolution uses `friendlyPlayers` ∩ `masterData.actors` (§3). So:

- Add a **base metadata path** that skips scope hydration:
  `getReportMeta(code, { hydratePlayerScope: false })`. **`hydratePlayerScope: true` stays the
  default**, so every existing caller is unchanged by omission.
- **It does not issue "`REPORT_QUERY` only."** `getReportMeta` also calls `getAffixRefs`
  ([report.ts:202](../apps/server/src/services/report.ts#L202)), which issues **`AFFIXES_QUERY`**
  ([report.ts:61](../apps/server/src/services/report.ts#L61)) whenever the report has affixes, which
  every keystone report does. Its variables are `{}`, so it is **one global cache key**: debited
  **once globally when uncached** (§5 table), not per report.
- **Existing views keep today's behavior** by taking the hydrating path unchanged (regression gate).
- **Test the contract as "no `playerDetails`", not "only `REPORT_QUERY`"** (the latter is false):
  assert that building a board row issues **no `playerDetails` request** (stubbed `wclRequest`
  records the query families it sees).
- Own-run stage 2 and `/pinned-run` still pay a **fight-scoped** `playerDetails` (§3). Its variables
  differ from the all-fights call, so it is a **separate cache entry and a separate debit**.

This restores the ~78-point cold board and is the difference between a 25-row board fitting under
the 150-point cap and being truncated by it.

### Endpoints

- `GET /api/mplus/season` → dungeon pool + classes/specs + `difficultyId` (TTL-cached).
- `GET /api/mplus/rankings?dungeon&class&spec&metric&page` → `RankingMeta[]` + `hasMorePages`.
- `GET /api/mplus/compare?dungeon&class&spec&metric&n=` → `CompareBoard`. **Server owns the
  scan/backfill loop**; no client run list.
- `GET /api/mplus/own-run?code` → the report's keystone runs, from **base metadata** (stage 1, §3).
- `GET /api/mplus/own-run/players?code&fightID` → **every** `friendlyPlayer` with a **resolved class
  and spec name**, from **fight-scoped `playerDetails`** (stage 2, §3). **No class/spec parameter and
  no server-side filtering**; the client highlights matches.
- `GET /api/mplus/pinned-run?code&fightID&actorId&dungeon&class&spec` → `CompareEntry` with
  `source.kind === 'pinned'`. Rejects unless **all** hold: fight is a keystone run (the season's
  difficulty); it belongs to the selected dungeon; the actor is in that fight's `friendlyPlayers`;
  and the actor's **fight-scoped** spec (**fight-scoped `playerDetails`**, never `ReportMeta`)
  matches the selection.
- Drill-in reuses `GET /api/reports/:code/encounters/:encounterID/cooldowns` unchanged.

### Quota: two currencies, stated explicitly `[FIXED v6]`

v5 conflated them. They are unrelated:

| Currency | Budget | Scope |
|---|---|---|
| **Limiter units** | **60 per 60s** per IP ([`index.ts:50`](../apps/server/src/index.ts#L50)) | our own middleware |
| **WCL points** | 3,600 per hour | the shared upstream quota |

Charging a 150-**point** board weight against a 60-**unit** limiter would 429 the first request.

**Per-IP (limiter units) `[FIXED v7]`.** v6 mounted the weighted limiter on `/api/mplus/*`, where
`nOf(c)` is **undefined** for season, rankings, own-run and pinned-run, and it read `n` **before any
handler validation**, so a negative or malformed `n` could produce a negative or `NaN` cost and
corrupt or bypass the bucket.

- **Weighted `compareLimit` is mounted on `/api/mplus/compare` only.** Every other M+ endpoint gets
  an ordinary WCL-facing limiter (unweighted), since each still spends upstream quota.
- **`n` is parsed and clamped inside `cost()`**, which runs before the handler and must therefore
  never trust input: parse as an integer, clamp to `[1, 25]`, and **charge malformed / missing /
  out-of-range values as `n = 25`** (the conservative direction). A cost function must be **total**:
  never `NaN`, never negative, never zero.
- Compare gets its **own `rateLimit` instance** so a heavy board cannot starve normal report
  browsing (`wclLimit`'s bucket is shared across the paths it is mounted on, `rateLimit.ts:38`).

```ts
// Number.parseInt is NOT strict: "1junk" -> 1 and "1.5" -> 1, so it would silently undercharge a
// malformed request. Validate the WHOLE string before converting.
const clampN = (raw: string | undefined): number => {
  if (raw == null || !/^[0-9]+$/.test(raw)) return 25;   // malformed/missing -> most expensive
  const n = Number(raw);
  return n >= 1 && n <= 25 ? n : 25;                      // out of range -> most expensive
};
candidateCap = (n: number) => Math.min(40, 2 * n + 5);  // derived from n, so weight is NOT constant
weight       = (n: number) => candidateCap(n);           // limiter units, not WCL points

const compareLimit = rateLimit({ limit: 60, windowMs: 60_000, cost: (c) => weight(clampN(c.req.query('n'))) });
app.use('/api/mplus/compare', compareLimit);
// The ordinary WCL-facing bucket is mounted PER-PATH, not as `/api/mplus/*`: a wildcard would ALSO
// match /compare (Hono runs every matching middleware), so a board would consume both buckets and
// could still starve report browsing — the exact isolation this requires.
for (const p of ['season', 'rankings', 'own-run', 'own-run/players', 'pinned-run'])
  app.use(`/api/mplus/${p}`, wclFacingLimit);
```

n=1 → 7 units (8 boards/min) · n=10 → 25 (2/min) · n=25 → 40 (1/min).

**Per-board (WCL points).** The 150-point cap is **predicted, not actual**. Predictions are
**integers rounded UP** so we never undercharge a measured cost:

| Family | Predicted | Measured |
|---|---|---|
| rankings page | **1** | 1 pt / ~220ms |
| `REPORT_QUERY` (base path, no scope hydration) | **2** | 1.01 pts / ~205ms — **debited once per code** |
| `AFFIXES_QUERY` (via `getAffixRefs`, report.ts:202) | **2** | patch-static; variables `{}` = one global cache key → **debited once globally**, when uncached |
| casts, `sourceID`-scoped, **per page** | **1** | 1 pt (1 page: 257 events) |
| deaths, `sourceID`-scoped, **per page** | **1** | 1 pt |
| `playerDetails` (ambiguity fallback; own-run/pinned) | **3** | 2.01 pts / ~92ms |

**Debit rules:** each **uncached** upstream request debits its family; **every additional page**
debits again; a **shared `REPORT_QUERY`** debits once (the first row needing that code); an
**actor-ambiguity fallback** debits `playerDetails`; a **cache hit debits 0**. Board rows pay no
CombatantInfo (Compare never needs it) and no scope-hydration `playerDetails` (base path, §5).

**Reserve before spending `[FIXED v7]`.** v6 claimed "worst case = 123", which was false: it assumed
`REPORT_QUERY` costs exactly 1 (measured 1.01), no ambiguity fallback, and no pagination, while v6
explicitly permits the latter two. Forty ambiguous candidates alone exceed 200. The cap therefore
cannot be an arithmetic claim; it must be **enforced**:

> Before **every** request or page, **reserve** its rounded-up family cost against the board's
> budget. If the reservation would exceed **150**, **do not schedule it**: stop with
> `stoppedBy: 'cost_cap'` and return a partial, honest board.

So the worst case is bounded **by the cap (150) by construction**, not by arithmetic.

- **Normal ceiling** (25 rows, unique reports, one page each, no ambiguity): `3 rankings pages +
  AFFIXES_QUERY 2 + 25 × (REPORT_QUERY 2 + casts 1 + deaths 1) = 105` predicted (**~78 actual
  measured**, 2.2% of hourly). This is the *normal* ceiling, **not** the worst case, **and it
  assumes season + class discovery are already cached** (they carry a 24h TTL, so they are cached
  for all but the first board after a rollover). A **fully cold** board also reserves
  `MPLUS_SEASON (2) + MPLUS_CLASSES (2) = ~4` for discovery (plus the base-metadata AFFIXES already
  counted), i.e. roughly **+4 to +6** over 105. Still well under 150.
- Rows sharing a report cost less (the tested report held 11 keystone runs).
- **Without the base metadata path** (§5), the same board predicts `105 + 25 × 3 = 180` > 150 and
  would be **truncated by its own cap**. The base path is what makes a 25-row board viable.

**No production `rateLimitData`.** v6 said actual cost "is logged alongside predictions to detect
drift". **It cannot be**: `wclRequest` returns only the requested query's payload
([`client.ts:68`](../apps/server/src/wcl/client.ts#L68)), and obtaining `rateLimitData` means
**appending it to the query text**, which changes the `(query, variables)` cache key of **every**
query and would invalidate the entire cache. Drift is therefore measured **out-of-band by the Phase 0
probes** (their own query text, `cache: false`), not in production. Predictions are rounded up so
production never undercharges; if a family's real cost rises, the effect is a board that stops early
at its cap, never one that overspends silently.

**Bounds**, all surfaced via `scan.stoppedBy`:

| Bound | Value |
|---|---|
| Max ranking rows scanned | 300 `[ASSUMPTION]` |
| Max candidates resolved | `candidateCap(n) = min(40, 2n + 5)` |
| Max predicted WCL points per board | **150** |
| Board deadline (partial board returned) | 25s (under the client's 60s) |
| Per-candidate timeout | 10s |

**Process-global upstream guard** (independent of the per-IP limiter): a **global weighted permit**
before each uncached upstream request, a **global concurrency semaphore** (not per-request: v2's
"concurrency 4" multiplied under concurrent boards), and **in-flight coalescing by WCL cache key**.

**The cap is 8 `[RAISED from 4, 2026-12-29]`.** Live test: 98 single-pull queries nobody had sent
before (`DeathsTable`, `CombatantInfo` and `Casts`, the app's own query text), 14 per block, caps
alternated, 109.5 points. Every answer was a 200 with no GraphQL error.

| In flight | Blocks | Block time | Mean per call | Slowest call |
|---|---|---|---|---|
| 4 | 3 | 1.47, 1.72, 1.90 s | 450 ms | 1,238 ms |
| **8** | 3 | 1.04, 1.20, 1.25 s | 506 ms | 904 ms |
| 12 | 1 | 0.76 s | 457 ms | 758 ms |

- **12 has one block behind it.** Raid deaths stop at 7 in flight on their own (`mapLimit` 6, plus
  one), so only the player summary would gain. Going past 8 needs its own live test.
- **A second limit counts requests, not points.** Responses carry `x-ratelimit-limit: 800`, and the
  count came back within two minutes. The largest recorded first load sends 64 calls. This cap changes
  how fast calls go out, not how many, and nothing in the server reads that header.
- **No published limit on simultaneous requests was found.** The API terms (§2e, read from a copy
  dated 2026-09-19) allow limits "documented with each API". Forum users report an undocumented burst
  ban. If 429s appear, go back to 4.

**Four separate contracts, not one `[REWORKED, review 7]`.** A gate at the fetch boundary covered
which query FAMILIES are authorised but conflated four distinct lifecycle guarantees; they are now
separate (`wcl/boardContext.ts`):

| Contract | Mechanism |
|---|---|
| **A. Authorize a fetch** (reserve points) | `charge()`, called in the coalesce **owner** path, so a follower is free and a **retry pays again** (permanent per-identity memory undercharged retries). |
| **B. Own a shared flight** (coalesce) | the upstream guard, unchanged. |
| **C. Cancel a caller's AWAIT** | `raceAwait()` races the flight against abort/deadline, so a caller stops awaiting **promptly** rather than pinning the board until the 30s socket timeout. |
| **D. Prevent later SCHEDULING** | `throwIfStopped()` / `stopped()`, which trip on **any** hard stop (abort, deadline **or** a cost cap another worker hit). |

> **A caller's signal never touches the upstream socket.** It stops *scheduling* (D) and stops
> *awaiting* (C). **The shared flight is owned by nobody**: it completes under `wclRequest`'s existing
> `AbortSignal.timeout(30_000)` ([`client.ts:65`](../apps/server/src/wcl/client.ts#L65)) and
> populates the cache regardless of who still listens.

WCL charges when the **query executes upstream**, so aborting the socket refunds nothing and only
discards a result already paid for; letting an orphaned flight finish and cache is strictly cheaper
than refcounted "abort when the last consumer leaves". A **candidate timeout** likewise stops that
candidate from scheduling NEW fetches. That check lives in `wclRequest` itself, keyed on a
per-candidate ALS scope (`runInCandidate`), **not** on stage checkpoints in the row builder: nested
fetches — the report's affix join, the next event page — schedule below those stages and a
checkpoint could not see them. The one fetch already in flight completes.

**A denied authorization is never published as a joinable flight `[review 7]`.** `beforeOwnerExec`
(where the gate charges) runs **synchronously, before** the flight is inserted into the
process-global table. If it throws (cost cap / abort), nothing is published, so a concurrent but
**eligible** caller for the same key cannot join the rejected promise and inherit one board's denial.
Board-local cost/abort state must never leak across boards through the shared flight map.

Client-side, `api.ts` overwrites a caller signal with its timeout
([`api.ts:41`](../apps/web/src/api.ts#L41)) → needs
`AbortSignal.any([init?.signal, AbortSignal.timeout(60_000)])`.

**A board that stops before discovery completes reports `season: null`** (and the requested dungeon
id with an empty name), never a fabricated zeroed season.

`Promise.allSettled` throughout; one dead report never fails a board.

---

## 6. Web (`apps/web`)

Per DESIGN.md (sharp, grayscale, color = data) and RESPONSIVE.md (slot contract, no new media
queries).

- **New `'compare'` View + route** `/compare?dungeon&class&spec&metric&n` (+ `pin=code:fightID:actorId`).
- **Stale-response protection:** a sequence guard **and** an `AbortController` per board request
  (mirroring `loadSeqRef` in `App.tsx`), aborted on picker change and unmount, signal reaching the
  server (§5).
- **Pickers:** dungeon, class, spec (from `gameData.classes`), dps/hps toggle. **Metric defaults to
  `dps`**, remembering the last choice. **No role-aware defaulting** (`GameSpec` has no role).
- **Rows:** one `CompareEntry` each, `startMs = 0`, own segment bands and death markers, that
  player's casts only. Label **branches on `source.kind`**: `ranked` → rank (positional), character,
  key level, result chip, `amount` with the metric named; `pinned` → character, key level, result
  chip, **no rank or amount** (an own run is usually unranked; inventing either is fabricated data).
  Copy reads **"WCL ranking order (key level, then DPS)"**, never "top DPS". Repeat characters render
  normally, disambiguated by run start time; when a row has **no timing** (`startTime`/`durationMs`
  are optional, §4) it disambiguates by **rank**, which is always present, and simply shows no run
  time rather than a fabricated one.
- **Pinned own run** sorts to top with the accent channel.
- **Kit filter: the taxonomy-eligible class/spec set** (not union-of-observed, which hides an
  eligible cooldown nobody pressed and erases the non-use signal that is often the point). An
  unpressed eligible ability renders empty, which is the finding. **Hero-tree abilities are unscoped
  and the UI says so** (§3); today that is one ability.
- **Jump semantics.** `Timeline` has **one global focus window**; rows are run-start aligned with
  differing pull times. Clicking a segment sets the window to that band's `[startMs, endMs]`; every
  other row shows **whatever it was doing in that same elapsed window**, not its own equivalent pull.
  Labeled in **elapsed time** ("4:10 to 6:02 elapsed"), never by a pull name, so it cannot be misread
  as "everyone's Boss 2". The rail lists runs, expanding to that run's pulls. **This is the sharpest
  test of run-start alignment**; if it reads poorly, §9's snapping fallback is the answer.
- **Own-run entry (two-stage, §3).** A report can hold many runs of the dungeon (the tested one held
  11), several matching players, and a player who switched specs. Stage 1 lists runs; stage 2 lists
  that fight's candidate players by **fight-scoped spec**; the tuple resolves via `/pinned-run`.
  **Preserve `#fight=`** as a preselection via a **separate** `parseReportRef(input): { code, fightID? }`,
  leaving [`parseReportCode`](../apps/web/src/format.ts#L52) untouched.
- **Drill-in + restoration:** Back restores the board from the URL without a refetch storm.
- **Performance:** N single-player rows is well under a raid night's density; the <100ms budget is
  **measured** (§7).

---

## 7. Implementation plan

0. **Phase 0 + 0b: COMPLETE.** Probes `apps/server/scripts/phase0-mplus-compare.ts` and
   `phase0b-deaths-and-spec.ts`; raw in ignored `data/phase0/`; sanitized fixtures + README in
   `apps/server/test/fixtures/wcl/` (generator: `phase0-make-fixtures.ts`, which **fails** if a named
   ranking row carries a probe-injected `rank`).
1. **Test harness:** vitest at the workspace root, tests under `apps/server/test/` (test evidence,
   not production source; the server tsconfig includes only `src`).
2. **Cache TTL:** `getCache(key, maxAgeMs?)` + `wclRequest({ ttlMs })`, default immutable.
3. **Base metadata path + scoped builder:** add `getReportMeta(code, { hydratePlayerScope: false })`
   (§5) and refactor `cooldowns.ts` to `buildCooldowns(code, { fightIDs, ... })`. Prove
   `getEncounterCooldowns` output unchanged **and** that the base path issues no `playerDetails`.
4. **Upstream guard:** global permit + semaphore + single-flight + signal propagation. Independently
   testable; fixes an existing exposure unrelated to this feature.
5. **Core types** (§4), defensive ranking parser, full-key dedupe + same-bracket telemetry.
6. **Server:** season, rankings, `/compare` scan loop with all bounds, own-run two-stage,
   `/pinned-run` with fight-scoped spec validation, `compareLimit` + `weight(n)`.
7. **Web structure:** View, route, pickers, sequence guard + AbortController, `AbortSignal.any`.
8. **Web board:** rows, bands, pinned run, kit filter, jump semantics, rail.
9. **Own-run flow:** `parseReportRef`, two-stage selection, pin.
10. **Drill-in + back restoration.**
11. **Verify** (below); docs: `SPEC.md` row; status to BUILT.

Atomic commits per step.

### Verification

- **Fixture-driven unit tests:** ranking parse incl. nullable `guild` and `hidden` rows;
  **positional rank** (no named row supplies one); **dedupe on the full key** (one character's two
  attempts survive as two rows; **two same-spec players sharing `(code, fightID)` survive as two
  rows**; a same-character/same-bracket pair with different refs is **preserved + telemetried**);
  **spec-name matching** incl. a **multiword `Beast Mastery`** case via both `specs[].spec` and
  `specFromIcon` + whitespace strip (the Havoc fixture cannot expose it); **`clampN`** rejecting
  `"1junk"`, `"1.5"`, `"-3"`, `""` and missing by charging n=25;
  **actor resolution** (unique name+class within `friendlyPlayers`, no `playerDetails`; the synthetic
  collision fixture triggers the fallback); **death scoping** (`sourceID`-scoped returns the victim's
  rows; the victim is read from `targetID`); TTL expiry and immutable default; backfill to N;
  **a pinned unranked/depleted run builds a valid `CompareEntry`** with no invented rank/amount.
- **Server integration tests** (stubbed `wclRequest`): global semaphore under concurrent boards;
  single-flight coalescing; **two boards coalesce onto one fetch, one disconnects, the other still
  succeeds and the flight populates the cache**; `allSettled` partial failure; each bound producing
  an honest `stoppedBy`; disconnect stops scheduling but does not abort in-flight upstream;
  **`weight(n)` scales with `n`** and a warm board is never charged more than a cold one;
  **predicted-cost debiting** (shared `REPORT_QUERY` debits once; extra pages debit again; cache hits
  debit 0); `/pinned-run` rejecting each invalid tuple **including a spec-swapper whose report-wide
  spec differs from the fight's**.
- **Web unit tests:** sequence guard drops a stale board; `AbortSignal.any` preserves both.
- **Manual/Playwright:** desktop + phone; <100ms filter budget **measured**; jump semantics; back
  restoration.
- **Regression gate:** raid and single-run keystone views unchanged after the `cooldowns.ts` refactor.

---

## 8. Acceptance criteria

- [x] The board fills in **WCL's own order**, never re-sorted, labeled as such (not "top DPS").
- [x] **Dedupe is on `(code, fightID, character)`.** Two attempts by one character are two rows.
      **Two different same-spec players sharing one `(code, fightID)` are two rows.** A
      same-character/same-bracket pair with different refs is **preserved and logged**, never
      collapsed.
- [x] Each row is one whole run aligned at run start, showing **only that player's** casts and
      deaths, with per-pull segment bands. No enemy row, no other players.
- [x] **Deaths render.** A row's deaths are `sourceID`-scoped to its actor and the victim is read
      from `targetID`; a run with a known death shows the same count as the unscoped reference.
- [x] Hidden, private, archived, and unresolvable rows are skipped **with a reason**; the board
      backfills; **unlisted reports load normally**; one dead report never fails the board.
- [x] Actor resolution uses `friendlyPlayers` ∩ `masterData.actors` on name+class and falls back to
      fight-scoped `playerDetails` only on ambiguity.
- [x] **Building a board row issues NO `playerDetails` request at all** (base metadata path, §5),
      asserted against a stubbed `wclRequest` that records query families. Existing views still
      hydrate player scope exactly as today.
- [x] Season discovery finds the unfrozen zone containing difficulty 10, **fails loudly** on 0 and
      on >1-with-no-logged-reports, and resolves an ordinary rollover (>1 unfrozen) to the zone
      logged most recently; the selected zone's own difficulty value is used downstream.
- [x] Rankings and season data expire; completed report data stays immutable; existing call sites
      byte-identical.
- [x] `/compare` accepts **no client run list** and enforces max n = 25. The **weighted**
      `compareLimit` is mounted on **`/api/mplus/compare` only**; other M+ endpoints use an ordinary
      WCL-facing limiter. `cost()` **parses and clamps `n` to [1,25]** and charges malformed,
      missing, negative, or `NaN` values as **n = 25**; it never yields a negative or `NaN` cost.
      `weight(n) = candidateCap(n)` **scales with n**.
- [x] Per-board WCL cost is **reserved before every request and page** using **rounded-up** family
      predictions, and scheduling **stops before** exceeding **150**, yielding
      `stoppedBy: 'cost_cap'` and a partial honest board. A shared `REPORT_QUERY` debits once; cache
      hits debit 0, and `AFFIXES_QUERY` debits **once globally**. The cap **bounds** the worst case;
      **105** is only the normal one-page/no-ambiguity ceiling.
- [x] `cost()` rejects `"1junk"`, `"1.5"`, `"-3"`, `""`, and a missing `n` by charging **n = 25**
      (full-string validation; `Number.parseInt` alone would silently accept the first two).
- [x] Upstream work is bounded **process-globally** (permit + semaphore + single-flight).
- [x] **Coalescing survives cancellation:** two boards share a flight, one disconnects, the other
      still succeeds. A caller signal never aborts an upstream socket.
- [x] Changing dungeon/spec mid-load never appends stale rows.
- [x] Own-run is **two-stage**: runs, then **every** `friendlyPlayer` of the chosen fight with a
      resolved class and **spec name** from **fight-scoped `playerDetails`**. Stage 2 takes **no
      class/spec parameter and filters nothing**. Spec is compared **by name** (`specs[].spec` /
      the `Class-Spec` icon token), **never** by id: CombatantInfo's `specID` (Havoc 577) and
      `gameData.classes` spec ids (Havoc 1) are **different id spaces**. A **multiword spec (Beast
      Mastery)** matches via both paths: `specs[].spec` as-is, and `specFromIcon(icon)` against
      `spec.name.replace(/\s+/g, '')`. Unit-tested, since the Havoc fixture cannot expose it.
- [x] `/pinned-run` validates spec from **fight-scoped `playerDetails`**, not `ReportMeta`, and so
      accepts a spec-swapper whose report-wide spec was dropped. It builds `source.kind === 'pinned'`,
      **fabricating no rank or amount**. `#fight=` preselects; `parseReportCode` unchanged.
- [x] The kit filter is the **taxonomy-eligible class/spec set**, so an eligible-but-unpressed
      cooldown renders as visible non-use. **Hero-tree abilities are unscoped and the UI says so.**
- [x] Clicking a segment sets the window to that elapsed range, labeled in elapsed time; other rows
      are never labeled with another run's pull name.
- [x] Drill-in opens the built single-run view; Back restores without a refetch storm.
- [ ] **p95 interaction < 100ms on a full board, measured — NOT met universally.** n=10 is the
      **default**; **n=25 remains supported** with the recorded performance exception (§11 follow-up).
      Do **not** read n=10 as "a full board" nor any sub-result as a universal < 100ms claim.
  - [x] **Default board (n=10, 11 rows), segment focus:** p95 **89–91ms** across three runs
        (p50 68–74, max 98–111; ≤1/25 over 100ms per run). Meets the budget.
  - [ ] **Default board (n=10, 11 rows), lane filter:** p95 **101 / 116 / 109ms** across three runs
        (p50 66–73, max 101–133; 2–5/25 over 100ms). **Straddles the boundary — not robustly met.**
  - [ ] **Maximum board (n=25, 26 rows):** lane filter p95 **237ms** (p50 172, max 258), segment focus
        p95 **216ms** (p50 181, max 222). **25/25 over 100ms, each.**
  - **Reference setup (all figures reproduce against this, not in general):** AMD Ryzen 7 9800X3D
    (8-core desktop, mains power, Windows "Balanced" scheme), 32 GB RAM, Windows 11 Home 10.0.26200,
    Chromium 149.0.7827.55 via Playwright, viewport 1280×900 at deviceScaleFactor 1, production build
    (`vite build`) served same-origin by the Node server, **measured at commit `9c1308d`** (web source
    identical to `ff00ec2`; bundle `index-CuSwKNDs.js`). Dev machine, not idle-controlled — run-to-run
    p95 varies ~±10%, which is why the boundary default-board lane result is reported as a range over
    three runs. A slower client reads higher.
  - **Method:** 25 samples per interaction per run, Blood Death Knight / Algeth'ar Academy. Latency =
    click → the change is **actually painted** (segment focus waits for `--tl-zoom` to change *and* a
    following frame; lane waits for the filtered `.tl-cast` count to change *and* a following frame) —
    not an early cosmetic paint. rAF-quantized, so the protocol itself can add up to ~2 frames vs an
    input-to-first-paint metric (Event Timing on the same board read lane ≤ 80ms); the stricter
    paint-complete number is the one recorded.
  - **Diagnosis (DOM/reconciliation, not just React commit):** the cost scales with **node count × row
    count**. Lane filtering **reconciles the casts** (n=25 board holds ~4,383 `.tl-cast` nodes; the
    filter changes which render). Segment focus **explodes the per-row gridlines**: adaptive tick
    density on zoom takes `.tl-grid` from ~450 to ~5,150 (≈200/row × 26). Casts are unchanged by focus.
    A cast-marker memo alone did not move the failing n=25 envelope (gridlines dominate focus; casts
    change on lane) and was **not** kept — its single-run n=10 readings (lane 93 / focus 75) sit inside
    the clean build's variance band, so no independent benefit was demonstrated.
- [x] Raid and single-run keystone views render exactly as before after the refactor.

---

## 9. Risks

- **Run-start alignment reads poorly.** The largest open risk, unfixable by spec: past the opener,
  runs desync, so one x is not one game moment. §6's jump semantics is where it holds or fails.
  **Fallback (ready, deferred):** cross-run boss snapping via `SegmentMarker.encounterID`.
- **Difficulty 10 is a constant.** No WCL field identifies an M+ zone. If it changes, discovery
  returns 0 unfrozen zones and we fail loudly rather than guess. More than one unfrozen zone is the
  ordinary season-rollover window and is resolved on logging activity (§3), not guessed.
- **The (character, bracket) inference is inductive** (one dungeon, one spec, 300 rows). If WCL emits
  same-bracket duplicates elsewhere, the board shows a visible duplicate and telemetry fires. The
  failure mode is deliberately a duplicate, never deleted data.
- **The `cooldowns.ts` refactor touches built, working views.** The builder keeps the signature,
  output, batching and cache keys; the regression gate is an acceptance criterion.
- **Opaque, mutable ranking JSON.** Parsing is defensive and fixture-tested; a shape change degrades
  to skipped rows with a reason, never a crash.
- **Public-log coverage.** Top parses skew to players who sometimes log privately. Backfill plus
  honest counts keep the board full and truthful.
- **Metric bias.** These are "what ranked players did", not "what is correct for your key".
- **No hero scoping.** Rows of one spec may run different hero trees; impact is one ability today,
  and the UI discloses it.

---

## 10. Decision record

- **2026-07-14 (interview):** auto curation; run-start alignment; anchor-your-own-run; no enemy rows;
  single spec, current season.
- **2026-07-14 (review 1, v1 rejected):** DPS ordering, cache-forever, "reuse unchanged",
  `TimelinePull` as the row shape, actor-id namespacing, missing actor resolution, public/total
  counts, unbounded `runs=`, the backwards stale-guard claim, private vs unlisted, own-run needing
  fightID+actorId, missing picker source, `PlayerHeader` verbatim, undefined jump-to-pull, an
  untestable verification plan.
- **2026-07-14 (owner, row selection):** WCL's own order; separate attempts are separate rows.
- **2026-07-14 (review 2 → v3):** dedupe identity; upfront quota via `cost(c)` + global
  permit/semaphore/single-flight; scan caps; builder takes `fightIDs[]`; `/pinned-run` added.
  Verified `gameData.classes`, `Zone.frozen`, kit = taxonomy-eligible.
- **2026-07-14 (review 3 → v4):** `CompareSource` union; caller signals never touch the socket;
  the dedupe branch tree; `refCount` copy; `includeCombatantInfo` blast radius; `weight(n)` from max
  work.
- **2026-07-14 (Phase 0 → v5):** multi-upload machinery deleted on evidence; hero scoping dropped;
  `playerDetails` demoted; season rule verified; anonymity via `hidden`; rank positional; costs
  measured.
- **2026-07-16 (review 7b, step-6 rework 3).** Two composition seams the four-contract split left
  open: (1) the candidate timeout guarded only stage boundaries in the row builder, so a nested
  fetch (the report's affix join, the next event page) could still schedule after timeout — moved to
  a per-candidate ALS scope checked inside `wclRequest`; (2) `beforeOwnerExec` ran INSIDE the flight
  promise, which was published even when authorization threw, so an eligible concurrent caller joined
  a denied flight — authorization now runs synchronously before the flight is published. Both
  proved through the real request path (release page 1 after timeout → page 2 never requested; A
  denied, B eligible → B owns and runs once). Also: the abort/cache test now performs the later
  cached read, and the deadline (not just abort) exercises `raceAwait`.
- **2026-07-16 (review 7, step-6 rework 2).** The centralized gate covered fetch-family coverage but
  conflated four lifecycle contracts; corrected: (1) **cancellation/deadline now stop AWAITING**
  (`raceAwait`), not just scheduling, so a pending request cannot pin the board to the 30s socket
  timeout; (2) a **candidate timeout** stops that candidate scheduling new fetches; (3) charging
  moved to the **coalesce owner path**, so a retry pays again instead of being undercharged by
  permanent per-identity memory; (4) a **cost cap now halts every worker** (any hard stop trips
  `stopped()`); (5) **ranking pagination judges the DEDUPED count** against `want`; (6) a duplicate
  keeps the **better-ranked** entry regardless of completion order; (7) the actor fallback and
  `playerMatchesSpec` **validate class and fail closed** when class is unverifiable; (8) an early
  stop reports **`season: null`**, not a zeroed season. Plus: the route-level malformed-`n` 400 is
  now tested (via `app.request`); `ScanStop` gains `aborted`; the per-path limiter mounting replaces
  the `/api/mplus/*` wildcard; the 105-point ceiling is documented as assuming cached discovery
  (cold adds ~4-6).
- **2026-07-15 (review 6): SIGNED OFF — proceed with implementation.** No v8 or further Phase 0.
  Four localized corrections folded into v7:
  1. **The base path does not issue "`REPORT_QUERY` only".** `getReportMeta` also calls
     `getAffixRefs` (report.ts:202 → `AFFIXES_QUERY`), which fires for any report with affixes, i.e.
     every keystone report. Added to the reservation table at **2 predicted points, debited once
     globally** (variables `{}` = one cache key). Normal ceiling **105**, not 103. The decisive test
     stays **"no `playerDetails`"**, never "only `REPORT_QUERY`".
  2. **`Number.parseInt` is not strict** (`"1junk"` → 1, `"1.5"` → 1), so `clampN` would silently
     undercharge. Replaced with full-string validation (`/^[0-9]+$/`) before conversion.
  3. **Multiword specs need normalization.** `specs[].spec` compares to `spec.name` as-is, but the
     icon fallback must compare `specFromIcon(icon)` to `spec.name.replace(/\s+/g, '')`
     (`Hunter-BeastMastery` vs `Beast Mastery`). A **Beast Mastery unit case is required**; the Havoc
     fixture cannot expose it.
  4. **Production cannot log `rateLimitData`.** `wclRequest` returns only the requested query's
     payload (client.ts:68); obtaining it means appending it to query text, which would change
     **every** `(query, variables)` cache key. Claim removed: drift is measured **out-of-band by the
     Phase 0 probes**, and rounded-up predictions mean production stops early rather than overspends.
  **Implementation note (owner):** `hydratePlayerScope: true` stays the **default**, and existing
  views are regression-tested **before** Compare is built on the non-hydrating path (step 3 is the
  first risky production change).
- **2026-07-15 (review 5, v6 rejected → v7).** Four implementation contracts were still broken:
  1. **The cost model ignored an unavoidable `playerDetails` call.** `getReportMeta` **always**
     hydrates player scope (report.ts:186 → `PLAYER_DETAILS_QUERY` over every fight), so a board
     built on it pays 2.01 pts per cold report: **~128, not 78**. Added an explicit **base metadata
     path** that skips scope hydration (existing views unchanged), asserted by a test that a board
     row issues **no `playerDetails`**. Without it, a 25-row board predicts 178 and its own 150 cap
     truncates it.
  2. **`specID` could not be compared to the selected spec.** CombatantInfo returns **canonical**
     ids (Havoc **577**) while `gameData.classes` returns **per-class-local** ids (Havoc **1**), and
     v6 defined no mapping; its `/own-run/players` also claimed to filter by a spec it was never
     passed. Resolved without the Raidbots join: **fight-scoped `playerDetails` returns spec NAMES**
     (`specs: [{spec: "Havoc"}]`) and a `Class-Spec` icon token that compare directly to the picker.
     Stage 2 now returns **all** players with resolved names and filters nothing. CombatantInfo is
     not needed by Compare at all.
  3. **`compareLimit` was mounted wrong with unsafe input.** `/api/mplus/*` made `nOf(c)` undefined
     for four endpoints, and `cost()` read `n` before validation, so malformed input could produce
     negative/`NaN` cost. Weighted limiter now on **`/api/mplus/compare` only**, with `n` parsed and
     clamped to `[1,25]` inside `cost()` and malformed values charged as **n = 25**; other M+
     endpoints get an ordinary WCL-facing limiter.
  4. **"Worst case = 123" was false** (it assumed `REPORT_QUERY` = 1 not 1.01, no ambiguity fallback,
     and no pagination, all of which v6 permits; 40 ambiguous candidates alone exceed 200). Cost is
     now **reserved before every request/page** from **rounded-up** predictions, and scheduling stops
     before exceeding **150**, so the cap **bounds** the worst case by construction. 103 is described
     as the normal one-page/no-ambiguity ceiling.
  Also: the dedupe tuple is **close to but not** `rowId` (character identity pre-resolution vs
  resolved `actorId` post-resolution), and "WCL emits at most one entry per (character, bracket)" is
  softened to "**the sample is consistent with**", matching §3's own admission that the evidence is
  inductive. Fixture fix: the sanitizer's `slice(0,1)` per bucket had **dropped the Havoc DH**,
  leaving `playerDetails` unable to test finding the ranked spec; all five players are now kept.
- **2026-07-15 (review 4, v5 rejected → v6).** Phase 0 introduced false contracts; corrected here:
  1. **Dedupe was self-contradictory.** `(code, fightID)` collapses two same-spec players from one
     run, contradicting locked decision #3 and its own acceptance criterion. Key is now
     `(code, fightID, character)`. **A run reference is not a row identity.**
  2. **Death scoping was never verified.** The 0-event probe ran on a player who never died: cost,
     not correctness. Re-measured on a real death (Phase 0b): **`sourceID`-scoped is EFFECTIVE**
     (raw 3 = the victim's 3), the **`targetID` argument is silently IGNORED** (raw 9 = all), and the
     payload's own `sourceID` is `-1` with the victim in `targetID`. Scoped params must be judged on
     **raw** row counts; the probe's verdict logic was fixed to do so.
  3. **The hero-spec bug doc mis-traced the source.** `talentTree` comes from
     `fetchEvents(..., 'CombatantInfo')` (summary.ts:143), **not** `DAMAGE_TAKEN_TABLE_QUERY`, and it
     is **not free or already loaded** merely because a damage table was fetched. Doc corrected.
  4. **"Never hardcode difficulty 10" was false** (the probe discovers M+ zones *by* id 10). Now an
     honest contract: **10 is a verified discovery constant**; the selected zone's value is used
     downstream; 0 unfrozen zones fails loudly. (**Corrected 2026-08-20:** >1 unfrozen was also a
     loud failure, which broke the whole M+ surface for the length of the Season 2 rollover. It is
     now resolved on logging activity, per §3.)
  5. **Own-run spec resolution was missing.** `ReportMeta` drops spec for spec-swappers
     (report.ts:184), the exact case. Now **two-stage**, with fight-scoped spec from **CombatantInfo
     events** (verified: 5/5 players, `specID` + `talentTree`, 1 pt / ~88ms). `/pinned-run` validates
     from the same source. Added to the cost model.
  6. **Fixtures were contaminated and incomplete.** The generator copied the probe's **injected
     positional `rank`** onto named rows, defeating the test that rank is computed; sanitization had
     stripped `server`/`region`, breaking the ambiguity fallback it existed to support; and there
     were no REPORT_QUERY, cast, death, or CombatantInfo fixtures. All fixed; the generator now
     **fails** on injected `rank`, and the cross-realm collision fixture is **synthetic and labeled**
     (live data had 234/234 unique names).
  7. **Quota weighting was undefined and mixed two currencies.** Limiter units (**60/60s**) vs WCL
     points (**3,600/hr**); charging 150 points against a 60-unit limiter would 429 immediately.
     Now: a dedicated `compareLimit`, `candidateCap(n) = min(40, 2n + 5)` **derived from n** (so
     `weight(n)` is not constant), a **predicted** per-family cost table with explicit debit rules,
     and a **150-point** board cap that the worst case (123) fits inside.

---

## 11. Open follow-up — shared `Timeline` interaction performance (both specs)

**Status: OPEN, narrowed.** The spike ran on 2026-08-20; see **§11.1** for results, which supersede
the framing below on two points: the default board now passes both interactions, and segment focus
now passes even at n=25. **The single remaining failure is the lane filter at n=25.** The original
framing, kept because it is what the hypotheses below were written against: on the default board
(n=10), segment focus meets < 100ms but the lane filter **straddles the boundary** (p95 101–116ms
across runs); the **maximum board (n=25) clearly exceeds it** (lane p95 237ms, focus p95 216ms — §8
has the full reference setup). This is
a **shared-`Timeline`** characteristic, so `docs/SPEC-MPLUS.md`'s own long-standing "p95 interaction
budget under formal measurement" follow-up is folded in here. It is **not** a predetermined fix — the
proposed changes are **hypotheses that require a benchmark spike first**, because CSS hiding of
thousands of nodes can still incur real style/layout/paint cost that a React-commit-only view would
miss.

**Root causes (measured, §8):** cost scales with **node count × row count**.
- **Lane filter** reconciles the casts (~4,383 `.tl-cast` on the n=25 board; the filter changes which
  render).
- **Segment focus** explodes the **per-row gridlines** (`.tl-grid` ~450 → ~5,150 on zoom; ≈200/row ×
  26 rows) via adaptive tick density; the casts are untouched by focus.

**Hypotheses to spike (benchmark each, do not assume):**
1. **Gridlines rendered once, not per row** — a single full-height overlay layer (or a CSS
   `repeating-linear-gradient` / `background` grid) instead of `ticks × rows` DOM nodes. Watch the
   z-order against the semi-opaque per-row backgrounds.
2. **Lane filter by CSS visibility, not reconciliation** — keep all markers mounted and toggle a
   `[hidden]`/class per lane. **Benchmark the style + paint cost of hiding ~4,383 nodes**; it may not
   beat reconciliation, and layout/paint could dominate.
3. A memoized cast-marker component only pays off **once** gridlines/lane no longer force a full
   marker re-render; measure it in combination, not alone (it did not move the failing envelope by
   itself and was left out of v1).

**The spike must measure and report, against the same paint-complete protocol as §8** (click → the
change actually painted, not an early cosmetic paint):
- **DOM size** and **style/recalc + layout + paint** costs, not only React commit time (Chrome
  Performance trace).
- **Lane filter and segment focus, separately**, at **Compare n=10 and n=25**.
- **Regressions** across the shared surface: **raid view, single-run M+ view, Compare** — **desktop
  and phone** tiers.
- p95 **< 100ms for each interaction** on the reference setup before the §8 criterion is checked.

---

### 11.1 Spike results (2026-08-20)

**Tooling, now in the repo** (the original figures came from a throwaway script, which is why they
could not be re-run): `apps/web/scripts/bench-timeline.mjs` reproduces the §8 protocol,
`probe-css-hide.mjs` and `probe-lane-groups.mjs` measure the browser's own cost with React removed.
Same reference machine as §8; Chromium headless shell 1234; board = Blood Death Knight / **Ruby Life
Pools** (Algeth'ar Academy is last season), 26 rows, **4,443 markers**, within 2% of the §8 board.

**Protocol correction, needed to read any of the numbers.** Segment focus is a toggle whose two
directions cost about **3x** different amounts, and a run that alternates them reports neither; they
are now measured separately. Independently, the protocol's **own floor is ~17ms** (rAF quantization
plus a forced layout), measured with a control that toggles an attribute matching no rule. Sub-40ms
results are mostly floor and must not be compared as if they were all work.

**Re-baselined on current `main`, and the picture has changed since `9c1308d`:**

| interaction | n=10 | n=25 | §8 recorded (n=25) |
| --- | --- | --- | --- |
| lane filter | p95 **84ms**, 0/25 over | p95 **228ms**, 12/25 over | 237ms |
| segment focus (on) | p95 **40ms** | p95 **86ms**, 0/25 over | 216ms |

- **The default board now passes** on both interactions, so §8's "straddles the boundary" lane result
  no longer reproduces.
- **Segment focus now passes even at n=25.** The recorded 216ms does not reproduce; the gridline
  explosion it blamed is real but smaller here (~425 → ~3,350, not ~450 → ~5,150).
- **One case fails: the n=25 lane filter.** That is the whole remaining problem.

**Hypothesis 1 (gridlines rendered once) — CONFIRMED, shipped.** Painted as a
`repeating-linear-gradient` on `.tl-track` rather than `ticks × rows` divs. Exact, because ticks are
uniformly spaced by construction. Focus p95 **86 → 66ms**; DOM **11,512 → 8,162** focused. Helps the
lane filter only slightly (228 → 194ms): gridlines are ~9% of an unfocused board's nodes.

**A cheaper win the spec did not list — CONFIRMED, shipped.** Every marker rendered a `.tl-cast-time`
label, and on this board **all 4,443 were `display: none`**, since 25 of 26 rows are dense. Skipping
the node when the row is dense is pixel-identical. DOM **20,012 → 15,569**.

**Hypothesis 3 (memoized cast marker) alone — still not worth it, and now with a reason.** Removing
22% of the DOM moved the lane filter only 194 → 187ms. Node *count* is not what the lane filter is
paying for. It pays for **unmounting and remounting ~3,554 `<img>` markers**, which is why keeping
them mounted is the only direction that helps.

**Hypothesis 2 (CSS visibility) — CONFIRMED, but only in a shape the spec did not propose.** Measured
with React removed entirely, hiding 3,554 of 4,443 markers, above the 17ms floor:

| shape | elements restyled | work above floor (p50) |
| --- | --- | --- |
| per-marker `:not([data-lane])`, as §11 proposed | 4,443 | **~40ms** |
| **per-lane wrapper per row**, hide the wrapper | 125 | **~9ms** |
| current React reconciliation, for scale | — | ~87ms |

§11's caution was right about the shape it proposed: per-marker matching costs real style and layout
and leaves almost no headroom under 100ms. **Grouping the markers into one wrapper per lane per row
is ~4x cheaper**, because a `display: none` subtree is never styled or laid out, so the engine
restyles ~125 wrappers instead of 4,443 markers.

**Recommended fix, not yet built.** Render every marker always, grouped by lane inside each track,
and filter by toggling one attribute on the timeline root. Pair it with memoisation so React does not
re-render the marker subtrees on a lane change — §11 already says these must be measured in
combination, and this is why: CSS visibility removes the DOM mutations, memoisation removes the
reconciliation, and neither alone is enough. Projected ~26ms p50 against ~104ms today. Open
questions for that work: per-row density and the empty-row **non-use finding** (§6) both read the
*filtered* set, so they need cheap per-lane counts rather than the filtered array; and the change
lands in a component shared by the raid and single-run M+ views, so both need regression runs.
