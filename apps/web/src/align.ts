import type { PhaseMarker } from '@raid/core';

/**
 * Phase alignment for the across-pulls view (comments.md #10): shift every pull so a chosen phase
 * transition lands on one shared vertical, so cooldowns read as "10s into P2" across pulls with
 * variable-time phases. Pure presentation math over the already-loaded timeline payload.
 */

export interface PhaseOption {
  /** Stable across pulls and payloads, even when another phase is missing. */
  key: string;
  id: number;
  name: string;
}

/** The minimum shape alignment needs from a pull (TimelinePull and PullDamageTimeline both fit). */
interface AlignablePull {
  pullId: number;
  durationMs: number;
  phases: PhaseMarker[];
}

// WCL can cycle back through the same phases. P1 at pull start is omitted from
// the timeline payload, so the first mid-fight return to P1 is its second visit.
function visits(pull: AlignablePull) {
  const counts = new Map([[1, 1]]);
  return pull.phases
    .filter((p) => p.offsetMs > 0 && p.offsetMs <= pull.durationMs)
    .sort((a, b) => a.offsetMs - b.offsetMs)
    .map(({ id, name, offsetMs }, index) => {
      const occurrence = (counts.get(id) ?? 0) + 1;
      counts.set(id, occurrence);
      return { id, key: `${id}:${occurrence}`, occurrence, name, offsetMs, index };
    });
}

/** Keep the encounter's transition order, including returns to lower numbered phases. */
export function phaseOptions(pulls: AlignablePull[]): PhaseOption[] {
  const byKey = new Map<string, ReturnType<typeof visits>[number]>();
  const repeated = new Set<number>();
  for (const visit of pulls.flatMap(visits)) {
    if (visit.occurrence > 1) repeated.add(visit.id);
    // A pull missing a prior phase mustn't move the next choice ahead of it.
    if ((byKey.get(visit.key)?.index ?? -1) < visit.index) byKey.set(visit.key, visit);
  }
  return [...byKey.values()]
    .sort((a, b) => a.index - b.index || a.id - b.id)
    .map(({ id, key, name, occurrence }) => ({
      id, key, name: repeated.has(id) ? `${name} #${occurrence}` : name,
    }));
}

export interface Alignment {
  /** Ruler marker for the chosen occurrence, with the original WCL phase id. */
  anchor: PhaseMarker;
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
 * Compute the shift that puts every pull's chosen visit at the same axis position. Offsets
 * stay non-negative: the pull with the longest pre-phase segment keeps delta 0 and everything else
 * pads right to meet it (`startMs` on the row shades the padding as "before this pull started").
 */
export function alignToPhase(pulls: AlignablePull[], phase: PhaseOption | number): Alignment | null {
  // A plain WCL id requests its first mid-fight transition.
  const option = typeof phase === 'number' ? phaseOptions(pulls).find((o) => o.id === phase) : phase;
  if (!option) return null;
  const anchors = new Map<number, number>();
  for (const pull of pulls) {
    const marker = visits(pull).find((ph) => ph.key === option.key);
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
  const anchor = { id: option.id, name: option.name, offsetMs: anchorMs };
  return { anchor, anchorMs, deltas, maxMs, aligned: deltas.size, total: pulls.length };
}

/** Use the visible pull with the most time after the anchor that actually has boss casts. */
export function bossReference<T extends AlignablePull & { bossUses: unknown[] }>(
  pulls: T[], alignment: Alignment | null, pending?: (pull: T) => boolean,
): T | undefined {
  let ref: T | undefined;
  let end = -1;
  for (const pull of pulls) {
    // A still-loading pull can hold the longest reference row. Reserve its place until it finishes.
    if (!pull.bossUses.length && !pending?.(pull)) continue;
    const delta = alignment ? alignment.deltas.get(pull.pullId) : 0;
    if (delta == null || pull.durationMs + delta <= end) continue;
    ref = pull;
    end = pull.durationMs + delta;
  }
  return ref;
}

/** A player sitting out a pull is different from a player who took no damage on it. */
export function comparePulls<T extends AlignablePull & { players: { actorId: number }[] }>(
  pulls: T[], actorId: number | null, phaseKey: string | null,
) {
  const attended = actorId == null ? pulls : pulls.filter((p) => p.players.some((a) => a.actorId === actorId));
  // A phase chosen for another player must not shift the ruler when the picker is hidden.
  const options = attended.length > 1 ? phaseOptions(attended) : [];
  const phase = options.find((o) => o.key === phaseKey);
  const alignment = phase ? alignToPhase(attended, phase) : null;
  return {
    options,
    alignment,
    visible: alignment ? attended.filter((p) => alignment.deltas.has(p.pullId)) : attended,
    maxMs: alignment?.maxMs ?? Math.max(1, ...attended.map((p) => p.durationMs)),
    attended: attended.length,
  };
}

/** Project a visible player or boss row. Window lengths and linked death offsets stay in pull time. */
export function alignedRow<T extends { offsetMs: number }>(
  pull: AlignablePull, alignment: Alignment | null, uses: T[], deaths?: number[],
) {
  const delta = alignment?.deltas.get(pull.pullId) ?? 0;
  const shift = <M extends { offsetMs: number }>(m: M) => ({ ...m, offsetMs: m.offsetMs + delta });
  return {
    startMs: delta || undefined,
    durationMs: pull.durationMs + delta,
    uses: delta ? uses.map(shift) : uses,
    deaths: delta ? deaths?.map((d) => d + delta) : deaths,
    phases: delta ? pull.phases.map(shift) : pull.phases,
  };
}

/** A selection identifies the same cast whichever phase the user is comparing. */
export function pullTime<T extends { offsetMs: number }>(mark: T, startMs = 0): T {
  return startMs ? { ...mark, offsetMs: mark.offsetMs - startMs } : mark;
}
