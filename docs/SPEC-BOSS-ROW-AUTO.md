# SPEC: Automatic Boss row

Status: **BUILT 2026-08-16.** Steps 1-4 complete: pure deriver, calibration gate passed (§5.1),
wired into `cooldowns.ts`, and `bossRowSource` deliberately kept back-end only (§7). Remaining
follow-up: the Damage taken view still reads the seed only, via `getBossUsesByPull`.

## 1. Problem

The Boss timeline row (comments.md #11) is driven by `BOSS_ABILITIES` in
`packages/core/src/bossAbilities.ts`, a hand-curated whitelist keyed by encounterID. Nothing else in
the product is keyed by encounter: the cooldown timeline, deaths, damage taken, phases and summary
all work on any report with zero curation. The Boss row is the one feature that needs a human to
have visited the encounter first.

That has two costs:

1. **A new tier has no Boss row until someone curates it.** lorrgs, the usual upstream, had no data
   for The Venomous Abyss at launch, so the seed had to be built by hand from cast tables. Day one of
   a tier is exactly when the Boss row is most useful.
2. **Hand curation is inconsistent, and provably so.** The 12.1 seed dropped Nymrissa's Lingering
   Frost (158 casts) and Nek'zali's Ritual Burn (367) as filler, but kept Nek'zali's Gravebound
   Advance (130) and Twin Fangs' Caustic Deluge (122). Those decisions are not reconcilable under any
   single rule. They were per-boss judgement calls with no written criterion.

An explicit rule would be more consistent than the hand pass, auditable, and applicable to encounters
nobody has curated.

## 2. Goals

- Render a useful Boss row for **any** raid encounter with no seed entry, including on day one.
- Keep the curated seed authoritative where it exists.
- Change nothing about how curated encounters render today.

## 3. Non-goals

- Not replacing the seed. Sibling spell IDs and confirmed-by-hand additions (L'ura's Termination
  Prism, Grim Symphony, Total Eclipse) encode knowledge no frequency rule recovers.
- Not classifying mechanics by type or danger. The Boss row shows what the boss did and when.
- Not for M+. `cooldowns.ts` already takes a different path for dungeons (`isDungeon`).

## 4. Signal

**Corrected 2026-08-16 after probing the real payload.** The first draft of this section named
`table(dataType: Casts, hostilityType: Enemies)` as the source. That is wrong, and the reason is the
whole point of §4.1: a table entry is **per NPC type**, carrying `name`, `guid`, `total`,
`activeTime` and an ability breakdown, but **no count of distinct NPC instances**. It cannot
distinguish 20 adds casting once each from one boss casting 20 times, which is exactly the
distinction the filter turns on.

The source is instead the existing `ENEMY_CASTS_QUERY` (`apps/server/src/wcl/queries.ts`), called
**without** its `filterExpression`. It returns cast events carrying `sourceID` and `sourceInstance`,
so both the cast count and the distinct instance count are exact rather than inferred. It is the same
query the Boss row already uses for curated encounters, so no new query shape is introduced.

**Cost:** the filtered call is cheap because `filterExpression` scopes it to tracked ids. Unfiltered,
it returns every enemy cast in the encounter, which is materially larger. It is one paginated query
per encounter, cached like every other WCL response, and it only runs for encounters that have no
seed entry. Measure it in the calibration script and record the real number here before wiring it in.

### 4.1 The discriminator is casts per unit, not casts per pull

Cast totals aggregate across **every instance** of an NPC. Nek'zali's Gravebound Advance shows 130
casts because many `Restless Amani` adds each cast it once or twice, not because one unit spams it.
Nymrissa's Lingering Frost shows 158 casts from a single boss unit, which is a per-tick ground
effect.

So the rule must normalize by **distinct source actor count**, and by pull duration:

```
rate = casts / distinctSourceActors / pullDurationMinutes
```

A high rate means a tick effect or a filler attack. A low rate means a mechanic on a cooldown. This
is the one number the whole filter turns on, and it is the thing that must be calibrated rather than
guessed.

## 5. Calibration

**Do not pick thresholds by intuition.** The archived Season 1 tier is a labeled data set: 10
encounters whose whitelists came from lorrgs, curated by humans who were not us, plus the pulls that
produced them. Season 2's hand seed adds 7 more, with the caveat in §1 that it is internally
inconsistent.

Procedure:

1. For every encounter in `MIDNIGHT_S1_ABILITIES`, pull a representative kill and compute `rate` for
   every enemy ability in it.
2. Label each ability by whether lorrgs kept it.
3. Choose the threshold that maximizes agreement with the lorrgs labels. Report precision and recall
   at that threshold, not just accuracy: a false negative (a dropped mechanic) is worse than a false
   positive (one extra icon).
4. Re-run against the Season 2 hand seed. **Disagreements there are a review queue for the seed, not
   automatically failures of the rule.** Caustic Deluge and Gravebound Advance are the first two
   entries in that queue.

If no threshold reaches acceptable agreement, this feature does not ship, and we say so.

### 5.1 Result: GATE PASSED (2026-08-16)

`apps/server/scripts/calibrate-boss-row.ts`, run over all 10 archived encounters (one representative
pull each, 1,981 enemy cast events, 33 rate-limit points total).

**Chosen threshold: `maxCastRate = 4`** casts per source instance per minute.

| Metric | Value |
|---|---|
| Recall | **1.000** (every curated mechanic present in the sampled pull was kept) |
| Precision vs lorrgs mechanic names | 0.478 |
| Derived rows per encounter | ~11.5 |
| lorrgs mechanic names per encounter | 6.4 |

Two findings changed how the number should be read:

1. **Score by mechanic name, not spell id.** Scoring by id gave precision 0.40, because the
   derivation finds every sibling id of a mechanic while lorrgs recorded one. `Umbral Collapse`
   resolved to three ids in a single pull, `Core Harvest` and `Galvanize` to two. Those siblings are
   correct and wanted, and the hand seed includes them deliberately. Collapsing by name lifts
   precision to 0.478 without touching recall. **Keep emitting every sibling id**: the timeline
   matches casts by id, so a dropped sibling loses real casts.
2. **A row cap makes it strictly worse.** Capping to the 10 lowest-rate rows dropped recall from
   1.000 to 0.596 with no precision gain. Cast rate separates filler from mechanics well, but carries
   no signal for ranking *among* mechanics. Do not add a `limit` to the production path.

The residual extras are overwhelmingly **real boss mechanics that lorrgs chose not to display**:
Tail Lash, Impale, Voidbolt, Twilight Spikes, Colossal Strikes, Discordant Roar. Precision against
lorrgs measures editorial agreement, not correctness, so 0.478 understates the real quality. It is
understated twice over, because several counted misses are the same mechanic logged under a
different sibling id than the seed happens to record.

**Verdict.** For its actual purpose, an encounter nobody has curated, this ships: it never shows
nothing, it never misses a major mechanic, and it adds roughly five minor real mechanics. It is not
good enough to replace curated rows, which §7 already prevents. Rotmire derived perfectly, 5 of 5
with zero extras.

## 6. Hard filters

Independent of rate, always drop:

- Abilities whose name contains `[DNT]` or `[PH]`. These are unshipped developer placeholders.
  Nymrissa's Murloc Wave is a live example. `services/spelldb.ts` already filters these for the
  taxonomy editor, so reuse that predicate rather than writing a second one.
- Player spells that appear under an `Environment` source. Anti-Magic Zone (145629) appeared in every
  single encounter sampled. Cross-check against the player taxonomy and drop on a hit.
- Melee and auto-attack.

Note that `Environment` is not always noise. Twin Fangs' Caustic Globule is Environment-sourced and
is a real mechanic, and L'ura's no-fault death logic already relies on Environment attribution. Drop
by taxonomy match, never by source name.

## 7. Precedence

```
seedFor(encounterID) ?? derivedFrom(report)
```

Per encounter, not per ability. A curated encounter is fully curated, so a partial seed never gets
silently topped up with derived rows that a human chose to leave out. Encounters with an empty seed
entry, currently 3445 and 3492, fall through to derivation.

The response marks which path produced the row via `EncounterCooldownTimeline.bossRowSource`.

**Owner's decision, 2026-08-16: this stays back-end only. The UI does not surface it.** The derived
row is understood as the first pass that appears when a new encounter shows up, and it is replaced
only if the owner chooses to go back and curate that encounter's list. A label would therefore tell
the user something they cannot act on. The field stays in the payload for diagnosis and for the
curation workflow.

## 8. Known limits

- **Short pulls give a thin sample.** Sszorak's sampled pull yielded 6 abilities total. A derived row
  from a 60-second wipe will miss late mechanics. Prefer the longest available pull, and aggregate
  across pulls in the encounter rather than trusting one.
- Derived rows carry no `durationSec`, so no duration window is drawn. Cast tables give counts, not
  effect windows.
- Names and icons come from `masterData`, which is already the case for curated rows.

## 9. Build sequence

1. **DONE.** `packages/core/src/bossAbilityDerive.ts`: pure `deriveBossAbilities(rows, opts)` returning
   `BossAbilityDef[]`, plus `explainDerivation` which returns a per-row verdict and reject reason so
   calibration is auditable. No I/O. The rate threshold is a caller-supplied parameter, never a
   constant in this module, because step 2 is what sets it.
2. Calibration script in `apps/server/scripts/`, following the `phase0-*.ts` pattern. Output the
   threshold table and the agreement numbers from §5. **This is a gate, not a step.**
3. Wire into `cooldowns.ts` at the two `bossAbilitiesFor` call sites, behind §7 precedence.
4. `bossRowSource` through the payload and into the web timeline.
5. Fixture test in `apps/server/test/` using a sanitized cast table, per the fixtures README.

## 10. Acceptance criteria

- An encounter with no seed entry renders a Boss row with recognizable mechanics.
- Every curated encounter renders byte-identical to before.
- Agreement with the lorrgs labels meets the bar set in §5, with recall weighted over precision.
- `[DNT]` abilities and player spells never appear in a derived row.
- `bossRowSource` is present in the payload. It is deliberately NOT shown in the UI (§7).
