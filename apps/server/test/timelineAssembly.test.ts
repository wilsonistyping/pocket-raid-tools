import { expect, it } from 'vitest';
import {
  buildEncounterCooldownTimeline, buildEncounterDamageTimeline, deathRecord, groupFightsByEncounter,
  normalizeDamageTaken,
} from '@raid/core';
import capture from './fixtures/raid/damage-cache.json';

const { fights, masterData } = capture.report;
const fight = fights[1]!;
const { id, startTime } = fight;

it('keeps empty and death-only rows while marks add a victim only to the damage roster', () => {
  const actors = masterData.actors.filter((a) => a.id !== 15);
  const encounter = groupFightsByEncounter([{ ...fight, friendlyPlayers: [3, 63, 3] }])[0]!;
  const deaths = capture.deaths.filter((d) => d.targetID === 15).map((d) => deathRecord(d, startTime)!).reverse();
  const deathsByPull = new Map([[id, deaths]]);
  const marks = normalizeDamageTaken(capture.damageEvents.filter((e) => e.fight === id), {
    pullId: id, pullStart: startTime, isPlayer: (target) => target === 6, resolve: () => undefined,
  }).reverse();
  const cooldowns = buildEncounterCooldownTimeline(encounter, actors, new Map(), () => undefined, { deathsByPull });
  const damage = buildEncounterDamageTimeline({
    encounter, actors, mechanics: [], marksByPull: new Map([[id, marks]]), deathsByPull,
  });
  const victim = { actorId: 15, name: '#15', role: undefined, deaths: [56643, 89589] };
  expect(cooldowns.pulls[0]!.players).toMatchObject([{ ...victim, uses: [] }, { actorId: 3, uses: [] }]);
  expect(damage.pulls[0]!.players).toMatchObject([
    { ...victim, marks: [] }, { actorId: 3, marks: [] }, { actorId: 6, marks },
  ]);
  expect(damage.pulls[0]!.players[2]!.marks[0]).toBe(marks[0]);
});

it('keeps zero boss HP and the reported phase order on an archived PTR encounter', () => {
  const phaseTransitions = [...fight.phaseTransitions, { id: 3, startTime: startTime + 40 }, { id: 2, startTime: startTime + 10 }];
  const encounter = { ...groupFightsByEncounter([{ ...fight, bossPercentage: 0, phaseTransitions }])[0]!, encounterID: 53183 };
  const cooldowns = buildEncounterCooldownTimeline(encounter, [], new Map(), () => undefined);
  const damage = buildEncounterDamageTimeline({ encounter, actors: [], mechanics: [], marksByPull: new Map() });
  for (const timeline of [cooldowns, damage]) {
    expect(timeline.encounterID).toBe(53183);
    expect(timeline.pulls[0]).toMatchObject({
      pullId: 5, pullNumber: 1, label: 'Pull 1 — Wipe (0%)', fightPercentage: 86.52, bossPercentage: 0,
      phases: [{ id: 3, name: 'P2', offsetMs: 40 }, { id: 2, name: 'I1', offsetMs: 10 }],
    });
  }
});
