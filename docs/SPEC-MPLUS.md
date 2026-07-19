# Pocket Raid Tools (PRT) — M5 Mythic+ Dungeon Analysis Spec

**Status:** BUILT v1 (2026-07-09, same day as the draft) · **Owner:** Wilson
Verified live against timed (+10 Pit of Saron, `qNk16HQdyan4GVTc`) and depleted (+20 Skyreach,
`xBkrAHjL2c3FG7Nd`) runs, desktop and phone tiers, plus a raid-report regression pass. §8 marks
what was verified. Open follow-ups: curated boss-ability/lieutenant refinement lists, cross-run
compare (**BUILT** as Keystone Compare, `docs/SPEC-MPLUS-COMPARE.md`), the p95 interaction budget
under formal measurement (**now measured** for the shared `Timeline`; a full board exceeds it — the
single-run remeasure + fix is folded into `SPEC-MPLUS-COMPARE.md` §11), and the over-timer completion
shape (still unobserved in the wild; handled defensively).
**Parent:** `docs/SPEC.md` (§1 vision, §5 WCL mapping, §6 model, §9 UI). This is the dedicated
spec the parent's process requires before a feature this size gets code.

> Bring the cooldown-timeline idiom to Mythic+ keystone runs: one run, segmented into the
> trash packs and bosses the group actually fought, showing when each of the five players
> pressed their defensives, majors, and utility along the way.

`[ASSUMPTION]` marks a default we run with unless changed. `[CONFIRM]` marks a decision to
settle before/while building. `[VERIFIED]` marks a WCL schema fact confirmed against the live
API on 2026-07-09 (introspection + real reports from zone 47), per the CLAUDE.md rule that WCL
specifics are never sourced from model memory.

**Locked decisions (2026-07-09, from scoping):**
1. **Focus: cooldown timing.** The M1 timeline idiom mapped onto a keystone run. Deaths,
   interrupt-coverage analytics, and pacing views are explicitly later.
2. **Comparison model: single-run deep dive.** One run at a time, segmented by packs/bosses.
   Cross-run alignment can layer on later without rework (runs of one dungeon already group).
3. **Audience: any log.** Pug/general review; no assumptions about recurring rosters.

---

## 1. Goal & scope

The analyst pastes a report that contains keystone runs and gets the same quality of
cooldown review the raid views give: for each run, a timeline of the five players' tracked
casts, organized by the run's own structure (pack, boss, pack, boss...), instead of the raw
30-minute wall of time WCL shows.

**In scope (v1):**
- Detect keystone runs in a report and present them as first-class content (not mislabeled
  raid pulls).
- **Run timeline view:** rows = the 5 players, x = run time, with **segment markers**
  (trash packs and bosses from WCL `dungeonPulls`) playing the role phases play in raids.
  Death markers as in raids.
- **Boss segments as green marquee bands** `[DECIDED 2026-07-09]`: each boss segment renders
  as a light green shaded span (the phase color channel, applied as a band instead of a
  line), labeled with the boss name. Trash boundaries stay lighter marks.
- **Expandable enemy ability timeline per segment** `[DECIDED 2026-07-09]`: expanding a boss
  band reveals that boss's cast timeline for the segment (icon marks, like the raid boss
  row). For trash segments, the enemy row includes **only the segment's important
  lieutenant mobs**, identified from real data: WCL names each trash segment after its
  notable mob, so v1 scopes the row to the segment's namesake NPC(s). A curated
  per-dungeon refinement list can override later (the `bossAbilities.ts` pattern; dungeon
  boss segments already carry journal encounter ids).
- **Run identity everywhere:** key level, affixes (names + icons), result (timed +N /
  completed over timer / depleted), duration.
- Segment-based navigation (jump the zoom window to a pack/boss).
- The existing lane/category filters, player header kit, tooltips, and drawer all work
  unchanged (the taxonomy is class-based, not raid-specific).

**Out of scope (deferred, in rough priority order):**
- Cross-run comparison/alignment (the raid tool's across-pulls trick, applied to runs).
- Interrupt/stop **coverage** analytics (which enemy casts got through). Kick casts already
  render as normal interrupt-lane marks; the analytics need enemy-cast correlation.
- Pacing/route view (time vs timer per segment).
- **Curated** dungeon-boss ability whitelists and lieutenant lists (the `bossAbilities.ts`
  per-encounter pass, extended to dungeons). v1 ships the data-driven enemy rows above;
  curation refines which abilities matter, per dungeon, as a follow-up pass.
- M2 Deaths / M3 damage-taken views for dungeons (those tabs are WIP-gated even for raids).
- Non-keystone dungeon logs (normal/heroic/timewalking); they keep flowing through the raid
  path as they do today.
- Keystone par times ("beat the timer by 1:23"): not in the fight payload; needs a curated
  per-dungeon table. v1 states the result WCL gives (timed +N or not), never a made-up margin.

---

## 2. User journey

1. Analyst pastes a report code from a keystone session (their own group or a pug log).
2. Overview shows a **Mythic+ section**: one panel per dungeon, one card per run:
   `+22 · Timed +1 · 27:47 · <affix icons>` or `+22 · Depleted · 29:10`.
3. Opens a run: the run timeline. Five class-colored player rows; trash boundaries labeled
   with the pack names WCL assigns ("Dread Raven"); boss segments as light green marquee
   bands ("Ranjit").
4. Expands a boss band: the boss's own casts appear as an icon row for that segment, so
   player defensives read against what the boss was doing. Expanding a trash segment shows
   the same for its lieutenant (namesake) mobs only.
5. Phone-first: opens zoomed to the start; taps a segment in the rail (or swipes along the
   axis) to jump the window to the pull where things went wrong; reads who held defensives.
6. Filters work as in raids: isolate Defensives, or one player's kit, in under 100ms.

---

## 3. WCL data mapping `[VERIFIED]`

All confirmed live on 2026-07-09 (schema introspection + reports `xBkrAHjL2c3FG7Nd`,
`9pwLht6YQzJkq7B1`, `WQA7CVkpN9q8BhmL`, `zxyqhmbJ3WdYV41T`, `qNk16HQdyan4GVTc`, zone 47).

- **A keystone run is one `ReportFight`** with `difficulty: 10`. Whole-run fights carry a
  **nonzero synthetic per-dungeon `encounterID`** (e.g. 10658 Pit of Saron, 12811 Magisters'
  Terrace), so `groupFightsByEncounter` already buckets runs of one dungeon together, and
  M+ fights are NOT dropped by the `encounterID === 0` trash filter.
- **Keystone fields on the fight:** `keystoneLevel` (int), `keystoneAffixes` (int ids, e.g.
  `[9, 10, 147]`), `keystoneBonus` (1..3 when timed), `keystoneTime` (clear time ms),
  `rating` (float). Depleted/abandoned runs: `kill: false` and bonus/time/rating null.
  Timed: `kill: true`, `keystoneBonus >= 1`, `keystoneTime` set.
  `[CONFIRM at build]` a completed-over-timer run (expected `kill: true` with bonus 0 or
  null); treat "kill && !bonus" as "Completed (over timer)" defensively.
- **`fight.gameZone { id name }`** names the actual dungeon (fight.name matches it).
- **`fight.dungeonPulls[]` is the segment list:** each has `id`, `encounterID` (0 = trash
  pack, else the boss's journal encounter id), `name` (key mob or boss name), `kill`,
  `startTime`/`endTime` (report-relative ms, same basis as the fight), `enemyNPCs`
  (`ReportDungeonPullNPC`: gameID + instance ranges; **no** `instanceCount`, unlike
  `ReportFightNPC`). Gaps between segments = travel/downtime.
- **M+ fights have no `phaseTransitions`** (observed 0 everywhere). Segments are the phase
  analog.
- **Affix names/icons:** `gameData { affixes { id name icon } }` (51 rows; e.g. 9 Tyrannical,
  10 Fortified, 147 Xal'atath's Guile). Static per patch; cache like any other response.
- **Mixed reports are real:** one log can contain M+ runs (diff 10), raid bosses (diff 5),
  timewalking (diff 24), report-level trash (`encounterID 0`). Detection must key on
  `difficulty === 10` at the fight level, not on the report zone.
- **Events:** the existing batched `EVENTS_QUERY` path works unchanged; a run is one fight id
  and casts/deaths window per fight exactly as raid pulls do. Cost stays modest: 5 players,
  filtered server-side to tracked ability ids, same as today.
- **Enemy casts for the segment rows:** `ENEMY_CASTS_QUERY` already exists (Enemies
  hostility + filterExpression). For dungeons the filter is by **source**, not ability id:
  the boss NPC of each boss segment, plus each trash segment's namesake NPC(s), resolved by
  matching `dungeonPulls[].name` against `masterData.actors` NPC names and their
  per-segment `enemyNPCs` ids. `[VERIFY at build]` the exact filterExpression form for
  source scoping (`source.id in (...)` vs per-actor `sourceID`); fall back to fetching
  unfiltered enemy casts for the run and filtering server-side if expressions disallow it
  (one paginated query per run, cached forever, acceptable).
- Enemy cast marks keep only **named** abilities (present in `masterData.abilities` with a
  name), deduped when the same spell repeats within a short window, so the row reads as a
  mechanic timeline rather than a spam log.

---

## 4. Domain model changes (`packages/core`)

Additive; raid payloads are untouched.

- **`Fight`** gains optional `keystoneLevel?`, `keystoneAffixes?: number[]`,
  `keystoneBonus?`, `keystoneTime?`, `rating?`, `gameZoneName?`, and
  `dungeonPulls?: Array<{ id, encounterID, name, kill, startTime, endTime }>`.
- **`EncounterGroup`** gains `kind: 'raid' | 'dungeon'` (derived: any pull with
  `difficulty === 10`). Grouping itself is unchanged (verified: synthetic dungeon
  encounterIDs already group runs correctly).
- **New `SegmentMarker`** `{ id, name, boss: boolean, encounterID, kill: boolean | null,
  startMs, endMs }` (ms relative to run start, mirroring `PhaseMarker.offsetMs`;
  `encounterID` is the boss journal id for boss segments, 0 for trash).
- **Enemy rows reuse `TimelinePull.bossUses`** (the raid boss-row shape, `CooldownUse[]`
  with `actorId` = the casting enemy). For dungeon runs it holds boss + lieutenant casts
  across the whole run; the client clips to a segment's window when that segment is
  expanded. One payload, no new mark type.
- **`TimelinePull`** gains `segments?: SegmentMarker[]` and
  `keystone?: { level, affixes: AffixRef[], result: 'timed' | 'over' | 'depleted', bonus?,
  timeMs? }` where `AffixRef = { id, name, icon? }`. `pullLabel` branches for runs:
  `"Run 2 — +22 Timed (27:47)"` (the label copy itself avoids em dashes; match the existing
  raid label separator, whatever it renders as today).
- **`ReportMeta`**: no structural change; dungeon groups ride in `encounters` as today.
  `[ASSUMPTION]` Overview splits raid vs M+ sections by `kind`, keeping one payload.

---

## 5. Server changes (`apps/server`)

- **`REPORT_QUERY`**: add the keystone fields, `gameZone { id name }`, and `dungeonPulls`
  (id, encounterID, name, kill, startTime, endTime) to `fights`. Changing the query text
  changes the cache key, so old cached reports simply refetch on next open; no migration.
- **New `AFFIXES_QUERY`** (`gameData.affixes`), fetched through `wclRequest` (cached
  forever; it is patch-static). Joined server-side so the client never sees bare affix ids.
- **`services/report.ts`**: map the new fields through; derive `kind` per encounter group.
- **`services/cooldowns.ts`**: unchanged player-cast fetch path.
  `buildEncounterCooldownTimeline` maps `dungeonPulls` to `segments` (offsets relative to
  fight start) and fills `keystone`. For dungeon groups, `bossUses` is filled from the
  source-scoped enemy-cast fetch (§3): boss NPCs of boss segments + trash namesake NPCs,
  named abilities only, spam-deduped.
- **Anything keyed on phases** (phase labels, align-to-phase) must tolerate the empty
  phase list, which it already does for raid fights with no transitions.

## 6. Web changes (`apps/web`)

Per DESIGN.md (sharp, grayscale chrome, color = data) and the RESPONSIVE.md slot contract
(a new section = nav entry + rail source + content view; zero new media queries).

- **Overview:** a Mythic+ section renders dungeon panels with run cards: key level, result,
  duration, affix icons (square `SpellIcon`s off the Wowhead CDN with badge fallback, as
  everywhere). Result uses the existing progress-color channel: timed = the kill/green
  treatment, over-timer = partial, depleted = the wipe treatment. `[ASSUMPTION]` sort runs
  chronologically like pulls.
- **Encounter view for `kind: 'dungeon'`:**
  - Run labels replace pull labels; the boss-% chip becomes the result chip (+22 Timed).
  - `DIFFICULTY_LABEL` gains 10 = "Mythic+" (and stops rendering "Diff 10").
  - **Segment rendering** `[REVISED 2026-07-09]`: every segment renders as a labeled
    marquee band spanning its pull — boss segments in the **light green** phase color
    (honoring "color is data"), trash segments in a **neutral grayscale wash** (a pack is
    structure, not data), labeled with the boss/lieutenant name on the axis. Unshaded gaps
    between bands read as travel/downtime. Any band click toggles segment focus.
    (Originally trash boundaries were dashed phase-channel lines with tooltip-only names;
    revised same day so which boss/lieutenant is active reads at a glance, per pull.)
  - **Enemy row:** always on for a run `[REVISED 2026-07-09]`, rendered with the existing
    boss-row machinery (sticky row, icon marks + tooltips). Unfocused it spans the whole run,
    each segment contributing its boss/lieutenant casts clipped to its own window (labeled
    "Enemies"); tapping a boss band (or a trash segment label) scopes it to that one segment
    and names it. Originally collapsed-by-default; revised same day for lieutenant support
    (the scoped-per-segment merge is not the full-run enemy dump the default guarded against).
  - **Segment navigation:** the rail lists the run's segments (name, duration, boss flag);
    tapping jumps/zooms the timeline window to that segment. On phone the timeline already
    opens at a ~120s window, so "jump to segment" is the primary way to move through a
    30-minute run. `[ASSUMPTION]` when multiple runs of a dungeon exist, the rail groups
    segments under a run selector, mirroring the pull sidebar.
  - The by-player (across runs) tab remains available and honest (rows = runs, aligned at
    run start, no phase alignment offered since there are no phases).
  - Timeline copy: the "Pull started/ended at" shading titles become run-aware.
- **Performance:** a 30-minute run at 5 players is fewer marks than a 20-minute raid night
  at 20 players; the <100ms filter budget must hold. Verify with Playwright on :5173,
  phone viewport included, per the standard recipe.

---

## 7. Implementation plan

1. **Core:** types (§4), segment/keystone mapping in `normalize.ts`, run labels, `kind`.
2. **Server:** query additions, affix join, cooldowns segments (§5). Restart-server gotcha
   applies (db.ts untouched, but core changed).
3. **Web, structure:** Overview M+ section; encounter-view branching on `kind`; difficulty
   label; result colors.
4. **Web, timeline:** segment markers + rail navigation + zoom-to-segment.
5. **Verify:** typecheck + build; load real zone-47 reports (mixed, timed, depleted);
   Playwright screenshots desktop + phone tiers; confirm raid reports render byte-identical
   to before (regression gate).
6. **Docs:** SPEC.md gets an M5 row pointing here; TAXONOMY.md unaffected.

Atomic commits per step, as always.

---

## 8. Acceptance criteria

- [x] A report containing keystone runs shows dungeon panels on the Overview with one
      card per run: dungeon name, key level, affix icons with names on hover, result
      (Timed +N / Completed over timer / Depleted), duration. *(Verified 2026-07-09.)*
- [x] Opening a run shows the 5 players' tracked casts at correct run-relative times, with
      every segment as a labeled band (boss = green, trash = neutral, downtime = unshaded
      gaps); death markers render. *(Revised 2026-07-09 from dashed trash lines.)*
- [x] Focusing a boss segment shows that boss's cast timeline (named abilities, real icons)
      clipped to the segment; focusing a trash segment shows only its namesake
      lieutenant's casts. Enemy casts ride the cooldown payload (one cached query per
      encounter, nothing fetched twice). *(Revised 2026-07-09: the enemy row is now always
      visible for the full run, per-segment scoped; focus narrows it. Verified desktop and
      phone tiers, no console errors.)*
- [x] Tapping a segment in the rail focuses (zooms) the timeline on that segment; tapping
      again (or Full run) returns. Phone rail sheet closes on pick.
- [x] Lane/category filters and the player header kit work exactly as in raids.
- [ ] p95 interaction < 100ms on a full run: honored by construction (client-side filters,
      memoized rows) but not yet formally measured.
- [x] Runs of the same dungeon in one report appear as sibling runs of one group; mixed
      raid + M+ reports show both, raid views unchanged.
- [x] Depleted and timed runs both render sanely (no null crashes on absent
      keystoneTime/bonus/rating).
- [x] Affix names/icons come from live `gameData`, never hardcoded; no em dashes in any new
      copy.
- [x] Raid reports render exactly as before (no regression in labels, colors, phases).

---

## 9. Risks

- **Long-axis usability.** 30 minutes on one axis is the real design risk; mitigation is
  segment-jump navigation plus the existing zoom window. If it still reads poorly, a
  per-segment clipped view (rows = players, x = segment time) is the fallback, and the
  Timeline's row contract already supports it.
- **`dungeonPulls` coverage.** Segments come from WCL's chunking; short logs or odd
  uploads may have sparse/absent `dungeonPulls`. The view must degrade to an unsegmented
  run timeline, not break.
- **Over-timer completions unobserved.** The bonus-0 shape is asserted, not yet seen in the
  wild; handled defensively (§3).
- **Result-color semantics.** Timed/depleted coloring must stay within the "color is data"
  budget and read distinctly from boss-% progress; settle in build against DESIGN.md.

---

## 10. Decision record

- 2026-07-09: scope locked to cooldown timing, single-run deep dive, any log (owner, via
  scoping questions). Deaths/kicks/pacing analytics deferred. This spec drafted.
- 2026-07-09 (owner): boss segments render as light green marquee bands (phase treatment
  as a span); each segment is expandable to an enemy ability timeline; trash enemy rows
  include only important lieutenant mobs. v1 lieutenant signal = the segment's namesake
  NPC (WCL's own naming), curated per-dungeon lists as a later refinement.
- 2026-07-09 (owner asked for "lieutenant support on the timeline"): the enemy row is
  always visible for a run, each segment contributing its boss/lieutenant casts clipped
  to its own window; segment focus scopes it as before. Supersedes collapsed-by-default.
  Checked for a WCL-native lieutenant flag first: `masterData.actors` `subType: 'Boss'`
  marks only real encounter bosses (incl. council members like Ick and Krick, Darkfang,
  Shadewing) and never trash mobs, in both test reports. So namesake naming remains the
  lieutenant signal; curated per-dungeon lists stay the deferred refinement.
- 2026-07-09 (owner): per-pull breakpoints with active-enemy labeling. Every segment is a
  labeled axis band (trash = neutral grayscale variant, boss = green), each pull's span
  delimited on the rows, downtime as unshaded gaps; the dashed trash start-lines retired.
