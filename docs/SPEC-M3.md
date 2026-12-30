# Pocket Raid Tools (PRT): M3 Damage-Taken Timeline Spec

**Status:** Included in local production builds for raids (2026-12-19). **Owner:** Wilson
**Parent:** `docs/SPEC.md` (§4 M3, §5 WCL mapping, §6 model, §9 UI). **Source request:** `comments/comments.md` #45.

> A by-pull (and across-pull) timeline for **damage taken** instead of player cooldowns: each
> tracked mechanic shows on the timeline as an icon on a player's row at the moment that player
> **registers the hit**. The motivating example is L'ura's **Heaven's Glaives**: seeing, per pull,
> exactly when each player ate the glaive.

`[ASSUMPTION]` marks a default we will run with unless you change it. `[CONFIRM]` marks a decision
to settle before or during build. `[VERIFY]` marks a WCL schema detail to confirm against the live
API at build time (never sourced from model memory: CLAUDE.md rule). `[DECIDED]` marks a locked
owner decision (see §11). `[CORRECTED]` marks a first-build statement the current behavior replaced.

---

## 0. Where this sits in the roadmap

Parent §4 splits **M3** into two parts.

- **M3.1 (this spec): the damage-taken timeline.** Show *what* hit each player and *when*, as an
  icon-on-a-row timeline, per pull and across pulls. No judgement about whether a hit was avoidable.
- **M3.2 (deferred, its own follow-up): avoidable-damage classification.** The curated, editable,
  per-encounter rule set that labels a specific hit "avoidable" (parent §4 M3, §12). This is M3's
  hard linchpin and is **out of scope here**, exactly as M2 surfaced what killed a player without
  asserting avoidability (`SPEC-M2.md` §1, §11).

---

## 1. Goal & scope

Per parent §1 this is a **troubleshooting** tool, not a ranking tool. The damage-taken timeline
answers questions the stock WCL damage-taken table cannot show at a glance:

1. **In this wipe, who ate Heaven's Glaives, and at what fight-time?** (by pull, rows = players)
2. **Does this mechanic keep catching the same people, pull after pull?** (across pulls, one player)
3. **When the boss casts the mechanic, how long until it lands on each player, and on whom?**
   (the damage marks read against the existing boss-cast row, comments.md #11)

The unit of interest is the **damage-taken event**: the moment a mechanic's damage *registers* on a
player. That includes fully-absorbed hits (amount 0, absorbed > 0): the hit still landed, which is
analytically meaningful (a soak that a shield ate is different from a soak nobody took). Misses,
dodges, parries and immunes (no amount, absorb or overkill) are dropped.

**In scope (M3.1):**
- A **Damage taken** view (new main view) with two sub-modes mirroring the cooldown view:
  **By pull** (primary: rows = players, one selected pull) and **By player** (rows = pulls, one
  selected player across pulls).
- A **mechanic picker** (which damage abilities to plot), discovered from the loaded report's real
  DamageTaken data (§5), defaulting to the encounter's marquee mechanics.
- Damage marks rendered with the **same icon-at-offset treatment** the cooldown timeline already
  uses, plus a damage-specific tooltip (amount / unmitigated / absorbed / overkill / % of max HP).
- Reuse of the existing **boss-cast reference row** (#11), **phase markers**, **death markers** and
  the across-pulls **phase alignment** (#10).

**Out of scope (deferred):**
- `[DECIDED]` **Avoidable-vs-unavoidable classification** (that is M3.2): M3.1 plots *that* a hit
  was taken and *how much*, never *whether it should have been*.
- **Healing / absorb attribution** ("which shield ate it, who cast it"). The mark shows absorbed
  amount; tracing the absorb back to a healer is M2/M4 territory, not this.
- **Damage *done* by friendlies** and **friendly-fire**: this view is enemy-to-friendly damage only.
- **Free-form event slicing** (arbitrary filterExpression): that remains M4.

---

## 2. User journey (parent §2, elaborated for damage taken)

1. Analyst has the encounter loaded (M1). Opens the **Damage taken** view.
2. The view lands on **By pull** for the most relevant pull (the same pull-selection logic the
   cooldown By-pull view uses), with a **mechanic bar** across the top listing the encounter's
   damage mechanics (icon + name), the marquee ones pre-selected.
3. The timeline shows one row per player; on each row, an icon sits at every fight-time that player
   registered a selected mechanic. A boss-cast reference row (#11) sits at top, so a glaive cast and
   the glaive hits that follow line up visually.
4. Analyst toggles the mechanic bar to isolate **Heaven's Glaives** and immediately sees which three
   players ate it at 1:47 in this wipe, and that one of them ate it twice.
5. Switch to **By player**: pick that player from the roster; their Heaven's Glaives hits show across
   every pull, exposing that they eat it on 6 of 9 pulls (a behavioural pattern, not a one-off).
6. Hover a mark: tooltip shows the hit amount, what was unmitigated, what got absorbed, overkill,
   and the fraction of the player's max HP. A hit linked to that player's death is marked in the
   death-red data color, tying visually to the M2 death the analyst can open next.

---

## 3. WCL data sources & queries

`[DECIDED-pattern]` **Two-tier fetch**, reusing the M2 shape (`SPEC-M2.md` §3) to respect the 3,600
pts/hr budget (parent §5): one cheap aggregate query to discover the mechanic list, then a scoped,
ability-filtered events query for the marks only of the mechanics the analyst actually plots.

### Event scope (both tiers)

Both tiers filter on the literal event direction:

```
target.type = 'player' and (source.disposition = 'enemy' or source.name = 'Environment')
```

(`DAMAGE_SCOPE` in `services/damageTaken.ts`.) Enemy-only would drop effects WCL assigns to the
Environment, such as Radiance and Deadly Venom. No scope would add player self-damage (Fel Armor,
Blessing of Dawn). Blessing of Dawn (210380) and the Shadow Word: Death backlash (32409) still reach
the scoped stream tagged Environment, so `buildDamageMechanics` drops both ids
(`NON_MECHANIC_IDS`).

### Tier 1: mechanic discovery (one aggregate query per 25 minutes of combat)
- **`report.table(dataType: DamageTaken, viewBy: Ability, filterExpression: <scope>)`**
  (`DAMAGE_ABILITIES_QUERY`) over groups of pulls that together cover the encounter, four at a time,
  with the totals and hit counts summed. A new pull changes only the last group. Entries are
  **`{ guid, name, abilityIcon, total }`, one per damage effect**.
- `[CORRECTED]` The first build read the default per-victim table and aggregated the nested
  `abilities`. WCL caps that nested list at the **top five abilities per victim**, so a mechanic that
  never ranked in a victim's top five was missing from every victim and from the picker. That is why
  Heaven's Glaives looked absent on the first test report. `viewBy: Ability` has no per-victim cap.
  The per-victim table (`DAMAGE_TAKEN_TABLE_QUERY`) now serves only the player summary.
- **`[VERIFIED 2026-12-19]` Heaven's Glaives is present.** The damage effect is **1254076**; the
  boss cast is **1253915**. Across the 37 Midnight Falls (L'ura, encounter 3183) pulls of the
  reference report, 539 hits landed and 13 missed. The earlier statement that it has no damage entry
  was wrong.
- The picker ranks mechanics by WCL's encounter-wide `total`, descending, then by ability id.
  WCL's handling of absorbs in this field is unconfirmed. Skip rows with `total <= 0`, a
  non-positive guid or an id in `NON_MECHANIC_IDS`.
- `DamageMechanic` carries **no hit count** at this tier, and **no victim count**: the table's nested
  targets are capped at five, so only events can say how many players were hit (§4 `victimCount`).
- A response with no `entries` array fails the request (`Missing damage ability table`) instead of
  serving an empty picker.
- This tier alone powers the **mechanic picker**. It carries no per-event timing, so it is light.

### Tier 2: the marks (scoped, ability-filtered events)
- **Query:** `fetchEvents(..., 'DamageTaken', filter)` runs **`REVIEW_EVENTS_QUERY`**:
  `dataType: All`, `hostilityType: Friendlies`, **`includeResources: true`**, `limit: 10000`, paginated
  by `nextPageTimestamp` (up to 200 pages). The filter is
  `type = 'damage' and (<scope> and ability.id in (<ids>))`, with the ids in **ascending order**
  so an equivalent selection hits one cache key. `dataType: All` is used because this is the only
  events query that returns per-hit resources; the `type = 'damage'` clause restores the damage-only
  stream.
- **Ids are validated against Tier 1.** Requested ids the table does not list are dropped; when none
  remain the events query is skipped and the payload carries the structure with empty marks.
- **`[VERIFIED 2026-06-29]` hostility is `Friendlies`, not `Enemies`.** On L'ura the mechanics
  (Shattered Sky, Disintegration, ...) are sourced from **L'ura herself, an `NPC`**, and
  `hostilityType: Enemies` returns **0 events**; `Friendlies` returns them correctly. Each returned
  event is `type: 'damage'` with **`targetID` = the friendly victim**, `sourceID` = the source
  actor, `amount` (post-mitigation), `unmitigatedAmount`, `absorbed`, `overkill`. (The earlier
  "DamageTaken requires Enemies" reading of `SPEC-M2.md` §10 was for the per-victim `sourceID`-bound
  query, and is the wrong perspective for this raid-wide, ability-filtered case.)
- **Resources.** With `includeResources`, a row carries hit points for **one** unit:
  `resourceActor` 2 is the target, 1 is the attacker. Only `resourceActor === 2` with
  `maxHitPoints > 0` counts as the victim's max HP. This is the source of `hpPctMax` (§4).

### Grouping: sustained trains versus separate impacts

`normalizeDamageTaken` groups hits into **streams** keyed by victim, ability, **source actor,
source instance** and **life** (a victim's life ends at each of their deaths; a hit at the death
offset belongs to the life it ends, so a battle-resurrected player starts a fresh stream). Hits from
different sources or source instances never merge. Each stream is then cut by `splitRuns` into
marks:

- **Ordinary window.** Hits at most `COALESCE_GAP_MS` (1500 ms) apart join when the next hit
  carries WCL's `tick` flag or both hits are direct and at least `TRAIN_MIN_GAP_MS` (500 ms)
  apart. A direct impact after a tick always starts a new mark. On Ula'tek pull 6, Caustic Waves
  hits at 63.107 s, ticks at 64.129 s and hits again at 64.794 s. The second impact stays
  visible. Direct hits closer than 500 ms also stay separate in a Heaven's Glaives volley.
- **Inferred cadence:** WCL does not flag every periodic effect (Coalesced Venom, Dreadful Presence).
  Within a chain of hits at most 2300 ms apart, a **sustained** sequence (at least 5 hits spanning at
  least 4000 ms) is treated as one window when at least half its gaps are rapid (< 500 ms) or slow
  (> 1500 ms). Both cadences require matching tick flags. A slow cadence also requires a gap
  of at least 500 ms so a close second impact on a slow pulse stays separate.
- **Breaks:** a hit linked to a death (below) breaks the window on both sides, so a lethal hit is
  always its own mark even when the death marker arrives seconds later.
- **Dropped:** misses. **Kept:** fully absorbed hits.
- **Mark fields:** `offsetMs` = first hit; `amount`, `unmitigatedAmount`, `absorbed` and `overkill`
  are **summed** over the window; `hitCount` = hits in the window; `durationMs` = last minus first hit
  when positive (drawn as the faint window bar); `hpPctMax` = the sum over damaging hits of
  `amount / maxHitPoints`, rounded to four decimals and **omitted when any damaging hit lacks the
  victim's max HP** (no guessing). A multi-hit window can exceed 1.0.
- **`[VERIFIED 2026-06-29]` Shattered Sky fires ~300 ticks on every player over one pull;** plotting
  each is an unreadable wall, and the grouping above holds it to a handful of windows per player.
  Totals are conserved: summed `amount` and `hitCount` over the marks equal the raw non-miss hits.

### Attribution

Each mark carries `sourceId` and `sourceName` (the report actor that dealt the hit: boss, add or
`Environment`). Name resolution uses the report's actor list; an unknown source id shows as `#id`.

### Fatal linking

A mark that ends a life carries **`deathOffsetMs`**, the death marker's offset in original pull time.
The link is exact, never inferred from overkill alone:

1. Take the victim's death markers (`getDeathsByPull`, the same Deaths stream the Deaths view uses).
2. For the life the death ends, keep the streams with the **death's killing ability id**, the
   death's **killer** (`killerId`) and **killer instance** (`killerInstance`) where both sides are
   known, and hits at most `PRE_DEATH_WINDOW_MS` (10 s) before the death.
3. `fatalImpact` picks the hit: with no death save, the **last hit with overkill > 0** (the larger
   overkill on a tie); with a death save (`deathSaveOffsetMs`), the **single damaging hit logged at
   exactly the trigger offset**. Fully absorbed duplicates at that instant never qualify, so a
   death save with no unique damaging hit at the trigger links nothing rather than guessing.

`fatalImpact` is shared with the death recap (`packages/core/src/deaths.ts`), so the damage timeline
and the Deaths drawer name the same hit, including delayed deaths. Overkill without a death (a cheat
death) is **not** lethal.

### Reuse, not re-fetch
- **Boss casts** for the reference row come from `getRaidBossRow` (`services/cooldowns.ts`), the
  same function and the same `ENEMY_CASTS_QUERY` request the cooldown timeline uses: the curated seed
  when the encounter has one, otherwise the derived row (`docs/SPEC-BOSS-ROW-AUTO.md`), with the same
  rule for merging simultaneous casts. Same-name casts less than 1 s from the first share one
  marker at its offset. When multiple actors cast it, `casterIds` retains every distinct caster
  including the first. Both timelines show the distinct names, falling back to actor ids.
- **Phases** come from `fight.phaseTransitions` (transitions after the fight start, labelled by
  `phaseLabel`). **Deaths** come from `getDeathsByPull`. **Roles** come from `getEncounterMeta`
  when the report and encounter cover identical fights in the same order, otherwise from
  `getRoleMap`. Missing player details leave roles unknown and preserve attendance.
- **Request set (cache cold).** The picker requests Report and DamageAbilities, plus unfiltered
  EnemyCasts when the encounter has no boss seed. The timeline adds report-wide PlayerDetails,
  encounter PlayerDetails if the fight lists differ, Deaths, seed-filtered EnemyCasts for a curated
  boss and ReviewEvents for listed selections. A derived row reuses the picker’s
  EnemyCasts query. Streams can span multiple pages. On versioned raids, Damage taken can join
  a running cooldown request or read its cached batches for boss casts and deaths.
  `?fresh=1` re-requests the queries the response uses and updates the cache (parent §5).

---

## 4. Domain model (additions to `packages/core/src/types.ts`)

Source-agnostic, mirroring the M1 timeline shapes so the renderer and the Timeline component can be
reused.

```ts
/** One damage-taken instance (or a sustained window) on a player within a pull. kind = 'damage'
 *  discriminates it from CooldownUse on the shared Timeline marker union. */
interface DamageTakenMark {
  kind: 'damage';
  pullId: number;
  actorId: number;                 // the friendly victim (WclEvent.targetID)
  abilityId: number;               // the damage-effect spellID (NOT the cast id; see §5)
  abilityName: string;
  icon?: string;                   // WCL masterData icon slug (current per patch)
  offsetMs: number;                // ms from pull start (first hit, for a window)
  amount: number;                  // post-mitigation, post-absorb; summed over a window
  unmitigatedAmount?: number;      // summed over a window
  absorbed?: number;               // shield-eaten portion; summed
  overkill?: number;               // summed; a cheat death can log overkill without a death
  deathOffsetMs?: number;          // the linked death, in original pull time (even when phase-aligned)
  hitCount: number;                // 1 for a discrete hit; N for a window
  durationMs?: number;             // window span (faint bar); absent for a single hit
  hpPctMax?: number;               // fraction of the victim's max HP; omitted when unmeasurable
  sourceId?: number;
  sourceName?: string;
}

/** One damage effect in WCL's encounter-wide table viewed by ability. */
interface DamageMechanic {
  abilityId: number;               // damage-effect spellID
  name: string;
  icon?: string;
  total: number;                   // WCL encounter-wide damage total used for ranking
  victimCount?: number;            // distinct players hit; known only once its marks have loaded
  marquee?: boolean;               // default-selected in the picker (§5)
}

interface PlayerPullDamage {       // one player's marks within a single pull
  actorId: number; name: string; class?: string; spec?: string; heroSpec?: string; role?: Role;
  marks: DamageTakenMark[];
  deaths?: number[];               // death offsets, reusing the timeline's death markers
}

interface PullDamageTimeline {     // one pull (parallels TimelinePull)
  pullId: number; pullNumber: number; label: string;
  kill: boolean | null; fightPercentage: number | null; bossPercentage?: number | null;
  durationMs: number;
  phases: PhaseMarker[];
  players: PlayerPullDamage[];     // fight roster + anyone with a mark or a death
  bossUses: CooldownUse[];         // the cooldown timeline's boss-cast row (#11), reused as-is
}

interface EncounterDamageTimeline {
  encounterID: number; encounterName: string;
  mechanics: DamageMechanic[];     // the full ranked list, always present
  pulls: PullDamageTimeline[];     // marks populated only for the requested mechanic ids
  readyPullIds?: number[];         // set when only some pulls were read; hits elsewhere are unknown
}
```

**`victimCount`.** The Tier 1 list leaves it undefined. The timeline response sets it, for each
mechanic whose marks it loaded, to the distinct players with a mark in any pull. Mechanics not
requested stay undefined, and the client keeps a count an earlier response supplied. A response that
did not read every pull sets no counts.

**Roster.** A pull's rows are the fight's friendly players, anyone with a mark, and anyone who died,
so a player who avoided every selected mechanic still gets an (empty) row. Pets and NPCs are
excluded; rows sort by name.

**Rendering reuse.** The cooldown `Timeline` already renders any marker with
`{ abilityId, abilityName, icon, offsetMs }`. `[DECIDED]` (owner, 2026-06-29) **`TimelineRow.uses` is a
small union (`CooldownUse | DamageTakenMark`) keyed by the `kind` discriminator**, and the marker's
tooltip and magnitude treatment branch on `kind === 'damage'` (`isDamageMark`). Cleanest semantics,
smallest behavioural change to the cooldown path, and keeps the `<100ms` budget (no new render
machinery) and the consistent icon-at-offset look.

---

## 5. Mechanic discovery & currency (the linchpin of M3.1)

This is the M3.1 analogue of the M1 taxonomy section (parent §7), and the single most important
design constraint. **Damage mechanics are not hand-curated from model memory.**

**Why discovery, not a seed.** The player-cooldown taxonomy is a bounded, slow-moving set worth
hand-curating. Damage-taken mechanics are the opposite: encounter-specific, far more numerous, and
re-tuned per patch. Authoring "Heaven's Glaives deals damage under spellID X" from memory would
violate the CLAUDE.md currency rule and rot every patch. So:

- **The mechanic list comes from the loaded report's real DamageTaken table (§3 Tier 1).** Names and
  icons come from WCL `masterData` (current per patch), which overrides the table's own name and
  icon, resolved with the same WCL-overrides-the-seed precedence the cooldown and boss services use.
  Nothing about which mechanics exist, what they are called, or what they look like is sourced from
  the assistant.

- **Default selection uses the encounter's boss row.** The picker pre-selects (`marquee: true`) the
  damage mechanics whose **name** matches an ability of the encounter's Boss row (`getRaidBossAbilities`:
  the curated seed from `bossAbilities.ts`, or the derived row for an encounter with no seed), unioned
  with the **top four mechanics by total**. Auto-attacks (ability id 1, or names starting `melee`,
  `swing`, `autoattack`, `autoshot`) are never marquee and do not count toward the top four. Names
  compare after NFKC normalization, lowercased, with everything but letters and digits removed, so
  typographic apostrophes match and unrelated non-Latin names do not collide. The client default
  selection is the marquee set, or the single top mechanic when none is marked (`defaultDamageIds`).

  **Critical subtlety:** a boss **cast** spellID and the **damage-effect** spellID it produces are
  frequently *different* ids. Boss row entries are *cast* ids (L'ura's `Heaven's Glaives` cast =
  `1253915`); the DamageTaken table reports *damage* ids (`1254076`). The whitelist cannot be used
  directly as damage-mechanic ids, so the match is by name. A name can resolve to several damage
  effects (Starsplinter has two); each stays its own row, and every effect carrying a matched name is
  flagged.

- **Everything is validated against the loaded report.** A mechanic only appears if it dealt damage
  in this report. This is the same "seed is a bootstrap, the report is authoritative" discipline as
  parent §7.

**Honesty about gaps.** If a name-match fails, the top-four rule still gives a working default, and
the analyst adds the rest from the ranked list in one click. We never silently hide mechanics: the
picker lists the full ranked table (including a search by name or spell id and an All / None /
Defaults control), and a duplicate name shows its spell id.

---

## 6. Server & core changes

- **`packages/core`** (`damageTaken.ts`, types in `types.ts`, exported from `index.ts`)
  - `buildDamageMechanics({ entries, resolve, marqueeNames })`: ranks the Tier 1 table and flags
    marquee defaults per §5.
  - `normalizeDamageTaken(events, { pullId, pullStart, resolve, isPlayer, actorName, deaths })`:
    streams, grouping, attribution and fatal linking per §3.
  - `buildEncounterDamageTimeline({ encounter, actors, mechanics, marksByPull, bossUsesByPull,
    deathsByPull, roleMap })`: assembles the payload from the cooldown service's cached boss row,
    phases, deaths and roles.
- **`apps/server`**
  - `wcl/queries.ts`: `DAMAGE_ABILITIES_QUERY` (Tier 1). Tier 2 reuses `REVIEW_EVENTS_QUERY` through
    `fetchEvents(..., 'DamageTaken', ...)` (§3). `DAMAGE_TAKEN_TABLE_QUERY` stays for the player
    summary only.
  - `services/damageTaken.ts`: `getDamageMechanics` (Tier 1) and `getDamageTimeline` (Tier 2).
    Reuses `getEncounterMeta` from `report.ts` and `getRoleMap`, `getRaidBossRow`,
    `getRaidBossAbilities` and `getDeathsByPull` from `cooldowns.ts`.
  - `index.ts`: the routes in §7.
- **No DB migration.** The mechanic list is derived per request from the report (immutable,
  cached), not stored.

---

## 7. Endpoints

Two-tier, parallel to `.../cooldowns` and `.../deaths`. Both accept `?difficulty=` (a WCL difficulty id;
absent or malformed falls back to the highest difficulty, as for every encounter route).

- **`GET /api/reports/:code/encounters/:encounterID/damage-taken/mechanics`** (Tier 1): the ranked
  `DamageMechanic[]` with marquee flags, plus `encounterID` and `encounterName`. Table queries only.
  `?fresh=1` bypass for live.
- **`GET /api/reports/:code/encounters/:encounterID/damage-taken?abilities=<id,id,...>`** (Tier 2):
  the `EncounterDamageTimeline` with `pulls[].players[].marks` populated **only** for the requested
  ability ids that the mechanic list contains. Non-numeric and non-positive ids are ignored. With no
  `abilities`, it returns the mechanic list, the pulls and rosters, the boss row and deaths, and empty
  marks, with no events query. `?fresh=1` honored. `?forPull=<fight id>` reads only the group of pulls
  that holds that fight, and `readyPullIds` names the pulls it covers. A mechanic light enough for one
  read answers for every pull.

`[DECIDED]` (owner, 2026-06-29) **ship the two-endpoint split** (not a single merged endpoint): it
mirrors the deaths list/detail split and keeps the picker query trivially cacheable.

**Server cache tiers.** Selections share the damage table, boss casts and deaths. Cache lookups
use `(query, variables)` and check the upload version when available. Corrected uploads invalidate
old hits and totals even when pull times stay the same. An unchanged set of finished pulls can
reuse its pages after an append. Unfinished pulls require an exact report snapshot.

The server sorts the requested effect ids, removes duplicates and drops ids outside the damage
table. Equivalent selections reuse every page of the resulting `ReviewEvents` query. A selection
with no matching ids skips this query.

**Client cache tiers** (`hooks/useEncounterDamage.ts`). Opening the section loads the mechanic
list. A previous selection takes precedence over defaults. The client fetches missing ids as a
batch. Pull mode asks for the pull on screen only (`forPull`) and keeps what each pull already has.
Player mode asks for every pull. Until a pull is read, its rows are drawn as pending. Results for other mechanics are reusable when pull ids and durations match. A change
in coverage triggers a bounded retry for selected effects with incomplete results. Counts
stay hidden until the selection has coverage. A persistent mismatch offers Retry.

Toggling a loaded mechanic filters client-side. Refresh or a changed report snapshot invalidates
old requests. Without a snapshot, the client uses the report end time. Only selected marks
and headcounts carry over while reloading. Clearing the selection during Refresh keeps the
button busy while a pending request supplies new pull rows.
A failed selection waits for Retry or reselection.

**Raid links.** `.../damage[/player/<id>|/pull/<fightId>][/abilities/<ids>|none]` restores the
player or pull and the selected effects on reload, Back and Forward. IDs are unique and sorted
numerically. Omitting the abilities segment uses defaults. `/abilities/none` keeps the selection
empty. Changing filters replaces the current history entry. A row jump adds an entry and keeps
the selected effects. Jumping to a player keeps the phase alignment if the originating pull
reached that phase visit, otherwise it returns to pull start. The selected fight id stays the
same across live updates and mode changes, even when a timeline is still loading that pull.
History closes an inspector whose hit leaves the comparison. A stale player or pull offers
First pull. Refresh can resolve a missing pull before the next report update.

---

## 8. UI / UX (DESIGN.md-compliant: read it before building)

Grayscale chrome, **color is data only**, deaths red, sharp/angular (radius 0), no pills, icons +
tooltips over text+color chips, `<100ms` interactions. The view is built almost entirely from
existing components.

- **"Damage taken" section** (short label "Damage"), a peer of Pull, Player and Deaths in the section
  nav, carrying a local **Pull / Player** toggle that defaults to **Pull**. The cooldown sections are
  unchanged. The pull rail (Pull mode) and the roster (Player mode) are the existing shared chrome.
  `[DECIDED]` (§11 #5).
- **Compare damage** from a raid death opens Player mode for the victim with only the killing-blow
  effect selected. It clears phase alignment and focuses the linked lethal hit when available.
  A missing effect shows its id and any known spell name, with a Defaults action. The URL records the victim and
  effect. The original death stays in browser history when opened from the Deaths list.
- **Mechanic bar** above the timeline, in the filter slot (`DamageMechanicBar`): one option per
  mechanic with its spell icon, name, total damage and a check, in ranked order. Controls: Defaults,
  All, None, a search by name or spell id, a per-option Only button, and a right-click (long-press on
  touch) menu with Show only and Show/Hide. The icon opens the spell card. A duplicate name shows its
  spell id. This is the damage analogue of the cooldown lane filter, mechanic-keyed rather than
  lane-keyed.
- **Summary.** Count visible players hit in Pull mode or visible pulls hit in Player mode. Several
  hits on one row count once. Each linked death counts separately. Counts are hidden while loading,
  on error or when no selected effect matches the table. A link can mix valid and unknown ids.
  Only matched effects contribute to the selection count, hit summary and marks.
- **Timeline** (reuse `Timeline.tsx`): one row per player (Pull) or per pull (Player). Each mark is
  the mechanic’s **spell icon at the hit offset**. Space permitting, the amount appears beside it with
  a hit count for multi-hit windows. The count drops first when the gap narrows. A fatal amount
  still appears after a dense volley when it fits. A window draws a faint duration bar.
  - **Tooltip / inspector.** Hover shows the mark's damage stats over the Wowhead spell card; a click
    or tap opens an inspector sheet with the same stats and the spell card, stepping through the
    marks within the icon’s hit area. On touch this includes the padding around the icon.
    The inspector shows the source, hit count, damage taken (with % max HP when measured), absorbed,
    unmitigated, overkill, and the time range of a window. A linked death adds a Death details action
    that opens the Deaths drawer.
  - **Magnitude as data-color, not decoration:** a mark with a linked death (`deathOffsetMs`) uses the
    death-red data color. A **fully-absorbed** hit (amount 0, absorbed > 0) renders dimmed so it reads
    as "landed but shielded." No new hues: every treatment is an existing token (`--danger`,
    elevation/shade).
  - **Boss-cast reference row** pinned at top (the cooldown timeline's `bossUses`), so a cast and the
    hits it produces line up. **Phase markers** and **death skulls** reuse the existing row
    treatment.
- **Player mode rows** are the pulls the selected player attended (a pull where they sat out is
  omitted, which differs from a pull where they took no selected damage). Each row label shows the
  pull number, boss %, duration and last phase; clicking it jumps to that pull in Pull mode. Pull mode
  orders players by role, class, spec, then name; clicking a player label jumps to Player mode.
- **Phase alignment (#10)** is offered in Player mode when the encounter phases and more than one
  attended pull exists. Choosing a phase visit shifts every row so that visit shares one vertical;
  the boss row then uses the visible pull with the most time after the anchor that has boss casts
  (labelled "Boss, pull N"). Marks shift with their row, while `deathOffsetMs` and window lengths stay
  in pull time, and tooltips report pull time.
- **Empty states.** An empty mechanic list shows “No incoming damage recorded.” Clearing the
  selection keeps the timeline context and removes damage marks. A loaded effect with no hits in
  the visible rows shows zero in the summary.

---

## 9. Build sequence

Each step is an **atomic commit** (CLAUDE.md). Steps 1 to 5 are server/core; 6 is web; 7 verifies.

1. **Core types + normalizer** (`damageTaken.ts`): the §4 types and pure `normalizeDamageTaken` /
   `buildDamageMechanics` / `buildEncounterDamageTimeline`, exercised against sanitized captured
   fixtures (`apps/server/test/fixtures/raid/`; real, captured, never fabricated).
2. **Tier-1 table query + mechanic service + `/damage-taken/mechanics` endpoint** (`viewBy: Ability`).
3. **Tier-2 ability-filtered events query + marks service + `/damage-taken` endpoint**, with
   resources for `hpPctMax`.
4. **Marquee default selection** (§5): name-match against the boss row plus the top four by total.
5. **Reuse boss/phase/death context:** the cached boss row, phases and deaths in the payload, with
   fatal linking in the normalizer.
6. **Web: Damage taken view** (Pull and Player modes), mechanic bar, Timeline reuse with damage
   tooltip and lethal/absorbed treatment, client-side per-mechanic cache, phase alignment, shareable
   path.
7. **Verify** on the Midnight Falls report: typecheck and web build pass, 0 console errors, 0 broken
   icons, Heaven's Glaives marks land at sensible fight-times per pull, lethal marks tie to real M2
   deaths, p95 interaction `<100ms`.

---

## 10. Acceptance criteria

- [x] Opening the **Damage taken** view on a real encounter shows, **By pull**, one row per player
      with the selected mechanic's icon at each fight-time that player registered the hit (the #45
      core), on real WCL data.
- [x] The **mechanic picker** lists the encounter's damage mechanics ranked by impact, with current
      names/icons from WCL `masterData`; the encounter's marquee mechanics are pre-selected, and the
      full ranked list is available to toggle (nothing silently hidden).
- [x] **Heaven's Glaives** on L'ura resolves to its real damage-effect ability (1254076, not the
      1253915 cast) and plots the players who ate it, per pull, at correct fight-relative times.
- [x] **By player** shows one selected player's marks across all pulls, exposing recurrence.
- [x] Mark tooltips show amount / unmitigated / absorbed / overkill / % max HP (where resolvable);
      a mark linked to a death uses the death-red data color and a fully-absorbed hit reads as
      shielded.
- [x] The **boss-cast reference row**, **phase markers**, and **death markers** render in context,
      reusing the existing rows with no extra WCL queries.
- [x] No mechanic identity is sourced from model memory; the list is discovered from the report and
      validated against it (§5). Names/icons are WCL-current.
- [x] No fabricated-data path; `?fresh=1` works for live reports; a second load is served from cache
      (no extra points).
- [x] DESIGN.md compliance (grayscale chrome, color = data only, no pills, radius 0); p95 `<100ms`
      on a 30-pull encounter; 0 console errors; 0 broken icons.

The [production benchmark](../apps/web/scripts/bench-raid-analysis.mjs) covers 37 pulls each
on Ula'tek and Midnight Falls. It measures each direction separately from a click through a
frame after the expected rows or marks appear. The 100 ms budget covers loaded data, including
reselecting a loaded mechanic. Initial requests, physical input and opening the phone picker
are outside that measurement. The 390 px viewport emulates touch on a desktop CPU.

The [offline replay](../apps/server/scripts/verify-raid-analysis.ts) compares selected hit
counts and the sum of damage and overkill with WCL's `totalReduced`. It checks boss casts,
phases and death markers against the cooldown timeline. Repeated reads reuse cached pages. The app can
still revalidate report metadata after 60 seconds to detect new pulls. Explicit refreshes
bypass the cache.

---

## 11. Decisions

**Locked (owner signed off 2026-06-29):**
1. `[DECIDED]` **#45 is M3.1** (the damage-taken timeline), with avoidable classification as a
   separate M3.2 follow-up (§0). Follows the parent's milestone structure.
2. `[DECIDED]` **Two-tier endpoints** (mechanics list + ability-filtered marks), the split form, not
   a single merged endpoint (§7).
3. `[DECIDED]` **Marquee default = name-match against the boss row unioned with the top mechanics by
   total, excluding melee** (§5). The boss row is the curated seed or, for an encounter with no seed,
   the derived row. The top-N is four.
4. `[DECIDED]` **Marker reuse = union-with-`kind` on the Timeline** (`CooldownUse | DamageTakenMark`),
   not piggybacking on `CooldownUse` (§4).
5. `[DECIDED]` **Tab arrangement = a "Damage taken" tab carrying a local Pull / Player sub-toggle**,
   leaving the existing cooldown/Deaths tabs as-is (§8).

**Verified against the live API:**
6. `[CORRECTED 2026-12-19]` The DamageTaken **table** is read **`viewBy: Ability`**, one entry per
   damage effect, over all pulls (§3 Tier 1). The 2026-06-29 reading (per-player table
   with nested `abilities[]`) capped each victim at five abilities and hid mechanics.
7. `[VERIFIED 2026-06-29]` Marks tier hostility is **`Friendlies`, not `Enemies`** (L'ura is an NPC;
   Enemies returns 0). `targetID` = friendly victim. The scope is the literal direction (§3).
8. `[VERIFIED 2026-06-29]` **Window grouping is required** (Shattered Sky ~300 ticks/player/pull).
   The first rule (coalesce same-ability hits within 1500 ms) merged Heaven's Glaives volleys, so the
   current rule keeps close non-tick impacts apart and infers sustained cadences (§3 Grouping).
9. `[VERIFIED]` The **cast-vs-damage id gap is real** (Heaven's Glaives cast `1253915` vs damage
   `1254076`; Dark Rune cast `1249609` vs damage `1249594`): name-matching catches it where
   id-matching would not. `[CORRECTED 2026-12-19]` Heaven's Glaives **does** have a damage entry (the
   first build's "no damage entry" came from the capped per-victim table, decision 6).
10. `[DECIDED]` **`hpPctMax`: include when measured, omit rather than guess.** It is the sum of
    `amount / maxHitPoints` over damaging hits, from the victim's own resources only (§3).
