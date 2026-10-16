# SPEC: On-use trinket tracking

Status: **BUILT 2026-10-16.** Trinkets are a taxonomy category with their own lane, folded into the
Cooldowns tab. The per-tier list lives in `packages/core/src/trinkets.ts`.

## 1. Problem

The 2026-10-16 live-log audit of 31 ranked Heroic/Mythic Venomous Abyss kills
(`apps/server/scripts/audit-tier-12-1.ts`, output in `data/audit-12-1/`) found that the single most
pressed ability the app did not track is an on-use trinket. Of roughly 1,100 sampled raiders, 269
pressed Voracious Heart of Ula'tek, at 0.64 presses per caster per minute. That is below the ~1/min
cliff that separates decisions from rotation, which is the app's own definition of a cooldown worth
showing. Four more trinkets sit in the same band.

| Spell | Name | Casters | Presses/min | Who |
|---|---|---|---|---|
| 1297761 | Voracious Heart of Ula'tek | 269 | 0.64 | melee and tanks, every class with Str/Agi |
| 1291894 | Soulcoiler Ritual Vessel | 93 | 0.54 | healers |
| 1297908 | Font of Venomous Rage | 91 | 0.29 | ranged and melee DPS |
| 1293316 | Empowering Venom | 82 | 0.53 | casters |
| 1295885 | Hex Lord's Doom | 47 | 0.56 | casters |

The taxonomy had no home for them: every category is either class-owned or a consumable, and a
trinket is neither. Potions were the only class-less rows and sit in the `consumable` category and
lane.

## 2. Decision: own category, own lane, shown inside the Cooldowns tab

**Category.** A new `trinket` category in `AbilityCategory`. Not `major_dps` or `consumable`:
category drives the full-kit overlay and the summary roll-ups, and both treat those categories in
ways that are wrong for an item (see §4).

**Lane.** A new `trinket` lane in `LaneKind`, so the timeline, the kit strip and the compare board
can address trinkets as one group, the same way Consumables are one group.

**Tab.** The lane is folded into the existing **Cooldowns** tab in the by-pull filter, next to
healer and DPS cooldowns, as its own "Trinkets" group. It does not get a seventh tab. The question
a trinket press answers is "did it line up with the burst window", and the burst window is what the
Cooldowns tab shows. A separate tab would make the analyst toggle two tabs to see one alignment,
and the filter strip was deliberately reduced to fewer, broader tabs (`SpellFilter.tsx`, #48).
Consumables keep their own tab because their question is different (did anyone pot at all).

**Chrome.** No new color. The group marker is the text micro-label "Trinkets", the same treatment
every class-less group already gets, and the icons are the item icons WCL `masterData` reports.
Sharp, grayscale chrome, color only in the icons themselves (DESIGN.md).

## 3. Curation and archive

`packages/core/src/trinkets.ts` holds one `AbilityDef[]` per tier, named after the tier's
`tiers.ts` key, and merges them into `TRINKET_ABILITIES`, which `taxonomy.ts` spreads into
`SEED_ABILITIES`. This mirrors `bossAbilities.ts`: one map per tier, merged at the bottom, archived
tiers kept verbatim.

Rules:

- **Tiers are archived, never deleted.** When a tier is archived, its trinket list stays in place
  so a report from that tier keeps rendering its presses. New entries go only into the active tier's
  list. The archived Midnight S1 list is empty because the tier was archived before trinkets were
  tracked; the audit observed one Midnight S1 trinket press (Nullsight, 1260459, one caster) and it
  is deliberately not added, because feature work on that tier stopped 2026-08-16.
- **Not keyed by encounter.** A trinket is pressed on every boss, so the list is per tier, not per
  encounter, and nothing in the lookup path consults `tiers.ts`. The cast query already sends every
  seed id, so an id from another tier simply never fires on a report that predates it.
- **Evidence before entry.** An entry needs a sampled live log showing the spell id pressed as a
  decision (several casters, below the ~1/min cliff) and a Wowhead lookup confirming name and icon
  (`apps/server/src/services/spelldb.ts`, `lookupSpell`). Rotational procs that happen to use a
  trinket icon are not trinkets: Reaver's Glaive (444686, 2.5/min) and Voltaic Blaze (470057,
  4.4/min) showed up in the same audit and were excluded on rate.
- **Cooldown and duration seconds** are read from the Wowhead tooltip at entry time and recorded
  next to the entry with the date. They are a bootstrap, not authoritative (CLAUDE.md).
- **Names and icons** are overridden by WCL `masterData` at request time, like every other player
  ability. The seed values are the fallback.

Entries recorded 2026-10-16, all five validated against Wowhead tooltips that same day:

| Spell | Cooldown | Duration | Effect |
|---|---|---|---|
| 1297761 Voracious Heart of Ula'tek | 90 s | 20 s | Str/Agi buff |
| 1291894 Soulcoiler Ritual Vessel | 120 s | 20 s | 50% barrier on 5 allies, channeled |
| 1297908 Font of Venomous Rage | 240 s | 2 s channel | burst Nature damage |
| 1293316 Empowering Venom | 120 s | 15 s | random secondary stat |
| 1295885 Hex Lord's Doom | 30 s | 30 s | stacking Intellect |

## 4. Behaviour

- **Timeline.** A press is a marker on the caster's row with the item icon, a faint duration bar
  when the entry has a duration, and the usual tooltip. Resolution goes through the existing
  `makeAbilityResolver`: no server change was needed beyond the seed.
- **No uncast overlay.** Owning a trinket is not derivable from class or spec, so a trinket never
  appears as "had it, didn't use it". The by-player kit and the full-kit toggle only list trinkets
  the player actually pressed. This is the main reason trinkets are not `consumable`: class-less
  consumables overlay onto every player.
- **Summary.** Trinket presses count in the per-player kit usage like any other cooldown. They do
  not enter the consumables line.
- **Default visibility.** Shown by default, like every category except `rotational`.
- **Sub-classification is a non-goal.** Soulcoiler Ritual Vessel is functionally an external and
  Font of Venomous Rage is burst damage, but all five are `trinket`. Splitting them by effect would
  need per-item judgement that the audit does not ground, and the Cooldowns tab shows them next to
  the cooldowns they are meant to stack with either way.

## 5. Verification

- `pnpm typecheck`, `pnpm test`, `pnpm gen:taxonomy` (docs/TAXONOMY.md gains the Trinkets lane).
- Report `FZdJWm3GTL1RBAxj` (one of the audit's sampled reports) renders Voracious Heart of
  Ula'tek presses on the melee rows, grouped under "Trinkets" in the Cooldowns tab.

## 6. Open follow-ups

- Racials and the two unidentified 12.1 consumables from the same audit (docs/TODO.md item 9) need
  the same class-less treatment; racials are class-less but not items, so they belong in an existing
  category, not here.
- Trinket cooldowns scale with item level on some items. The seed records the tooltip's base value;
  an availability model (was it ready) should read the duration from the player's gear, which the
  summary already fetches.
