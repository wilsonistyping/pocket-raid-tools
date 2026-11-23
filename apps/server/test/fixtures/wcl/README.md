# WCL fixtures (Phase 0 / 0b capture)

Sanitized, committed test evidence for `docs/SPEC-MPLUS-COMPARE.md`. **Not production source** and
deliberately not under `src/`: the server `tsconfig` includes only `src`, and these are test inputs.

| Field | Value |
|---|---|
| **Captured** | 2026-07-14 (Phase 0), 2026-07-15 (Phase 0b) |
| **Season zone** | 47 "Mythic+ Season 1" (Midnight) — the only **unfrozen** zone carrying difficulty 10 |
| **Keystone difficulty** | `{ id: 10, name: "Dungeon" }`. **10 is a discovery constant**: no WCL field marks a zone as M+, and the name is "Dungeon", so name matching is worse. |
| **Rankings sample** | Pit of Saron (encounter 10658), DemonHunter / Havoc, `metric: dps` |
| **Live sample behind these** | 300 rows / 3 pages: 234 unique named characters, 56 repeats, 4 hidden |
| **Run sample** | fight 4 of an 11-keystone-run report (9 deaths, 5 friendlyPlayers) |
| **Captured by** | `apps/server/scripts/phase0-mplus-compare.ts`, `phase0b-deaths-and-spec.ts` |
| **Sanitized by** | `apps/server/scripts/phase0-make-fixtures.ts` |
| **Raw, unsanitized** | `data/phase0/` (**gitignored**) |

## Files

| File | Covers |
|---|---|
| `rankings-havoc-pitofsaron.json` | ranking envelope + row shape, ordering, dedupe inputs |
| `report-query.json` | `friendlyPlayers`, `masterData.actors`, 2 keystone fights, `dungeonPulls` |
| `report-query-ambiguous-actor.json` | **SYNTHETIC** cross-realm name collision → actor fallback |
| `deaths-fight-unscoped.json` | 9 deaths (whole fight) — the reference |
| `deaths-fight-scoped.json` | 3 deaths (`sourceID`-scoped to the victim) |
| `casts-fight-scoped.json` | scoped cast rows for the row builder |
| `combatantinfo-fight.json` | canonical `specID` + `talentTree` — the **hero-bug** repair shape, and the id-space trap |
| `playerDetails-combatantInfo.json` | fight-scoped spec **names** (own-run source); `server`/`region` for the fallback; the hero-bug `talents: []` shape |
| `season-zones.json` | 1 unfrozen keystone + 3 frozen keystone + 2 **non-keystone** |
| `classes.json` | 13 classes/specs incl. Devourer; `GameSpec` has **no role** |
| `_context.json` | provenance for the event fixtures (sanitized) |

## Sanitization

Identities are replaced **deterministically**; nothing else is altered.

- **Character names** → pseudonyms (one deliberately Unicode). **Report codes** → `FIXTURECODE<nn>`.
  **Server names** → pseudonyms. **Guild** → one fixed identity.
- **Dropped:** gear, stats, artifact, heartOfAzeroth (real item data, no test needs it).
- **Untouched:** every numeric/structural value (`amount`, `bracketData`, `hardModeLevel`,
  `startTime`, `duration`, `fightID`, `affixes`, `score`, `sourceID`, `targetID`, `killerID`).
- **Event fixtures need no name sanitization**: they carry only report-local numeric ids.

## Preserved on purpose (do not "clean up")

Each exists because a parser or rule must survive it.

- **`Aeliniel` appears 3x at +24 / +23 / +22.** One character, **separate attempts**, different
  brackets. Dedupe must **keep all three** (locked decision #3).
- **Rows 1-2 are the ordering proof:** **+24 @ 268,090 dps ranks ABOVE +23 @ 272,198 dps**. Rankings
  are bracket-aware, not DPS-ordered. Never re-sort.
- **No named row has a `rank` field.** Rank is **positional**. The generator **fails the build** if a
  named row carries one, because the probe injects a positional `rank` into its own analysis objects
  and an earlier fixture copied it, defeating this exact test. Hidden rows *do* carry a real `rank`.
- **Two `hidden: true` rows**, both at **+21**, with **`a:`-prefixed unfetchable codes** and **no
  `server`**. Detect anonymity on `hidden === true`, not the name. These also reproduce the trap that
  fooled the first analysis pass: keyed by name alone they collapse into one pseudo-character and
  masquerade as a same-bracket duplicate, so **hidden rows must be excluded from character-identity
  logic**.
- **`보오롱`**: a Unicode name (live data also has `Mikæl`, `Vändest`). This is why events are scoped
  by numeric `sourceID` and never by a `source.name = "..."` filter expression.
- **5 rows with `guild: null`** (live: 69/100 present).
- **`count === rankings.length`.** The live page had `count: 100` == its page length. The subset keeps
  the invariant true: **`count` is the page length, never a leaderboard total.** There is no total.
- **`report-query.json` holds two keystone fights.** A report is a session (the real one held 11
  runs), which is why encounter-scoped fetching is wrong for a single board row.
- **`deaths-fight-unscoped` (9) vs `deaths-fight-scoped` (3).** The pair is the evidence that the
  **`sourceID` argument is EFFECTIVE** (server returned only the victim's 3) while the **`targetID`
  argument is IGNORED** (returned all 9). Note the payload shape: `{ sourceID: -1, targetID: <victim>,
  killerID: <killer> }` — the argument's semantics and the payload's field are **not** the same
  thing. Judge a scoped param on its **raw** row count; a local filter will hide that it was ignored.
- **`playerDetails-combatantInfo.json` keeps `server` and `region`.** An earlier version stripped
  them, which broke the actor-ambiguity fallback the fixture exists to exercise.
- **The two spec id spaces do not match, and this pair is the proof.** `combatantinfo-fight.json`
  carries **canonical** spec ids (Havoc = **577**); `classes.json` carries **per-class-local** ids
  (Havoc = **1**, Vengeance 2, Devourer 3). **Never compare them.** Compare resolves spec by **name**
  instead: `playerDetails-combatantInfo.json` has `specs: [{"spec":"Havoc"}]` and
  `icon: "DemonHunter-Havoc"`, which match the picker's `class.slug` + `spec.name` directly. That is
  why Compare needs no Raidbots `specId` join; `combatantinfo-fight.json` remains only as the
  hero-spec bug's repair shape.
- **`playerDetails-combatantInfo.json` keeps all five players, including the Havoc DH.** An earlier
  generator sliced one player per bucket and dropped the ranked spec entirely, leaving a fixture that
  could not test "find the selected spec in this fight". Fight-scoped spec matters because
  `ReportMeta` drops spec for spec-swappers (report.ts:118/186).
- **`playerDetails-combatantInfo.json` has `talents: []` with a populated `talentTree`.** That is the
  hero-spec bug shape, not a capture error. See `docs/BUG-HERO-SPEC-DETECTION.md`.
- **`season-zones.json` includes non-keystone zones.** The selection rule must reject them; a fixture
  of only keystone zones cannot test that.

## Synthetic fixtures

`report-query-ambiguous-actor.json` is **hand-built, not a capture**, and says so in a `_synthetic`
field. Live data had **no** cross-realm name collision (234/234 unique), so the ambiguity fallback has
no natural capture. It duplicates a name+class across two actors so name-only matching returns 2 and
must fall back to fight-scoped `playerDetails`. Note `masterData.actors` carries **no server field**,
which is exactly why the fallback exists.

## Regenerating

```
pnpm --filter @raid/server exec tsx scripts/phase0-mplus-compare.ts   # re-capture -> data/phase0/ (spends WCL points)
pnpm --filter @raid/server exec tsx scripts/phase0b-deaths-and-spec.ts
pnpm --filter @raid/server exec tsx scripts/phase0-make-fixtures.ts   # sanitize -> here
```

Rankings are **mutable** and the season rolls over, so a re-capture will not reproduce these rows. If
you re-capture, re-read "preserved on purpose" and confirm the new sample still covers each case; if
it does not, keep these files.

# Ula'tek review fixtures (`ulatek/`)

Sanitized captures behind the review tools (`docs/SPEC-ULATEK-REVIEW.md`), used by
`apps/server/test/review/`.

| Field | Value |
|---|---|
| **Captured** | 2026-11-22 and 2026-11-23 (probe passes for the spec) |
| **Report** | `FIXTURECODE10`: 8 Mythic pulls of Ula'tek (3492), 7 wipes and a kill |
| **Second report** | `FIXTURECODE11`: one 4.6 s window of fight 17 |
| **Raw, unsanitized** | `data/probe-ulatek/` (**gitignored**); evidence in `verify/findings.txt`. Index rows of pulls 2, 5, 6, the bump windows and Stage Two from `data/cache.sqlite` (gitignored; see the generator header for the routes that fill it). |
| **Sanitized by** | `apps/server/scripts/ulatek-make-fixtures.ts` (fails if a real player name or report code survives) |

## Files

| File | Covers |
|---|---|
| `report.json` | `REPORT_QUERY` `reportData.report`: all actors, the 3492 phase names, the 8 Mythic pulls with `phaseTransitions` |
| `index-rows.json` | per pull, the rows the filtered `ReviewEvents` index query returns (see "Per pull") |
| `window-f7-waves.json` | pull 7, 105.866 to 138.485 s (the waves window, opened 1 s before the boss wave begincast): positioned player rows and deaths |
| `window-bumps.json` | pulls 2 and 5: the cached live unfiltered eggLosses windows of every bump cluster (merged per pull). Victims at full rate, other players one row per second, deaths kept |
| `stage-two-f7.json` | pull 7, Stage Two (174.019 to 318.929 s): the cached live Stage Two query, cut down (see "Preserved on purpose") |
| `bump-single-victim.json` | `FIXTURECODE11` fight 17 around the Splash at 331.42 s: the only single-victim bump on record |

### Per pull in `index-rows.json`

| Pull | Source | Coverage |
|---|---|---|
| 1, 3, 4 | all-pulls anchor capture | `cast` and `begincast` rows of the anchor ids only (emitter, boss and tail waves, Coil setup, Coil). No egg, wave-damage or death rows. |
| 2, 5, 6 | the app's own cache (`data/cache.sqlite`): the live index response for the pull | whole pull, everything **except** Shell ticks 1307617 (pulls 2 and 5 have two-victim bumps only, so the partner fallback never reads them) |
| 7, 8 | full-pull dumps, filtered exactly like the index query | everything **except** Shell ticks 1307617 (dropped for size; neither pull has a bump, so the partner fallback never reads them). The live index query returned byte-identical rows for both pulls on 2026-11-23. |

## Sanitization

- **Player names** become pseudonyms in actor-id order (one Unicode). **Pet names** become `Pet <id>`.
  **Report codes** become `FIXTURECODE10/11`, the title becomes "Fixture report", the guild is
  null. NPC names are game data and stay.
- **Event rows** carry only numeric ids and need no renaming.
- **Dropped on event rows:** the resource stat block no review code reads (`classResources`,
  `attackPower`, `spellPower`, `armor`, `absorb`, `versatility`, `avoidance`, `itemLevel`) and the
  damage amounts (an `absorbed` row keeps its `amount`: it is the shield progress). **Kept untouched:** `timestamp`, ids, instances, `type`, `tick`, `stack`,
  `resourceActor`, `hitPoints`, `maxHitPoints`, `x`, `y`, `facing`, `mapID`, `killerID`,
  `killingAbilityGameID`.
- **`masterData.abilities`** keeps only the review ids.
- **`friendlyPlayers`** was captured for pulls 7 and 8 only; pulls 1 to 6 carry `[]`.

## Preserved on purpose (do not "clean up")

- **Pull 2's bump pair:** Splash rows 37 ms apart on actors 14 and 9, each the other's partner.
- **Pull 5's partner at 116 ms** (actors 14 and 3) proves the 120 ms bound is inclusive. The second
  cluster's partner (14) had already lost its Shell 409 ms earlier.
- **Pull 5, actor 19 at 134.35 s:** a wave hit that killed. Both the wave and the death rows fall
  inside 50 ms; the classifier calls it a wave loss.
- **Pull 7, actor 21 at 350.44 s:** a death at a Coil impact, with both soak rows present; it is a
  death loss, not a soak.
- **Boss resurfacing at 112.9 s:** Ula'tek's 1319282 cast is at (4595, 155327) in pulls 1, 3, 5, 6
  and (-4554, 155283) in pulls 2, 4, 7, 8; the bursts 4 to 6 emitters spawn on the opposite side.
- **Layouts:** pulls 1, 3, 5, 6 and pulls 2, 4, 7, 8 use two different emitter sets for bursts 4
  to 8 (letters A and B, from which side burst 4 spawns on). Keeping pulls of both layouts is what
  makes the letter test mean anything.
- **`bump-single-victim.json`:** one victim hit twice 199 ms apart, no second victim, so the
  partner is the nearest carrier (18), flagged `derived`.
- **Pull 2's four wave losses** include actor 17 at 118.676 s (wave hit at +12 ms that killed), which
  the first probe window missed.
- **Bump victims are kept at full rate** in `window-bumps.json`: closest approach reproduces only
  from every sample (pull 2: 0.59 yd at 128.806 s; pull 5: 1.14 yd at 133.437 s and 0.68 yd at
  133.801 s). Thinning them would change the answer.
- **Pull 6 at 134.11 s:** three Shell losses at a Coil impact whose Soul Constrictor lands 54 to 55
  ms after the removal. This is why the loss window is 100 ms, not the spec's 50. Actor 14 was also
  killed by that Coil hit (death at +89 ms), so it is a death loss, not a soak.
- **The f7 window is decimated** to at most one positioned row per player per second (raw: about
  9,400 player rows over 105.866 to 138.485 s). It proves tracks and bounds, not the gap rule; segment breaks are tested with
  hand-built rows in `positions.test.ts`.

- **`stage-two-f7.json` is a cut of the live response** (about 30,000 rows, 4 pages), to stay small:
  - every player at most one row per 8 s over the whole phase, and at the service's own rate
    (first row per 250 ms) from 200 to 206 s and within 1 s of each Noxious Shell pickup, so the
    egg links reproduce the live result (11 of 15 linked);
  - Doomscale Shell rows, every Hardened `removebuff`, and each egg's HP bracket rows, all kept;
  - egg rows at most one per 500 ms per egg;
  - Hardened `absorbed` rows (with `amount`, kept on absorbed rows only) for eggs 14 and 16 only, so
    shield marks exist for those two; both broke at 4,618,191, which is the derived max.
  The whole-phase sample spacing (every player's median at most 296 ms) was measured live, not here.

## Regenerating

```
pnpm --filter @raid/server exec tsx scripts/ulatek-make-fixtures.ts   # data/probe-ulatek + cache -> here, no WCL calls
```
