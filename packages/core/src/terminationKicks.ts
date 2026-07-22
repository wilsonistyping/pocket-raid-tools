/**
 * L'ura "Termination Matrix" kick (interrupt) order — a bespoke, encounter-keyed view.
 *
 * On L'ura (Midnight Falls, encounterID 3183), P1 throws three sets of a Termination Matrix
 * mechanic. Each set spawns three frames the raid marks Circle / Diamond / Triangle (raid markers
 * 2 / 3 / 4 — "boss2 / boss3 / boss4" in the assignment sheet); every frame casts **Terminate**
 * and must be interrupted four times. The marker is applied **by the first player to kick**, so
 * that opener kick logs with no `targetMarker` and can't be bound to a specific frame from events
 * alone — the three openers per set are surfaced as their own group. Kicks 2-4 carry the frame's
 * marker and bind deterministically.
 *
 * This file is purely the **observed** reconstruction: who kicked, in what order, per frame, per
 * set, per pull. There is no "assigned vs actual" comparison (no assignment store) — the analyst
 * reads the order against the sheet they already hold. The mechanic ids/markers are grounded in the
 * loaded WCL report (the Terminate spell id was confirmed against real interrupt events), not model
 * memory (CLAUDE.md / SPEC §7).
 *
 * Extend `KICK_MECHANICS` per new interrupt-order mechanic worth a bespoke order view.
 */
import type { Actor, WclEvent } from './types.js';
import { pullLabel } from './normalize.js';
import { phaseLabel } from './phases.js';
import type { EncounterGroup, PhaseMarker } from './types.js';

/** The raid-marker shape a frame is tagged with (drives the marker glyph + color in the UI). */
export type MarkerShape = 'circle' | 'diamond' | 'triangle';

/** One marked frame within a set — a raid marker the raid kicks a fixed number of times. */
export interface KickFrameDef {
  /** WoW raid-target-marker index (1=Star … 8=Skull). 2/3/4 = Circle/Diamond/Triangle on L'ura. */
  marker: number;
  /** Sheet label for the frame ("boss2"). */
  label: string;
  shape: MarkerShape;
}

/** A per-encounter interrupt-order mechanic. */
export interface KickMechanic {
  encounterID: number;
  /** In-game spell id of the interrupted cast (Terminate). Matched against `extraAbilityGameID`. */
  interruptedSpellId: number;
  interruptedName: string;
  /** The marked frames, in display order. */
  frames: KickFrameDef[];
  /** Kicks the raid puts on each frame (the opener + 3 marked = 4 on L'ura). */
  kicksPerFrame: number;
  /** A gap larger than this (ms) between consecutive kicks starts a new set. */
  setGapMs: number;
}

/** Tracked interrupt-order mechanics, keyed by WCL encounterID. */
export const KICK_MECHANICS: Record<number, KickMechanic> = {
  // L'ura — Termination Matrix (three sets in P1). Markers Circle(2)/Diamond(3)/Triangle(4) =
  // boss2/boss3/boss4. Terminate (1284934) confirmed against the report's interrupt events.
  3183: {
    encounterID: 3183,
    interruptedSpellId: 1284934,
    interruptedName: 'Terminate',
    frames: [
      { marker: 2, label: 'boss2', shape: 'circle' },
      { marker: 3, label: 'boss3', shape: 'diamond' },
      { marker: 4, label: 'boss4', shape: 'triangle' },
    ],
    kicksPerFrame: 4,
    setGapMs: 20000,
  },
};

/** The interrupt-order mechanic for an encounter, or undefined when it has none. */
export function kickMechanicFor(encounterID: number): KickMechanic | undefined {
  return KICK_MECHANICS[encounterID];
}

// ---------------------------------------------------------------------------
// Reconstructed payload
// ---------------------------------------------------------------------------

/** A single interrupt (kick). */
export interface KickEvent {
  actorId: number;
  name: string;
  /** Class token (from actor subType), for class color. */
  class?: string;
  /** The interrupt spell used (Quell, Mind Freeze, Pummel …). */
  abilityId: number;
  abilityName: string;
  icon?: string;
  /** ms from the start of this pull. */
  offsetMs: number;
  /** The frame marker this kick carried, or null for an opener (marker not yet applied). */
  marker: number | null;
}

/** A Terminate cast that completed (was NOT interrupted) — a leaked kick. */
export interface KickLeak {
  /** Frame marker the leaked cast carried, or null when it leaked before a marker was applied. */
  marker: number | null;
  /** ms from the start of this pull. */
  offsetMs: number;
}

/** One marked frame's kicks within a set (kicks 2-4; the opener is in {@link KickSet.openers}). */
export interface KickFrame extends KickFrameDef {
  kicks: KickEvent[];
  /** Terminate casts on this frame that went off un-interrupted (a missed kick). */
  leaks: KickLeak[];
}

/** One Termination Matrix set within a pull. */
export interface KickSet {
  /** 1-based set index within the pull. */
  index: number;
  /** Offset (ms from pull start) of the set's first kick. */
  startMs: number;
  /** The three marked frames, in config order. */
  frames: KickFrame[];
  /** Opener kicks (no marker yet) — the first kick on each frame; can't be bound to a frame. */
  openers: KickEvent[];
  /** Leaked Terminates with no marker — an opener slot that missed (frame can't be identified). */
  openerLeaks: KickLeak[];
  /** Total kicks observed in the set (openers + all frame kicks). */
  totalKicks: number;
  /** Total Terminates that leaked in this set (frame leaks + opener leaks). */
  totalLeaks: number;
}

/** Per-pull kick reconstruction. */
export interface KickPull {
  pullId: number;
  pullNumber: number;
  label: string;
  kill: boolean | null;
  fightPercentage: number | null;
  /** Boss HP % at fight end (see Fight.bossPercentage); prefer for display. */
  bossPercentage?: number | null;
  durationMs: number;
  phases: PhaseMarker[];
  sets: KickSet[];
}

/** The full encounter kick-order payload. */
export interface EncounterKicks {
  encounterID: number;
  encounterName: string;
  interruptedName: string;
  /** Expected kicks per frame (the opener + marked) — lets the UI flag short/over frames. */
  kicksPerFrame: number;
  frames: KickFrameDef[];
  pulls: KickPull[];
}

/** Resolve an interrupt spell id to its current name/icon (from WCL masterData). */
export type KickAbilityResolver = (id: number) => { name?: string; icon?: string } | undefined;

/** Build a {@link KickEvent} from a raw interrupt event. */
function toKick(e: WclEvent, pullStart: number, actors: Map<number, Actor>, resolve: KickAbilityResolver): KickEvent {
  const actor = e.sourceID != null ? actors.get(e.sourceID) : undefined;
  const abilityId = (e.abilityGameID as number | undefined) ?? 0;
  const meta = resolve(abilityId);
  const marker = (e.targetMarker as number | undefined) ?? null;
  return {
    actorId: e.sourceID ?? -1,
    name: actor?.name ?? '?',
    class: actor?.subType,
    abilityId,
    abilityName: meta?.name ?? actor?.name ?? 'Interrupt',
    icon: meta?.icon,
    offsetMs: Math.max(0, e.timestamp - pullStart),
    marker,
  };
}

/**
 * Reconstruct the kick order for every pull of an encounter that has a {@link KickMechanic}.
 * `interruptsByPull` holds the raw Friendly interrupt events per fight id (only those interrupting
 * the mechanic's spell are kept); `terminateCastsByPull` holds the enemy cast events, whose
 * completions (`type: 'cast'`) are the Terminates that leaked — a missed kick — attributed to a
 * frame by their `sourceMarker`. Kicks are clustered into sets by time gap, then bucketed to frames
 * by raid marker (openers — unmarked — kept separate); leaks fall into the set window they land in.
 */
export function buildEncounterKicks(
  encounter: EncounterGroup,
  actors: Actor[],
  interruptsByPull: Map<number, WclEvent[]>,
  terminateCastsByPull: Map<number, WclEvent[]>,
  mech: KickMechanic,
  resolve: KickAbilityResolver,
): EncounterKicks {
  const actorMap = new Map(actors.map((a) => [a.id, a]));
  const knownMarkers = new Set(mech.frames.map((f) => f.marker));

  const pulls: KickPull[] = encounter.pulls.map((fight, i) => {
    const raw = (interruptsByPull.get(fight.id) ?? [])
      .filter((e) => e.type === 'interrupt' && e.extraAbilityGameID === mech.interruptedSpellId)
      .sort((a, b) => a.timestamp - b.timestamp);

    // Completed (un-interrupted) Terminate casts = leaks. Bucketed into set windows below.
    const completions = (terminateCastsByPull.get(fight.id) ?? [])
      .filter((e) => e.type === 'cast' && e.abilityGameID === mech.interruptedSpellId)
      .sort((a, b) => a.timestamp - b.timestamp);

    // Cluster consecutive kicks into sets: a gap beyond setGapMs opens a new set.
    const clusters: WclEvent[][] = [];
    let cur: WclEvent[] = [];
    for (const e of raw) {
      if (cur.length && e.timestamp - cur[cur.length - 1]!.timestamp > mech.setGapMs) {
        clusters.push(cur);
        cur = [];
      }
      cur.push(e);
    }
    if (cur.length) clusters.push(cur);

    // Set time windows (absolute ms): [this set's first kick, next set's first kick); the last set
    // runs to +∞ so a Terminate that leaks after the final kick still lands in it. Each completion is
    // assigned to the window it falls in (before the first set → set 1).
    const starts = clusters.map((c) => c[0]!.timestamp);
    const leaksBySet: KickLeak[][] = clusters.map(() => []);
    for (const e of completions) {
      let si = 0;
      for (let j = 0; j < starts.length; j++) {
        if (e.timestamp >= starts[j]!) si = j;
      }
      const marker = (e.targetMarker as number | undefined) ?? (e.sourceMarker as number | undefined) ?? null;
      leaksBySet[si]?.push({
        marker: marker != null && knownMarkers.has(marker) ? marker : null,
        offsetMs: Math.max(0, e.timestamp - fight.startTime),
      });
    }

    const sets: KickSet[] = clusters.map((events, si) => {
      const kicks = events.map((e) => toKick(e, fight.startTime, actorMap, resolve));
      const setLeaks = leaksBySet[si] ?? [];
      const frames: KickFrame[] = mech.frames.map((f) => ({
        ...f,
        kicks: kicks.filter((k) => k.marker === f.marker),
        leaks: setLeaks.filter((l) => l.marker === f.marker),
      }));
      // Openers (no marker) + any kick whose marker isn't a tracked frame fall to the opener group.
      const openers = kicks.filter((k) => k.marker == null || !knownMarkers.has(k.marker));
      const openerLeaks = setLeaks.filter((l) => l.marker == null);
      return {
        index: si + 1,
        startMs: kicks.length ? kicks[0]!.offsetMs : 0,
        frames,
        openers,
        openerLeaks,
        totalKicks: kicks.length,
        totalLeaks: setLeaks.length,
      };
    });

    const phases: PhaseMarker[] = (fight.phaseTransitions ?? [])
      .filter((pt) => pt.startTime > fight.startTime)
      .map((pt) => ({
        id: pt.id,
        name: phaseLabel(encounter.encounterID, pt.id),
        offsetMs: pt.startTime - fight.startTime,
      }));

    return {
      pullId: fight.id,
      pullNumber: i + 1,
      label: pullLabel(fight, i + 1),
      kill: fight.kill,
      fightPercentage: fight.fightPercentage,
      bossPercentage: fight.bossPercentage ?? null,
      durationMs: fight.endTime - fight.startTime,
      phases,
      sets,
    };
  });

  return {
    encounterID: encounter.encounterID,
    encounterName: encounter.name,
    interruptedName: mech.interruptedName,
    kicksPerFrame: mech.kicksPerFrame,
    frames: mech.frames,
    pulls,
  };
}
