import type { PhaseMarker } from '@raid/core';

/**
 * Phase alignment for the across-pulls view (comments.md #10): shift every pull so a chosen phase
 * transition lands on one shared vertical, so cooldowns read as "10s into P2" across pulls with
 * variable-time phases. Pure presentation math over the already-loaded timeline payload.
 */

export interface PhaseOption {
  id: number;
  name: string;
}

/** The minimum shape alignment needs from a pull (TimelinePull and PullDamageTimeline both fit). */
interface AlignablePull {
  pullId: number;
  durationMs: number;
  phases: PhaseMarker[];
}

/** Distinct mid-fight phase transitions seen across the pulls, in phase-id order. */
export function phaseOptions(pulls: AlignablePull[]): PhaseOption[] {
  const byId = new Map<number, string>();
  for (const pull of pulls) {
    for (const ph of pull.phases) if (!byId.has(ph.id)) byId.set(ph.id, ph.name);
  }
  return [...byId.entries()].sort((a, b) => a[0] - b[0]).map(([id, name]) => ({ id, name }));
}

export interface Alignment {
  /** Where the anchor phase starts on the shifted axis (= the longest pre-phase segment). */
  anchorMs: number;
  /** Per-pull right-shift (ms) added to every offset; pulls that never reached the phase are absent. */
  deltas: Map<number, number>;
  /** Shifted-axis maximum: the latest shifted pull end. */
  maxMs: number;
  aligned: number;
  total: number;
}

/**
 * Compute the shift that puts every pull's `phaseId` transition at the same axis position. Offsets
 * stay non-negative: the pull with the longest pre-phase segment keeps delta 0 and everything else
 * pads right to meet it (`startMs` on the row shades the padding as "before this pull started").
 */
export function alignToPhase(pulls: AlignablePull[], phaseId: number): Alignment | null {
  const anchors = new Map<number, number>();
  for (const pull of pulls) {
    const marker = pull.phases.find((ph) => ph.id === phaseId);
    if (marker) anchors.set(pull.pullId, marker.offsetMs);
  }
  if (anchors.size === 0) return null;

  const anchorMs = Math.max(...anchors.values());
  const deltas = new Map<number, number>();
  let maxMs = 1;
  for (const pull of pulls) {
    const anchor = anchors.get(pull.pullId);
    if (anchor == null) continue;
    const delta = anchorMs - anchor;
    deltas.set(pull.pullId, delta);
    maxMs = Math.max(maxMs, pull.durationMs + delta);
  }
  return { anchorMs, deltas, maxMs, aligned: deltas.size, total: pulls.length };
}
