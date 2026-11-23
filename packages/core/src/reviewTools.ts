import { liveEncounterID } from './tiers.js';
import type { ReviewToolKey } from './types.js';

/**
 * Per-encounter registry for the assignment review tools (docs/SPEC-ULATEK-REVIEW.md).
 *
 * This is the fourth encounter-keyed module (with bossAbilities.ts, phases.ts and the deaths.ts
 * no-fault notes). Keyed by LIVE encounter id: a PTR report folds onto its live twin through
 * `liveEncounterID`, exactly like the other curated tables.
 *
 * Every id below was verified from raw rows of report knHDMChY7Rd3JbcQ (8 Mythic pulls) on
 * 2026-11-23. The evidence, with the raw rows, is the gitignored findings file
 * `data/probe-ulatek/verify/findings.txt`; section names are cited per id. Ability NAMES are not
 * stored here: they come from the report's masterData at request time.
 */

/** Ability and NPC ids that anchor the review tools in one encounter. */
export interface ReviewAnchors {
  /** Wave emitter NPC gameID ("Gore Rattle", NOT the tail boss 259555 of the same name). */
  emitterNpc: number;
  /** The emitter's `cast` row carries its x, y and facing; the `begincast` carries none. */
  emitterCast: number;
  /** Boss and tail wave casts. The waves window starts after the Nth of these (`waveCastsBeforeWindow`). */
  waveCasts: number[];
  waveCastsBeforeWindow: number;
  /** Tail setup cast that precedes each Spectral Coils set. */
  coilSetup: number;
  /** Spectral Coil NPC gameID and its `cast` (the soak point; the row carries the Coil's position). */
  coilNpc: number;
  coilCast: number;
  /** Coil casts per Stage One set (the two soak points). */
  coilsPerSet: number;
  /** Spectral Coils damage and the Soul Constrictor debuff: together, the soak (intended hatch). */
  coilDamage: number;
  soulConstrictor: number;
  /** Noxious Shell debuff: one carry. Its 1.00 s damage tick carries the carrier's position. */
  shell: number;
  shellTick: number;
  /** Noxious Splash: the non-tick damage row marks a bump victim. */
  splash: number;
  /** Rancid Yolk: follows almost every Shell loss; alone, it is the Stage Two hand-in. */
  yolk: number;
  /** Caustic Waves damage. Credited to the boss, never the emitter. */
  waveDamage: number;
  /** Doomscale Shell carry (Stage Two, slice 3). */
  doomscaleShell: number;
  /** Hardened: the absorb on egg NPCs (slice 3). */
  hardened: number;
  /** Egg NPC gameIDs: Blightscale Spawn, Stage One/Intermission then Stage Two (slice 3). */
  eggNpcs: number[];
  /** The boss (Ula'tek) and the tail ("Gore Rattle", not the emitter) NPC gameIDs. */
  bossNpc: number;
  tailNpc: number;
  /** Boss casts that carry its position and facing; drawn as `bossCast` marks. */
  bossCasts: number[];
  /** Tail casts that carry its position and facing; drawn as `tailCast` marks. */
  tailCasts: number[];
  /** The boss wave cast whose begincast (less `bossCastLeadMs`) can open the waves window early. */
  bossWaveCast: number;
  /** Phase id in which a Yolk-only Shell loss counts as a hand-in (Stage Two). */
  handInPhaseId: number;
  /** Phase id of the Stage Two window (tool 3). */
  stageTwoPhaseId: number;
}

/** Timing rules from the spec. All in ms. */
export interface ReviewTiming {
  /** Emitter casts this close to the previous one belong to the same burst. */
  burstGapMs: number;
  /** A Shell loss is classified from the carrier's rows within this long after the removal. */
  lossWindowMs: number;
  /** Another Splash victim within this long (either side) is the bump partner. */
  partnerWindowMs: number;
  /** Fallback partner: the nearest carrier holding a Shell within this long before the Splash. */
  carrierLookbackMs: number;
  /** A carrier's Shell tick older than this is too stale to place it (one tick period). */
  carrierSampleMaxAgeMs: number;
  /** The waves window ends this long after the last Coil impact of the set. */
  windowTailMs: number;
  /** The waves window opens at least this long before the boss wave cast's begincast. */
  bossCastLeadMs: number;
  /** A Coil's Soul Constrictor and damage rows land within this long after its `cast`. */
  soakHitWindowMs: number;
}

/**
 * A measured model of the Caustic Waves front. Wave positions are NOT in the log; this is a fit of
 * where players were hit, so anything drawn from it is labelled as a model.
 */
export interface WaveModel {
  /** Front speed along the emitter's facing axis. */
  speedYps: number;
  /** Front distance from the emitter at the `cast` row (t = cast). */
  leadYards: number;
  /** No hit was logged farther than this along the axis: the trail stops here. */
  maxYards: number;
}

export interface ReviewToolDef {
  /** Live encounter id. */
  encounterID: number;
  /** WCL raid difficulty id (5 = Mythic). */
  difficulty: number;
  /** Tools whose window is implemented. Grows one slice at a time. */
  tools: ReviewToolKey[];
  anchors: ReviewAnchors;
  timing: ReviewTiming;
  /** Measured wave-front model, when the encounter has one. */
  waveModel?: WaveModel;
}

/** WCL raid difficulty id for Mythic. */
export const MYTHIC_DIFFICULTY = 5;

/** Ula'tek (3492), Mythic. */
export const ULATEK_REVIEW: ReviewToolDef = {
  encounterID: 3492,
  difficulty: MYTHIC_DIFFICULTY,
  // All three windows are built: waves (slice 1), eggLosses (slice 2), stageTwo (slice 3).
  tools: ['waves', 'eggLosses', 'stageTwo'],
  anchors: {
    // findings "Claim 2 > Emitter": actor 74, gameID 267418; cast 1298570 has resourceActor 1.
    emitterNpc: 267418,
    emitterCast: 1298570,
    // findings "Claim 2 > Tail and boss wave casts": 1311807 (tail, gameID 259555) and 1319282
    // (boss), cast together at 55.9 s and 112.9 s in all 8 pulls. The window opens after the 4th.
    waveCasts: [1319282, 1311807],
    waveCastsBeforeWindow: 4,
    // findings "Claim 2 > Stage One emitter casts": tail cast 1308927 at 2:06.9, then Coil NPC casts
    // 1299010 at 2:14.5 and 2:17.3 to 2:17.5.
    coilSetup: 1308927,
    coilNpc: 267679,
    coilCast: 1299010,
    coilsPerSet: 2,
    // findings "Claim 1 > Other ways a carried egg is lost": Coils impact = applydebuff 1300685 and
    // damage 1287265 from the Coil NPC, 0 to 44 ms after the Shell removal.
    coilDamage: 1287265,
    soulConstrictor: 1300685,
    // findings "Claim 1 > Carry": 39 carries in f7 and f8; tick 1307617 every 1.00 s, resourceActor 2.
    shell: 1307612,
    shellTick: 1307617,
    // findings "Claim 1 > Bump": the non-tick damage 1307635 row fires 0 to 21 ms after the removal.
    splash: 1307635,
    // findings "Claim 1 > Rancid Yolk": applied after 77 of 78 Shell losses in f7/f8.
    yolk: 1312150,
    // findings "Claim 2 > Facing gives the wave's travel axis": wave damage, source actor 24 (boss).
    waveDamage: 1292403,
    // findings "Claim 3 > Doomscale Shell": 4 carries per fight, 12.3 to 18.1 s.
    doomscaleShell: 1300312,
    // findings "Claim 1 > Hardened": absorb of 4,618,191 per egg.
    hardened: 1299650,
    // findings "Claim 3 > Egg-like NPCs": 265644 (Stage One, Intermission), 268121 (Stage Two).
    eggNpcs: [265644, 268121],
    // findings "Claim 2 > Tail and boss wave casts": Ula'tek is actor 24, gameID 257758; the tail is
    // actor 66, gameID 259555. 1319282 (boss) and 1311807 (tail) cast at 55.9 and 112.9 s; 1308927
    // (tail) is the Coils setup; 1292211 is the boss's Stage Three wave cast. Every `cast` row of
    // these carries the caster's x, y and facing (resourceActor 1). Where the boss resurfaces at
    // 112.9 s decides the side the emitters of bursts 4 to 6 spawn on (coordinator, 21 pulls in 6
    // reports, 2026-11-23); that is data the marks expose, never a curated layout.
    bossNpc: 257758,
    tailNpc: 259555,
    bossCasts: [1319282, 1292211],
    tailCasts: [1311807, 1308927],
    bossWaveCast: 1319282,
    // findings "Claim 6": phase id 2 is "Stage Two: Children of the Doomscale".
    handInPhaseId: 2,
    stageTwoPhaseId: 2,
  },
  // findings "Claim 2 > Speed": each player's first non-tick 1292403 hit per burst, 1 to 8 s after
  // the cast, assigned to the burst emitter with the smaller perpendicular offset: distance along the
  // facing axis = 9.57 yd/s x (t - cast) + 14.9 yd, R2 0.70, n 76 (8 pulls of knHDMChY7Rd3JbcQ).
  // Re-fit 2026-11-23 from the cached index rows: n 76, 9.58 yd/s, 14.8 yd, R2 0.701 (not a material
  // difference, so the findings' values stand). maxYards: the farthest hit along the axis, 86.7 yd
  // (91 positioned hits 0 to 15 s after a burst; p95 83.4 yd). Width is not pinned (p90 19 yd off
  // axis), so no width is given.
  waveModel: { speedYps: 9.57, leadYards: 14.9, maxYards: 87 },
  timing: {
    burstGapMs: 1500,
    // The spec said 50 ms; widened to 100 ms because pull 6 of knHDMChY7Rd3JbcQ has Soul Constrictor
    // landing 55 ms after the Shell removal at a Coil impact (f7/f8 showed 0 to 44 ms).
    lossWindowMs: 100,
    partnerWindowMs: 120,
    carrierLookbackMs: 500,
    carrierSampleMaxAgeMs: 1000,
    windowTailMs: 1000,
    bossCastLeadMs: 1000,
    soakHitWindowMs: 1000,
  },
};

const REGISTRY: ReviewToolDef[] = [ULATEK_REVIEW];

/**
 * The review tools for one encounter at one difficulty, or undefined when there are none. Accepts a
 * PTR encounter id as well as a live one.
 */
export function reviewToolsFor(encounterID: number, difficulty: number | null | undefined): ReviewToolDef | undefined {
  const live = liveEncounterID(encounterID);
  return REGISTRY.find((d) => d.encounterID === live && d.difficulty === difficulty);
}
