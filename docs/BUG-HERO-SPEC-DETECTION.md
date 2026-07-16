# BUG: hero-spec detection is dead in production

**Found:** 2026-07-14, during Phase 0 of `docs/SPEC-MPLUS-COMPARE.md` (probe:
`apps/server/scripts/phase0-mplus-compare.ts`). **Status:** open, unscheduled.
**Severity:** low impact today, but silent. **Owner decision (2026-07-14):** Keystone Compare ships
**without** hero-spec scoping and is **not blocked** on this; fix it on its own terms.

`Actor.heroSpec` is **always `undefined` in production**, so every hero-gated path silently
degrades. Nothing errors; the feature just never activates. This is query-level, not content-specific
(it is not an M+ or raid distinction).

## Evidence (measured live, one M+ report, fight 14 of `dGhgbkAz2NpW1QR3`)

| Query | players | with `combatantInfo` | with `combatantInfo.talents` |
|---|---|---|---|
| `playerDetails(fightIDs:)` (**what ships today**) | 5 | **0** | **0** |
| `playerDetails(fightIDs:, includeCombatantInfo: true)` | 5 | **5** | **0** |

## Two independent root causes

1. **`combatantInfo` is never requested.**
   [`PLAYER_DETAILS_QUERY`](../apps/server/src/wcl/queries.ts#L282) omits `includeCombatantInfo`, and
   WCL does not return combatant info by default. So
   [`report.ts:140`](../apps/server/src/services/report.ts#L140)'s
   `detectHeroSpec(p.combatantInfo?.talents, ...)` receives `undefined` on **every** call, and
   [`detectHeroSpec`](../packages/core/src/heroTalents.ts#L55) returns `undefined` immediately on
   `if (!talents?.length)`.

2. **Even with the flag, `combatantInfo.talents` is `[]`.** Modern WCL puts selections in
   **`combatantInfo.talentTree`** as `{ id, rank, nodeID }`, where `id` is a **trait-entry id**
   (e.g. 101895), not a spell id. But
   [`RawTalent`](../packages/core/src/heroTalents.ts#L45) is `{ id?, name? }` and
   [`HERO_SPECS`](../packages/core/src/heroTalents.ts#L34) matches on **spell ids/names**
   (`talentIds: [443028]` / `talentNames: ['Celestial Conduit']`). Feeding `talentTree` in unchanged
   would still fail: the id spaces do not meet.

So fixing cause 1 alone (adding the flag) **would not fix the bug**.

## The repair: the machinery exists, but the data is NOT already in hand

**Correction (2026-07-14):** an earlier draft of this document said `talentTree` arrives via
`DAMAGE_TAKEN_TABLE_QUERY`. **That is wrong.** The real source is a **CombatantInfo events fetch**:
[`summary.ts:143`](../apps/server/src/services/summary.ts#L143) calls
`fetchEvents(code, fightIDs, start, end, 'CombatantInfo', null, fresh)`, filters
`e.sourceID === actorId`, takes the latest, and reads `latest.specID` + `latest.talentTree`
(summary.ts:152-158). Do not treat "a damage table was loaded" as meaning combatant info is present.

Two halves of the repair already exist, and one does not:

**Exists — the trait-entry → spell join** (shipping for the M4.0 talent render):
- [`services/talents.ts`](../apps/server/src/services/talents.ts) fetches Raidbots' `talents.json`
  (the approved community dataset per CLAUDE.md; its own comment already notes "WCL only reports
  node/entry ids + ranks"), SQLite-cached with a 24h TTL plus an in-process memo.
- `getPlayerTalents(specID, selections: WclTalentSelection[])` →
  [`buildPlayerTalents`](../packages/core/src/talents.ts#L227) resolves selections against the tree.

**Exists — a cheap, verified way to fetch the data.** `includeCombatantInfo` appears **nowhere** in
`apps/server/src`; `fetchEvents(..., 'CombatantInfo', ...)` is the established path. Measured
2026-07-14 on fight 4 of `dGhgbkAz2NpW1QR3`:

| | Result |
|---|---|
| Cost / latency | **1 pt, ~88ms** for one fight |
| Rows | **one per player** (5 of 5 `friendlyPlayers`) |
| `specID` | present for **every** player (fight-scoped) |
| `talentTree` | present, **76-79 entries** per player |

This is **much** better than `playerDetails(includeCombatantInfo: true)` (~573ms, and it still
returns `talents: []`).

**Does NOT exist — the fetch on the path that needs it.** `report.ts`, where `heroSpec` is derived,
issues **no** CombatantInfo fetch. So this is **not free and not already loaded**: fixing the bug
means `report.ts` (or a hero-spec service) must actually issue a CombatantInfo fetch it does not
issue today (~1 pt per fight, cached thereafter). "The machinery exists" is not the same as "the data
is already there".

**Sketch (to be designed, not committed here):** fetch CombatantInfo events for the fight(s) in
question, join `talentTree` → spells via the existing Raidbots dataset, then match `HERO_SPECS`.
This needs **no change to `PLAYER_DETAILS_QUERY`**, so that query family's cache stays intact.

## Two design questions the fix must answer

1. **Scope: `Actor.heroSpec` is report-wide, which may be wrong.** A player can change hero trees
   between fights. The semantics should probably be **fight-scoped**, which is a model change, not a
   patch.
2. **Cost/benefit.** Today **exactly one** taxonomy ability is hero-gated: **Celestial Conduit**
   (Monk / Conduit of the Celestials) is the only entry in `HERO_SPECS`. Paying ~480ms on every
   `playerDetails` call (`includeCombatantInfo: true`: ~573ms vs ~92ms) for a single gate is poor
   value. The **CombatantInfo events** path (1 pt, ~88ms per fight, `talentTree` populated) is the
   better route, and it is the one `summary.ts` already uses. But it is a **real added fetch** on the
   `report.ts` path, so it should be issued lazily/where needed rather than on every report load.

## Impact while unfixed

- `Actor.heroSpec` is always `undefined`; hero-scoped abilities are never scoped.
- The kit overlay gated on `heroSpec` ([`EncounterView.tsx`](../apps/web/src/components/EncounterView.tsx))
  falls back to class/spec, which is the correct-looking behavior, hence the silence.
- Blast radius is one ability today, so this is **low impact but latent**: it grows silently with each
  hero tree added to `HERO_SPECS`, and any such addition will appear to do nothing.

## Not to do

Do not "fix" this by adding `includeCombatantInfo: true` alone. It costs ~480ms per call, invalidates
the player-details cache family, and **still returns `talents: []`**, so the bug would survive while
looking addressed.
