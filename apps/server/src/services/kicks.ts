import { buildEncounterKicks, kickMechanicFor } from '@raid/core';
import type { EncounterKicks, WclEvent } from '@raid/core';
import { fetchEvents, fetchEnemyCasts } from './cooldowns.js';
import { getReportMeta } from './report.js';

/**
 * Build the L'ura "Termination Matrix" kick-order payload (the observed interrupt order per frame,
 * per set, per pull). Friendly interrupt events are fetched once across all pulls of the encounter
 * (cheap on rate-limit points — interrupts are sparse — and cached thereafter) and reconstructed by
 * the core builder. Returns an empty pull list for an encounter with no tracked kick mechanic.
 */
export async function getEncounterKicks(
  code: string,
  encounterID: number,
  opts: { fresh?: boolean } = {},
): Promise<EncounterKicks> {
  const cache = !opts.fresh;
  const meta = await getReportMeta(code, { fresh: opts.fresh });
  const encounter = meta.encounters.find((e) => e.encounterID === encounterID);
  if (!encounter) {
    throw new Error(`Encounter ${encounterID} not found in report ${code}`);
  }

  const mech = kickMechanicFor(encounterID);
  if (!mech) {
    // No bespoke kick mechanic for this boss — return an empty, well-formed payload.
    return {
      encounterID,
      encounterName: encounter.name,
      interruptedName: '',
      kicksPerFrame: 0,
      frames: [],
      pulls: [],
    };
  }

  const fightIDs = encounter.pulls.map((f) => f.id);
  const start = Math.min(...encounter.pulls.map((f) => f.startTime));
  const end = Math.max(...encounter.pulls.map((f) => f.endTime));

  // All friendly interrupts across the encounter; the builder filters to the mechanic's spell.
  // In parallel, the boss's Terminate casts — whose completions (un-interrupted) are the leaks
  // (missed kicks). Scoped to the mechanic's spell id so it's cheap on rate-limit points.
  const [events, castEvents] = await Promise.all([
    fetchEvents(code, fightIDs, start, end, 'Interrupts', null, cache),
    fetchEnemyCasts(code, fightIDs, start, end, `ability.id = ${mech.interruptedSpellId}`, cache),
  ]);
  const byPull = new Map<number, WclEvent[]>();
  for (const e of events) {
    if (e.fight == null) continue;
    const list = byPull.get(e.fight);
    if (list) list.push(e);
    else byPull.set(e.fight, [e]);
  }
  const castsByPull = new Map<number, WclEvent[]>();
  for (const e of castEvents) {
    if (e.fight == null) continue;
    const list = castsByPull.get(e.fight);
    if (list) list.push(e);
    else castsByPull.set(e.fight, [e]);
  }

  // Resolve the interrupt spell's current name/icon from WCL masterData (current per-patch).
  const wclAbility = new Map(meta.abilities.map((a) => [a.gameID, a]));
  const resolve = (id: number) => {
    const a = wclAbility.get(id);
    return a ? { name: a.name, icon: a.icon } : undefined;
  };

  return buildEncounterKicks(encounter, meta.actors, byPull, castsByPull, mech, resolve);
}
