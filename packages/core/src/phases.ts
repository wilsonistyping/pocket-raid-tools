import { liveEncounterID } from './tiers.js';

/**
 * Per-encounter phase-label overrides.
 *
 * WCL numbers a fight's phase transitions 1..N (id 1 = pull start), and by default we render
 * them P1, P2, … straight from the id. But some encounters have an Intermission or a uniquely
 * named phase that WCL still counts as a numbered transition, so the raw numbers read wrong
 * (e.g. the real "P2" shows as "P3"). This remaps a WCL phase `id` to the label we display.
 *
 * Keyed by WCL encounterID; any phase id absent from a map (or an encounter with no entry)
 * falls back to `P${id}`. Encounter phase structure is stable per tier, so this is curated
 * here rather than sourced from the report.
 *
 * Entries for archived tiers stay here permanently so old reports keep their labels (see
 * `tiers.ts`). An override is only correct once a real log shows WCL's phase numbering disagreeing
 * with the displayed phase, so each one below cites the report that proved it. The evidence is
 * WCL's own `report.phases`, which names every phase and flags `isIntermission`; the numbering it
 * hands back in `phaseTransitions` is what we relabel here.
 */
export const PHASE_LABELS: Record<number, Record<number, string>> = {
  // L'ura (Midnight Falls / march_on_qualdanas) — WCL counts the Intermission as P2, so the
  // numbered phases after it read one too high. Name P2 the Intermission (abbreviated "I1" so
  // it fits compact surfaces like phone pull rows and phase flags), collapse the rest down by
  // one, so the final (hidden) phase lands on P4.
  3183: {
    2: 'I1',
    3: 'P2',
    4: 'P3',
    5: 'P4',
  },

  // The Venomous Abyss, from QxhvCpGFWrPL64Rg (week 1). Three of the eight encounters declare an
  // intermission; the other five number cleanly and need no entry.

  // Entombed Sentinels: 1 Stage One, 2 Intermission: Vitriolic Stasis. The fight cycles between
  // the two, so this id repeats through a pull rather than counting upward.
  3445: {
    2: 'I1',
  },
  // The Coiled Altar: 1 Stage One, 2 Stage Two, 3 Intermission: The Claimed Vessel, 4 Stage Three.
  3429: {
    3: 'I1',
    4: 'P3',
  },
  // Nek'zali the Soulcoiler: 1 Stage One, 2 Intermission: Ritual of Awakening, 3 Stage Two.
  3470: {
    2: 'I1',
    3: 'P2',
  },
};

/**
 * Display label for a WCL phase transition `id` on a given encounter (falls back to `P${id}`).
 *
 * Accepts a PTR encounterID as well as a live one, so a PTR report labels phases the same way the
 * live tier will.
 */
export function phaseLabel(encounterID: number | undefined, phaseId: number): string {
  const override =
    encounterID != null ? PHASE_LABELS[liveEncounterID(encounterID)]?.[phaseId] : undefined;
  return override ?? `P${phaseId}`;
}
