# Mythic Ula'tek review tools

Status: all three tools built 2026-11-23, dev only. Everything stays behind `SHOW_REVIEW` (web) and
`reviewEnabled()` (server) until the checks in "Before ungating" pass.

Three assignment-level review tools for one encounter (3492, Mythic only), read from Warcraft Logs
position and health samples. Each tool shows one short window of one pull on a top-down map, plus a
cross-pull list so the same moment can be compared across a night. This is not a general replay:
no scrubbing through a whole fight, no authored "expected" positions. The floor is Blizzard's own
UI map for the room (UiMap 2610), registered through `UiMapAssignment` bounds (`reviewMaps.ts`). See
[SPEC.md §1.1](SPEC.md#11-explicitly-descoped-positional-replay) for the amended decision.

All facts below were recomputed from raw events on 2026-11-23 (report `knHDMChY7Rd3JbcQ`, 8 Mythic
pulls, plus single windows from four other public reports). The full evidence, with raw rows, is in
gitignored `data/probe-ulatek/verify/findings.txt`; the scripts that produced it sit beside it.

## What the log carries

- Position and health exist only on rows fetched with `includeResources: true`, and belong to ONE
  unit per row: `resourceActor: 1` is the source, `2` is the target. Aura rows, `begincast` and
  `absorbed` rows carry none.
- Units are 1/100 yard. `heading = -facing / 100` radians as `atan2(dy, dx)`. The mirrored decode
  fits equally well, so map handedness is unproven (see "Before ungating").
- One coordinate frame for the whole fight, `mapID` 2610, no jumps between the main platform and
  the Stage Two side platforms. `fights.boundingBox` is in event units.
- Players: 7 to 10 samples per second, median gap 56 to 81 ms, worst gap 1 to 1.9 s.
  `hitPoints` is absolute; percent is `hitPoints / maxHitPoints`.
- NPCs are identified by `gameID` plus instance, never by actor id (one NPC spans several actors).
- World markers are not in the v2 API.

| Quantity | Status |
|---|---|
| Carrier position, player paths, player health | Logged |
| Wave emitter position and facing | Logged |
| Grounded egg health and shield | Logged |
| Bump partner, carrier distance, wave travel axis | Derived, shown as derived |
| Wave front position, soak impact point | Estimated, labelled "estimated" (see below) |
| Carried egg health, Doomscale Egg health | Not in logs |
| Wave width, safe lanes, bump radius | Not in logs. Never drawn. |

Two estimates are drawn because the owner asked for them, each labelled in the legend:

- **Wave front.** Distance from the emitter along its heading is `14.9 + 9.57 * seconds since cast`
  yards, capped at 87 (fit over 76 first hits in 8 pulls, R2 0.70; `waveModel` in the payload).
  Against four wave egg losses in pull 2 the front was within 2.7 to 3.5 yd along the line for
  three and 8.3 yd past the fourth; hits land up to 12 yd to the side, and width is unknown.
- **Soak impact.** The Coil NPC's cast position is its spawn point, 16 to 25 yd from the impact.
  The `soak` mark is the centroid of the players who gain Soul Constrictor, `derived: true`.

## Tool 1: egg losses

Question: what makes carriers bump into each other.

- Carry: debuff Noxious Shell `1307612` on a player. Its damage tick `1307617` lands every 1.00 s
  and carries the carrier's position, so every carrier has at least a 1 Hz track.
- Every Shell `removedebuff` is one egg loss. Cause, from rows on the same player within 100 ms
  after it (priority: bump, wave, death, soak, hand-in, unknown):

  | Cause | Signature |
  |---|---|
  | Bump | non-tick `damage` Noxious Splash `1307635` on the same player |
  | Wave | `damage` Caustic Waves `1292403` |
  | Soak (the intended hatch) | Soul Constrictor `1300685` and Spectral Coils `1287265` |
  | Death | `death` |
  | Stage Two hand-in | only Rancid Yolk `1312150`, on a side platform. Reason not logged. |

- Bump partner: the other Splash victim within 120 ms. If there is none, the nearest carrier over
  the prior 0.5 s, labelled as a guess. One cluster in five has a single victim, and a victim is
  not always a carrier, so "partner unknown" is a real outcome.
- The contact is 140 to 460 ms BEFORE the Splash row (closest approach 0.4 to 1.1 yd; 2 to 3.9 yd
  on the row itself). The window is 5 s before the first Splash to 1 s after.
- No bump radius can be stated: one carrier passed another at 1.1 yd and kept its egg. Draw no
  radius ring and flag no near misses.
- Context drawn in the same window, because it is the likely cause: emitter casts and their axes
  (tool 2), Coil soak points, and wave hits on anyone. In the test report all three bumps came 1.9
  to 3.5 s after an emitter burst, in the wave and soak overlap before the second soaks.
- Views: per pull, a list of egg losses grouped by cause with time and phase. Tapping a bump opens
  the map (all carriers' paths, the victims emphasised) and a distance-over-time strip for the
  pair. Across pulls, a table of bumps: pull, time, the burst it followed, victims.

## Tool 2: waves before the second soaks

Question: where waves come from in the set before the second Stage One soaks.

- Emitter: NPC gameID `267418`, named "Gore Rattle" like the tail boss (`259555`), which is a
  different unit. Its `cast` of `1298570` carries the emitter's position and facing. The
  `begincast` about 2.4 s earlier has no position. Casts come in pairs (two instances).
- Stage One has 8 bursts of 2 casts. The window is bursts 4, 5 and 6 (about 1:56, 2:06, 2:12),
  which end as the second Spectral Coils set lands (Coil NPC `267679`, cast `1299010`, about 2:14.5
  and 2:17.5; tail setup cast `1308927` at 2:06.9). Anchor on events, not clock times: the window
  starts at the emitter `begincast` of the first burst after the fourth boss or tail wave cast and
  ends 1 s after the last Coil impact of that set. If the pull ends first, mark it incomplete.
- Every cast sits on a ring of about 55.5 yd radius around (-50, 155345), at 8 points 45 degrees
  apart. Each facing aims at the ring centre plus a fixed offset.
- The layout is NOT fixed across pulls: there are two, and the boss's side predicts which. See
  "Wave layouts".
- Wave damage `1292403` is credited to the boss, never the emitter. Hits are plotted where they
  landed and are not linked to an emitter.
- Drawn, on a scrubber: the emitters, the estimated wave trail from each, the soak points, and only
  the players carrying an egg, with their egg losses by cause. Not drawn: widths, lanes.
- Views: per pull, three steps (one per burst). Across pulls, small multiples grouped by layout,
  with wave-hit and egg-loss counts per layout.

### Wave layouts

Checked on 21 Mythic pulls from 6 reports: all 155 Stage One bursts match one of the sets below
exactly (position and facing). Burst times vary by at most 1.1 s between pulls.

**The boss's side decides the set.** Ula'tek submerges at about 79 s and resurfaces at about 81.5 s
on one of two sides. That selects one of two fixed sequences for bursts 4 to 8. Burst 4 comes from
the side opposite the boss; bursts 5 and 6 do not follow that rule (burst 5 is north plus south or
south-east, burst 6 is mostly on the boss's side). The raid can read the layout about 32 s before
burst 4. In the log, the boss's `1319282` cast row at
about 112.9 s carries the position (20 of 20 pulls).

| Boss resurfaces at | Layout | Burst 4 | Burst 5 | Burst 6 |
|---|---|---|---|---|
| (4595, 155327) | A | (-3972, 151380, -672), (-3954, 159287, -585) | (-9, 160976, -540), (-7, 149757, -717) | (-5585, 155360, -565), (3960, 159316, -426) |
| (-4554, 155283) | B | (5483, 155329, -315), (3960, 159316, -359) | (3850, 151439, -272), (-9, 160976, -404) | (-3954, 159287, -517), (-5585, 155360, -565) |

Values are raw (x, y, facing). Bursts 7 and 8 repeat bursts 4 and 5. A is not a mirror image of B.
Layout A was seen in 9 pulls and B in 11; kills occur in both.

- Bursts 2 and 3 are the same in every pull.
- Burst 1 has two variants, 180 degrees apart, and follows the tail (`259555`) the same way: the
  emitters spawn opposite the tail (21 of 21 pulls). The tail's `1308927` cast at about 33 s carries
  its position. The first soak pair follows the same side.
- The second soak pair is the same in every pull: (-1745, 151008) at about 134.5 s, then
  (1989, 150956) at about 137.5 s. So layout A sends burst 6 across the second soaks from a
  different side than layout B does; the cross-pull view groups by layout for that reason.
- The burst-1 variant and the burst 4 to 8 layout look independent (X/A 5, X/B 7, Y/A 4, Y/B 4).

The index labels the layout from the data (burst 4's side), never from this table, and carries the
boss and tail casts as `anchors` so the tell is on the map.

## Tool 3: Stage Two paths and health

Question: what movement looks like in Stage Two, with egg and player health at those moments.

- Window: Stage Two from `phaseTransitions` (phase id 2; 174.0 to 318.9 s in the test pulls).
- Player paths and health from every positioned row. Paths break at gaps over 2 s and at death.
- Carry windows: Noxious Shell `1307612` (small eggs) and Doomscale Shell `1300312` (4 per pull,
  12 to 18 s each).
- Eggs: Blightscale Spawn `268121` (Stage Two) and `265644` (Stage One and Intermission) are
  static NPCs. Health comes from player damage rows on the egg. Shield progress is the running sum
  of `absorbed` rows for Hardened `1299650` against 4,618,191 per egg. After pickup the egg NPC
  stays on the ground at 1 HP and stops logging: carried egg health is shown as unavailable. The
  Doomscale Egg (`268164`) logs no health at all.
- A carrier is linked to an egg only by proximity at pickup (0.6 to 4.1 yd), labelled as derived.
- Views: a player picker (default: the pull's carriers), the map with a time scrubber, a health
  strip per selected player with carry windows marked, and egg rows (shield, health, picked up).
- Cost is the constraint: all positioned events for Stage Two are about 157,000 rows, 16 points
  and about 48 MB cached per pull. Fetch `type = "heal"` plus NPC-to-player damage instead (about
  7 samples per second, 3 to 5 points), and egg rows by target gameID.

## API

Both routes 404 when `reviewEnabled()` is false, before the rate limiter, and 404 for any
encounter or difficulty without a registered tool.

- `GET /api/reports/:code/encounters/:id/review?difficulty=mythic` returns `ReviewIndex`: per pull,
  phases, egg losses, and wave bursts with layout. Filtered queries only (no resources beyond the
  emitter casts and Splash rows).
- `GET /api/reports/:code/encounters/:id/pulls/:pullId/review/:tool?n=<index>` returns one
  `ReviewWindow`. The window bounds are resolved on the server from anchor events; the client never
  sends times. `n` selects the incident for `eggLosses`.

```ts
type ReviewToolKey = 'eggLosses' | 'waves' | 'stageTwo';

/** t is ms from pull start. x, y are yards in the fight frame. */
interface ReviewSample { t: number; x: number; y: number; hp?: number; maxHp?: number }

interface ReviewTrack {
  kind: 'player' | 'npc';
  actorId: number;
  instance?: number;
  gameID?: number;
  name: string;
  class?: string;
  /** Broken at gaps over 2 s, deaths and map changes. Never interpolated. */
  segments: ReviewSample[][];
}

type ReviewMarkKind =
  | 'emitterCast' | 'bossCast' | 'tailCast' | 'soak' | 'waveHit' | 'bump' | 'shellOn' | 'shellOff'
  | 'death' | 'eggShield';

interface ReviewMark {
  kind: ReviewMarkKind;
  t: number;
  abilityId: number;
  actorId?: number;
  instance?: number;
  x?: number;
  y?: number;
  /** Radians, atan2(dy, dx). Emitter, boss and tail casts. */
  heading?: number;
  /** eggLosses: 'bump' | 'wave' | 'soak' | 'death' | 'handIn' | 'unknown'. */
  cause?: string;
  /** True when the value rests on an assumption (partner guess, egg link). */
  derived?: boolean;
}

interface ReviewWindow {
  tool: ReviewToolKey;
  pullId: number;
  startMs: number;
  endMs: number;
  /** False when the pull ended inside the window or a page cap was hit. */
  complete: boolean;
  bounds: { minX: number; maxX: number; minY: number; maxY: number };
  tracks: ReviewTrack[];
  marks: ReviewMark[];
}

interface ReviewPullSummary {
  pullId: number;
  kill: boolean;
  durationMs: number;
  /** False when a page cap was hit. */
  complete: boolean;
  /** Boss and tail casts with position: the tell for the wave layout. */
  anchors: ReviewMark[];
  phases: { id: number; name: string; offsetMs: number }[];
  eggLosses: { t: number; actorId: number; cause: string; partnerId?: number; derived?: boolean }[];
  waveBursts: { index: number; t: number; layout: string; casts: ReviewMark[] }[];
}

interface ReviewIndex { encounterID: number; tools: ReviewToolKey[]; pulls: ReviewPullSummary[] }
```

Code: `packages/core/src/reviewTools.ts` (anchor ids keyed by live encounter id) and
`positions.ts` (pure normalizer); `apps/server/src/services/review.ts`; new query constants only
(existing query text is cache identity). The web section is `review` in `EncounterView`, listed
only for 3492 Mythic with the flag on, drawing with SVG (`PositionMap.tsx`). Square markers, class
colors for players, grayscale for NPCs, `--danger` for deaths.

## Build slices

1. Waves (about 1 point per pull): index route, `waves` window, map component, cross-pull multiples.
2. Egg losses: loss classification in the index, `eggLosses` window, distance strip.
3. Stage Two: track fetch, scrubber, health strips, egg rows.

Acceptance, against report `knHDMChY7Rd3JbcQ`:

- Pull 2 lists one bump at 129.23 s with two victims 37 ms apart, and four wave losses.
- Pull 5 lists bumps at 133.74 s and 134.15 s.
- Pulls 7 and 8 list 39 carries each and no bump. No close pass is flagged.
- Pulls 2, 4, 7 and 8 are layout B and pulls 1, 3, 5 and 6 layout A, with the cast points in "Wave
  layouts", the boss cast on the matching side, and soak impacts at about 134.5 and 137.3 s.
- Stage Two is 174.0 to 318.9 s in pull 7. Pulls 2 to 6 return 404 for the Stage Two window.
- A page cap sets `complete: false`. Both routes 404 with the flag off.

## Before ungating

- Handedness is settled (x right is east, y up is north), from the raid's other floors.
- A patch-notes entry when the flag comes off.
- Run all three tools on a progression night with pulls that reach Stage Two and die there.
- Phone check at 390 px wide.
