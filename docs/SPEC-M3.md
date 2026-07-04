# Pocket Raid Timelines (PRTL): M3 Damage-Taken Timeline Spec

**Status:** BUILT (2026-06-29) · core + server + web on real data; typecheck/build/live-API verified.
Pending: a visual/console pass (needed a browser tool) and the `EncounterView.tsx` integration commit
(left out to avoid bundling a concurrent in-progress feature). · **Owner:** Wilson
**Parent:** `docs/SPEC.md` (§4 M3, §5 WCL mapping, §6 model, §9 UI). This is the dedicated spec the
parent requires before M3 code. **Source request:** `comments/comments.md` #45.

> A by-pull (and across-pull) timeline for **damage taken** instead of player cooldowns: each
> tracked mechanic shows on the timeline as an icon on a player's row at the moment that player
> **registers the hit**. The motivating example is L'ura's **Heaven's Glaives**: seeing, per pull,
> exactly when each player ate the glaive.

`[ASSUMPTION]` marks a default we will run with unless you change it. `[CONFIRM]` marks a decision
to settle before or during build. `[VERIFY]` marks a WCL schema detail to confirm against the live
API at build time (never sourced from model memory: CLAUDE.md rule). `[DECIDED]` marks a locked
owner decision (see §11).

---

## 0. Where this sits in the roadmap

Parent §4 defines **M3 as "Damage taken & avoidable"** and says it needs its own full spec. That
milestone has two clearly separable halves, and #45 asks for the first:

- **M3.1 (this spec): the damage-taken timeline.** Show *what* hit each player and *when*, as an
  icon-on-a-row timeline, per pull and across pulls. No judgement about whether a hit was avoidable.
- **M3.2 (deferred, its own follow-up): avoidable-damage classification.** The curated, editable,
  per-encounter rule set that labels a specific hit "avoidable" (parent §4 M3, §12). This is M3's
  hard linchpin and is **out of scope here**, exactly as M2 surfaced what killed a player without
  asserting avoidability (`SPEC-M2.md` §1, §11).

Splitting M3 this way means M3.1 ships real analytical value fast (the #45 ask) on data we already
know how to fetch, while the harder curation problem gets its own spec. `[DECIDED]` (owner,
2026-06-29) #45 is built as M3.1, with avoidable classification deferred to a separate M3.2 follow-up;
this follows the parent's milestone structure and the existing per-milestone spec pattern.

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
analytically meaningful (a soak that a shield ate is different from a soak nobody took).

**In scope (M3.1):**
- A **Damage taken** view (new main view) with two sub-modes mirroring the cooldown view:
  **By pull** (primary: rows = players, one selected pull) and **By player** (rows = pulls, one
  selected player across pulls).
- A **mechanic picker** (which damage abilities to plot), discovered from the loaded report's real
  DamageTaken data (§5), defaulting to the encounter's marquee mechanics.
- Damage marks rendered with the **same icon-at-offset treatment** the cooldown timeline already
  uses, plus a damage-specific tooltip (amount / unmitigated / absorbed / overkill / % of max HP).
- Reuse of the existing **boss-cast reference row** (#11) and **phase / death markers** so the
  damage marks read in context.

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
   tracked damage mechanics (icon + name), the marquee ones pre-selected.
3. The timeline shows one row per player; on each row, an icon sits at every fight-time that player
   registered a selected mechanic. A boss-cast reference row (#11) sits at top, so a glaive cast and
   the glaive hits that follow line up visually.
4. Analyst toggles the mechanic bar to isolate **Heaven's Glaives** and immediately sees which three
   players ate it at 1:47 in this wipe, and that one of them ate it twice.
5. Switch to **By player**: pick that player from the roster; their Heaven's Glaives hits show across
   every pull, exposing that they eat it on 6 of 9 pulls (a behavioural pattern, not a one-off).
6. Hover a mark: tooltip shows the hit amount, what was unmitigated, what got absorbed, overkill,
   and the fraction of the player's max HP. A lethal hit (overkill > 0) is marked in the death-red
   data color, tying visually to the M2 death the analyst can open next.

---

## 3. WCL data sources & queries

`[DECIDED-pattern]` **Two-tier fetch**, reusing the M2 shape (`SPEC-M2.md` §3) to respect the 3,600
pts/hr budget (parent §5): a cheap aggregate query to discover the mechanic list, then a scoped,
ability-filtered events query for the marks only of the mechanics the analyst actually plots.

### Tier 1: mechanic discovery (one cheap aggregate query per encounter)
- **`report.table(dataType: DamageTaken, fightIDs: [...])`** (no `hostilityType`: the default
  subject is the friendlies, i.e. damage *taken* by the raid). **`[VERIFIED 2026-06-29` on
  `tHWrbwRdF68JxNLG`]** the table is `{ data: { entries: [...] } }` keyed **by player** (one entry
  per victim: `id`, `name`, `type` = class, `icon` = spec, `total`), each carrying a nested
  **`abilities: [{ guid, name, total, totalReduced, type, icon }]`** breakdown of the enemy
  abilities that hit that player. The encounter-wide mechanic list is built by **aggregating the
  nested `abilities` across all player entries** (sum `total` per `guid`, count distinct victims).
  Entries are bounded by player count (~24), not event count, so **a single all-fights query is
  complete and cheap** (no ~200 cap like the Deaths table). The per-ability `abilities` entries
  carry no hit count, so `DamageMechanic.hitCount` is left undefined at this tier (ranking is by
  `total`; `victimCount` comes free from the aggregation).
- This tier alone powers the **mechanic picker** (the bar of toggleable mechanics). It carries no
  per-event timing, so it is light.

### Tier 2: the marks (scoped, ability-filtered events)
- **`events(dataType: DamageTaken, hostilityType: Friendlies, fightIDs: [...],
  filterExpression: "ability.id in (<selected ids>)")`**, paginated via `nextPageTimestamp`. This is
  the **existing `EVENTS_QUERY`** (already `hostilityType: Friendlies`); the marks tier reuses it by
  widening the `fetchEvents` `dataType` union to include `'DamageTaken'`. No new query is needed.
- **`[VERIFIED 2026-06-29]` hostility is `Friendlies`, not `Enemies`.** On L'ura, the mechanics
  (Shattered Sky, Disintegration, ...) are sourced from **L'ura herself, an `NPC`**, and
  `hostilityType: Enemies` returns **0 events**; `Friendlies` returns them correctly. Each returned
  event is `type: 'damage'` with **`targetID` = the friendly victim**, `sourceID` = the source
  actor, `amount` (post-mitigation), `unmitigatedAmount`, `absorbed`, `overkill`. (The earlier
  "DamageTaken requires Enemies" reading of `SPEC-M2.md` §10 was for the per-victim `sourceID`-bound
  query, and is the wrong perspective for this raid-wide, ability-filtered case.) The `WclEvent` type
  already models every field, so no event-shape change is needed.
- Filtering to a handful of ability ids keeps this cheap on points even across a 30-pull encounter,
  exactly like the cooldown cast query (`ability.id in (...)`).
- **`[VERIFIED 2026-06-29]` DoT/tick mechanics must be coalesced.** Shattered Sky fires ~300 ticks on
  every player over one pull; plotting each as an icon is an unreadable wall. The normalizer
  **coalesces consecutive hits of the same ability on the same player within `COALESCE_GAP_MS`**
  (default ~1500ms) into a single windowed marker (`hitCount`, summed `amount`, summed `absorbed`,
  max `overkill`, `durationMs` = the tick window span, rendered as the existing faint duration bar).
  Discrete hits (gaps larger than the threshold) stay as separate markers with no bar. This keeps the
  timeline legible for both burst and DoT mechanics.

### Reuse, not re-fetch
- **Boss casts** for the reference row are already fetched + cached by the cooldown service
  (`ENEMY_CASTS_QUERY`, `bossEventsByPull`). The damage view reuses that cached stream for the boss
  row; it does not re-query casts.
- **Phases** come from `fight.phaseTransitions` (already on the normalized `Fight`); **deaths** from
  the Deaths events stream the cooldown service already fetches. No new query for either.
- Genuinely new queries: the Tier-1 DamageTaken **table** and the Tier-2 ability-filtered
  DamageTaken **events**. Both cache by `(query, variables)` like everything else; `?fresh=1`
  bypasses for live reports (parent §5).

---

## 4. Domain model (additions to `packages/core/src/types.ts`)

Source-agnostic, mirroring the M1 timeline shapes so the renderer and the Timeline component can be
reused. Names indicative; finalize during build.

```ts
/** One damage-taken instance (or a coalesced DoT window) on a player within a pull. kind = 'damage'
 *  discriminates it from CooldownUse on the shared Timeline marker union (§4 rendering). */
interface DamageTakenMark {
  kind: 'damage';
  pullId: number;
  actorId: number;                 // the friendly victim (WclEvent.targetID)
  abilityId: number;               // the damage-effect spellID (NOT necessarily the cast id; see §5)
  abilityName: string;
  icon?: string;                   // WCL masterData icon slug (current per patch)
  offsetMs: number;                // ms from pull start (first hit, for a coalesced window)
  amount: number;                  // damage taken (post-mitigation); summed over a coalesced window
  unmitigatedAmount?: number;      // pre-mitigation, when present
  absorbed?: number;               // shield-eaten portion (a fully-absorbed hit still registers)
  overkill?: number;               // > 0 means lethal (ties to the M2 death); max over a window
  hitCount: number;                // 1 for a discrete hit; N for a coalesced DoT window
  durationMs?: number;             // tick-window span when coalesced (drawn as the faint bar); absent for a single hit
  hpPctMax?: number;               // amount as a fraction of the victim's max HP, when resolvable
  sourceId?: number;               // the source actor (boss/NPC/environment) that dealt it
  sourceName?: string;
}

/** One mechanic in the picker (the Tier-1 ranked list). */
interface DamageMechanic {
  abilityId: number;               // damage-effect spellID
  name: string;
  icon?: string;
  total: number;                   // total damage to the raid this encounter
  hitCount: number;                // number of registered hits
  victimCount: number;             // distinct players hit (a spread/soak read)
  /** True when this mechanic is in the encounter's marquee set (default-selected). See §5. */
  marquee?: boolean;
}

/** One player's marks within a single pull (parallels PlayerPullTimeline). */
interface PlayerPullDamage {
  actorId: number;
  name: string;
  class?: string;
  spec?: string;
  role?: Role;
  marks: DamageTakenMark[];
  deaths?: number[];               // reuse the death markers
}

/** One pull's damage timeline (parallels TimelinePull). */
interface PullDamageTimeline {
  pullId: number;
  pullNumber: number;
  label: string;
  kill: boolean | null;
  fightPercentage: number | null;
  durationMs: number;
  phases: PhaseMarker[];
  players: PlayerPullDamage[];
  bossUses: CooldownUse[];         // the same boss-cast reference row as M1 (#11), reused as-is
}

/** The encounter payload: the mechanic list + every selected mechanic's marks across every pull. */
interface EncounterDamageTimeline {
  encounterID: number;
  encounterName: string;
  mechanics: DamageMechanic[];     // Tier-1 list (always present, for the picker)
  pulls: PullDamageTimeline[];     // marks populated only for the requested mechanic ids
}
```

**Rendering reuse.** The cooldown `Timeline` already renders any marker with
`{ abilityId, abilityName, icon, offsetMs }` (and `normalizeBossCasts` already overloads
`CooldownUse` for the boss row, so reusing one marker shape across views is an established pattern).
`DamageTakenMark` is structurally a `CooldownUse` without a duration window plus the damage fields.
`[DECIDED]` (owner, 2026-06-29) **widen `TimelineRow.uses` to a small union
(`CooldownUse | DamageTakenMark`) keyed by a `kind` discriminator**, and branch the marker's tooltip
+ magnitude treatment on `kind === 'damage'`. Cleanest semantics, smallest behavioural change to the
cooldown path, and keeps the `<100ms` budget (no new render machinery) and the consistent
icon-at-offset look. (Rejected alternative: piggybacking damage fields on `CooldownUse` the way
bossUses does, which is zero type change but muddies marker semantics.)

---

## 5. Mechanic discovery & currency (the linchpin of M3.1)

This is the M3.1 analogue of the M1 taxonomy section (parent §7), and the single most important
design constraint. **Damage mechanics are not hand-curated from model memory.**

**Why discovery, not a seed.** The player-cooldown taxonomy is a bounded, slow-moving set (~76
abilities) worth hand-curating. Damage-taken mechanics are the opposite: encounter-specific, far
more numerous, and re-tuned per patch. Authoring "Heaven's Glaives deals damage under spellID X"
from memory would violate the CLAUDE.md currency rule and rot every patch. So:

- **The mechanic list comes from the loaded report's real DamageTaken table (§3 Tier 1).** Names and
  icons come from WCL `masterData` (current per patch), resolved with the same
  WCL-overrides-the-seed precedence the cooldown and boss services already use
  (`makeAbilityResolver`, `makeBossAbilityResolver`). Nothing about which mechanics exist, what they
  are called, or what they look like is sourced from the assistant.

- **Default selection reuses the existing boss-mechanic curation, carefully.** `bossAbilities.ts`
  already encodes "the major mechanics worth showing" per encounter (the #11 boss-cast whitelist,
  sourced from the lorrgs community dataset, names/icons WCL-overridden). The picker pre-selects
  (`marquee: true`) the DamageTaken-table mechanics that correspond to that whitelist, and lists the
  rest of the ranked table as opt-in.

  **Critical subtlety (`[VERIFY]`):** a boss **cast** spellID and the **damage-effect** spellID it
  produces are frequently *different* ids. The `bossAbilities.ts` entries are *cast* ids (e.g.
  L'ura's `Heaven's Glaives` cast = `1253915`); the DamageTaken table reports *damage* ids. So the
  whitelist **cannot** be used directly as damage-mechanic ids. The default-match is therefore by
  **name** (and, over time, an optional curated cast-id to damage-id map maintained alongside
  `bossAbilities.ts`, validated against real reports, never from memory). When no match is found, the
  marquee default falls back to **"top mechanics by total damage, excluding melee/auto-attack by
  name"** so the view is never empty. `[DECIDED]` (owner, 2026-06-29) this is the marquee-default
  rule; tune the top-by-damage fallback against a real L'ura report at build.

- **Everything is validated against the loaded report.** A mechanic only appears if it actually dealt
  damage in this report. This is the same "seed is a bootstrap, the report is authoritative"
  discipline as parent §7.

**Honesty about gaps.** If a name-match fails and the marquee set falls back to top-by-damage, the
view still works (real data), it just may not pre-pick the analyst's pet mechanic; they add it from
the ranked list in one click. We never silently hide mechanics: the picker lists the full ranked
table, and any cap (if §3 Tier 1 reveals one) is surfaced, not truncated quietly (parent
"no silent truncation" principle, `SPEC-M2.md` §10).

---

## 6. Server & core changes

- **`packages/core`**
  - Add the §4 types to `types.ts`; export from `index.ts`.
  - New `damageTaken.ts` normalizer (pure functions, mirroring `normalize.ts`):
    - `normalizeDamageTaken(events, { pullId, pullStart, resolve, actorIsPlayer })` to build
      `DamageTakenMark[]` for a pull from DamageTaken events (drop non-player targets and pets, map
      `targetID` to the victim, compute `offsetMs`, carry amount/absorbed/overkill, resolve name/icon
      via the shared resolver).
    - `buildDamageMechanics(tableEntries, resolve, marquee)` to build the ranked `DamageMechanic[]`
      from the Tier-1 table, flagging marquee defaults per §5.
    - `buildEncounterDamageTimeline(encounter, actors, marksByPull, mechanics, opts)` to assemble the
      payload, reusing `buildPlayerTimelines`-style roster logic, phases from `phaseTransitions`,
      deaths, and the cached `bossUses`.
  - `hpPctMax`: `[CONFIRM]` whether max-HP per actor is cheaply available (combatantInfo / a field on
    the damage event); if not, omit `hpPctMax` in v1 rather than guess it.
- **`apps/server`**
  - `wcl/queries.ts`: add only **`DAMAGE_TAKEN_TABLE_QUERY`** (Tier 1). The Tier-2 marks **reuse the
    existing `EVENTS_QUERY`** (already `hostilityType: Friendlies`) by widening the `fetchEvents`
    `dataType` union to `'Casts' | 'Deaths' | 'DamageTaken'`. No `ENEMY_DAMAGE_QUERY` is needed
    (the verified hostility is Friendlies, not Enemies), which also means the marks share the same
    cache-key shape as the rest of the Friendlies event streams.
  - `services/damageTaken.ts`: orchestrate the two tiers; reuse `getReportMeta`, `getRoleMap`,
    `makeAbilityResolver`, and the cached boss-cast stream from `cooldowns.ts` (factor a shared
    enemy-events fetch helper if convenient, mirroring `fetchEnemyCasts`). Use the bounded-concurrency
    `mapLimit` helper from `deaths.ts` if per-fight queries turn out necessary (only if §3 Tier 1
    reveals a cap).
  - `index.ts`: new routes (§7).
- **No DB migration expected.** The mechanic list is derived per request from the report (immutable,
  cached), not stored. `bossAbilities.ts` may gain an optional curated cast-to-damage id map over
  time (§5), which is seed data, not schema.

---

## 7. Endpoints

Two-tier, parallel to `.../cooldowns` and `.../deaths`:

- **`GET /api/reports/:code/encounters/:encounterID/damage-taken/mechanics`** (Tier 1): the ranked
  `DamageMechanic[]` for the encounter (the picker), with marquee flags. Cheap; one table query.
  `?fresh=1` bypass for live.
- **`GET /api/reports/:code/encounters/:encounterID/damage-taken?abilities=<id,id,...>`** (Tier 2):
  the `EncounterDamageTimeline` with `pulls[].players[].marks` populated **only** for the requested
  ability ids. With no `abilities` param, returns the mechanic list + empty marks (so the client can
  paint the picker before any mechanic is chosen). `?fresh=1` honored.

`[DECIDED]` (owner, 2026-06-29) **ship the two-endpoint split** (not a single merged endpoint): it
mirrors the deaths list/detail split and keeps the picker query trivially cacheable.

The web client fetches the mechanic list on view open, applies the marquee default selection, then
fetches Tier 2 for the selected ids; toggling a mechanic on for the first time fetches its marks
(and caches them client-side for the session, like the deaths detail cache), so re-toggling is
instant and spends no points.

---

## 8. UI / UX (DESIGN.md-compliant: read it before building)

Grayscale chrome, **color is data only**, deaths red, sharp/angular (radius 0), no pills, icons +
tooltips over text+color chips, `<100ms` interactions. The view is built almost entirely from
existing components.

- **New "Damage taken" view**, a peer of Cooldowns and Deaths (parent §3 IA). It carries a **By pull
  / By player** sub-toggle defaulting to **By pull** (the #45 ask). `[CONFIRM]` the exact tab
  arrangement: the current `EncounterView` flattens the cooldown view into two top-level tabs
  (By player / By pull) plus Deaths; the cleanest reconciliation is to group the damage view's two
  sub-modes under one "Damage taken" tab with a local segmented control, leaving the cooldown tabs
  as-is. Roster sidebar (By player) and pull sidebar (By pull) are the existing shared chrome,
  reused unchanged.
- **Mechanic bar** above the timeline: reuse the **`BossAbilityBar`** pattern (comments.md #11). Each
  chip is a mechanic icon + name, toggleable, ranked by impact (total damage / hit count), marquee
  ones on by default. Right-click isolate / hide reuses the existing `ContextMenu` ability-menu
  plumbing. This is the damage analogue of the cooldown lane filter, but mechanic-keyed (like the
  boss bar) rather than lane-keyed, because damage mechanics have no Defensive/Offensive lanes.
- **Timeline** (reuse `Timeline.tsx`): one row per player (By pull) or per pull (By player). Each
  damage mark is the mechanic's **spell icon at the hit offset** (the #45 core), with:
  - **No duration window** behind the icon (a hit is an instant, not a buff).
  - A **damage-specific tooltip** (amount / unmitigated / absorbed / overkill / % max HP, mono
    numbers) instead of the Wowhead cooldown tooltip. `[CONFIRM]` whether to also offer the Wowhead
    spell tooltip on a modifier, reusing `useSpellTooltip`.
  - **Magnitude as data-color, not decoration:** a **lethal** hit (overkill > 0) uses the death-red
    data color and ties to the M2 death (clicking it can open the death drawer, reusing
    `onDeathClick` wiring). A **fully-absorbed** hit (amount 0, absorbed > 0) renders dimmed /
    outlined to read as "landed but shielded." Optional subtle weighting by `hpPctMax`. No new hues:
    every treatment is an existing token (`--danger`, elevation/shade), honoring DESIGN.md
    "color is data only."
  - **Boss-cast reference row** at top (reuse `bossUses` + the #11 row), so a cast and the hits it
    produces line up. **Phase markers** and **death skulls** reuse the existing row treatment.
- **Empty / fallback states:** if the encounter has no enemy DamageTaken (rare), say so plainly. If
  the marquee match falls back to top-by-damage (§5), the picker still lists everything; nothing is
  hidden.
- **Performance:** the marks are pre-filtered server-side to the selected mechanics, so a pull row
  holds few icons; the same virtualization/memoization the cooldown timeline uses holds the `<100ms`
  budget on a 30-pull encounter (parent §10).

---

## 9. Build sequence

Each step is an **atomic commit** (CLAUDE.md). Steps 1 to 5 are server/core; 6 is web; 7 verifies.

1. **Core types + normalizer skeleton** (`damageTaken.ts`): the §4 types and pure
   `normalizeDamageTaken` / `buildDamageMechanics` / `buildEncounterDamageTimeline`, exercised
   against a captured real DamageTaken fixture from the L'ura pulls of `tHWrbwRdF68JxNLG` (parent
   allows a non-authoritative offline fixture for logic/rendering tests only: real, captured, never
   fabricated).
2. **Tier-1 table query + mechanic service + `/damage-taken/mechanics` endpoint.** `[VERIFY]` the
   DamageTaken **table** shape and any entry cap **first**, on the real report. Confirm ranked
   mechanics, names, icons resolve.
3. **Tier-2 ability-filtered events query + marks service + `/damage-taken` endpoint.** `[VERIFY]`
   `hostilityType: Enemies` + `targetID` returns per-player hits of the selected ids on the real
   report (Heaven's Glaives specifically).
4. **Marquee default selection** (§5): name-match the table mechanics against `bossAbilities.ts` for
   L'ura; tune the top-by-damage fallback against the real report.
5. **Reuse boss/phase/death context:** wire the cached `bossUses`, phases, and deaths into the
   payload so the marks render in context with no extra queries.
6. **Web: Damage-taken view** (By pull primary, By player secondary), mechanic bar (BossAbilityBar
   pattern), Timeline reuse with damage tooltip + lethal/absorbed treatment, client-side marks cache.
   DESIGN.md-compliant.
7. **Verify** via Playwright on `tHWrbwRdF68JxNLG` L'ura: typecheck + web build pass, 0 console
   errors, 0 broken icons, Heaven's Glaives marks land at sensible fight-times per pull, lethal hits
   tie to real M2 deaths, p95 interaction `<100ms`.

---

## 10. Acceptance criteria

- [ ] Opening the **Damage taken** view on a real encounter shows, **By pull**, one row per player
      with the selected mechanic's icon at each fight-time that player registered the hit (the #45
      core), on real WCL data.
- [ ] The **mechanic picker** lists the encounter's damage mechanics ranked by impact, with current
      names/icons from WCL `masterData`; the encounter's marquee mechanics are pre-selected, and the
      full ranked list is available to toggle (nothing silently hidden).
- [ ] **Heaven's Glaives** on L'ura (`tHWrbwRdF68JxNLG`) resolves to its real damage-effect ability
      and plots the players who ate it, per pull, at correct fight-relative times.
- [ ] **By player** shows one selected player's marks across all pulls, exposing recurrence.
- [ ] Mark tooltips show amount / unmitigated / absorbed / overkill / % max HP (where resolvable);
      **lethal** hits use the death-red data color and a fully-absorbed hit reads as shielded.
- [ ] The **boss-cast reference row**, **phase markers**, and **death markers** render in context,
      reusing the existing rows with no extra WCL queries.
- [ ] No mechanic identity is sourced from model memory; the list is discovered from the report and
      validated against it (§5). Names/icons are WCL-current.
- [ ] No fabricated-data path; `?fresh=1` works for live reports; a second load is served from cache
      (no extra points).
- [ ] DESIGN.md compliance (grayscale chrome, color = data only, no pills, radius 0); p95 `<100ms`
      on a 30-pull encounter; 0 console errors; 0 broken icons.

---

## 11. Decisions

**Locked (owner signed off 2026-06-29):**
1. `[DECIDED]` **#45 is M3.1** (the damage-taken timeline), with avoidable classification as a
   separate M3.2 follow-up (§0). Follows the parent's milestone structure.
2. `[DECIDED]` **Two-tier endpoints** (mechanics list + ability-filtered marks), the split form, not
   a single merged endpoint (§7).
3. `[DECIDED]` **Marquee default = name-match against `bossAbilities.ts`, fallback to top-by-damage
   excluding melee** (§5); tune the fallback on a real L'ura report at build.
4. `[DECIDED]` **Marker reuse = union-with-`kind` on the Timeline** (`CooldownUse | DamageTakenMark`),
   not piggybacking on `CooldownUse` (§4).
5. `[DECIDED]` **Tab arrangement = a "Damage taken" tab carrying a local By pull / By player
   sub-toggle**, leaving the existing cooldown/Deaths tabs as-is (§8). The exact in-code reconciliation
   stays a build-time UI detail.

**Verified against the live API (2026-06-29, `tHWrbwRdF68JxNLG` L'ura enc 3183):**
6. `[VERIFIED]` DamageTaken **table** is per-player with nested `abilities[]`; aggregate across
   players for the mechanic list. No ~200 cap (entries are players, ~24), so one all-fights query.
7. `[VERIFIED]` Marks tier hostility is **`Friendlies`, not `Enemies`** (L'ura is an NPC; Enemies
   returns 0). `targetID` = friendly victim; reuse `EVENTS_QUERY` (§3 Tier 2, §6).
8. `[VERIFIED]` **DoT coalescing is required** (Shattered Sky ~300 ticks/player/pull); coalesce
   same-ability/same-player hits within `COALESCE_GAP_MS` into one windowed marker (§3 Tier 2, §4).
9. `[VERIFIED]` The **cast-vs-damage id gap is real** (Dark Rune cast `1249609` vs damage `1249594`,
   same name): name-matching catches it where id-matching would not. Marquee = name-match against
   `bossAbilities.ts` **unioned with top-N by total** (excl melee/auto), so the dominant raid
   mechanics default on even when unnamed in the cast whitelist. "Heaven's Glaives" has no damage
   entry at all on this report, confirming discovery-from-data is the right model (§5).

**Still to settle at build (low-risk):**
10. `hpPctMax` availability (§4, §6): include if cheap (max-HP per actor), omit rather than guess.
