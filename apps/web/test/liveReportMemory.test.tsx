import { setFlagsFromString } from 'node:v8';
import { runInNewContext } from 'node:vm';
import { act, cleanup, render } from '@testing-library/react';
import {
  buildDamageMechanics, buildEncounterCooldownTimeline, buildEncounterDamageTimeline,
  deathRecord, normalizeDamageTaken, type ReportMeta,
} from '@raid/core';
import { afterEach, expect, it, vi } from 'vitest';
import capture from '../../server/test/fixtures/raid/damage-cache.json';
import { api } from '../src/api.js';
import { EncounterView } from '../src/components/EncounterView.js';

// React 18 can keep the event handlers a row was first drawn with, and through them the whole answer of an
// old poll. The answers share their unchanged pulls, so that must not keep a second copy of a pull.

setFlagsFromString('--expose-gc');
const gc = runInNewContext('gc') as () => void;

/** Collect until at most `limit` survive. A WeakRef holds its target until the current task ends. */
async function survivors(refs: WeakRef<object>[], limit: number) {
  let alive = refs.length;
  for (let i = 0; i < 20 && alive > limit; i++) {
    await new Promise((resolve) => setTimeout(resolve));
    gc();
    alive = refs.filter((ref) => ref.deref()).length;
  }
  return alive;
}

vi.mock('../src/api.js', () => ({ api: {} }));
afterEach(cleanup);

const { code, encounterID, report: { title, startTime, fights, masterData: { actors, abilities } } } = capture;
const encounter = { encounterID, difficulty: 5 };
const fight = fights[1]!;
const resolve = (id: number) => abilities.find((ability) => ability.gameID === id);
const fracture = 1251789;
const mechanics = buildDamageMechanics({ entries: capture.tables.scoped, resolve }).filter((m) => m.abilityId === fracture);

/** One captured pull, repeated under new ids. */
function night(count: number) {
  const ids = Array.from({ length: count }, (_, i) => i + 1);
  const group = { ...encounter, kind: 'raid' as const, name: 'Midnight Falls', pulls: ids.map((id) => ({ ...fight, id })) };
  const deathsByPull = new Map(ids.map((id) => [id, capture.deaths.filter((event) => event.fight === fight.id)
    .map((event) => deathRecord({ ...event, fight: id }, fight.startTime)!)]));
  const marksByPull = new Map(ids.map((id) => [id, normalizeDamageTaken(
    capture.damageEvents.filter((event) => event.fight === fight.id && event.abilityGameID === fracture)
      .map((event) => ({ ...event, fight: id })),
    { pullId: id, pullStart: fight.startTime, deaths: deathsByPull.get(id), isPlayer: (actor) => fight.friendlyPlayers.includes(actor), resolve },
  )]));
  const report: ReportMeta = { code, title, startTime, endTime: startTime + count, actors, abilities, encounters: [group] };
  return {
    report,
    cooldowns: () => buildEncounterCooldownTimeline(group, actors, new Map(), () => undefined, { deathsByPull }),
    damage: () => buildEncounterDamageTimeline({ encounter: group, actors, mechanics, marksByPull, deathsByPull }),
  };
}

it.each(['byPlayer', 'damage'] as const)('keeps one copy of each old pull while a live report grows in %s', async (section) => {
  const last = 12;
  const refs: WeakRef<object>[] = [];
  const damageRefs: WeakRef<object>[] = [];
  let count = 1;
  // Plain functions: a mock would record, and so retain, every answer.
  Object.assign(api, {
    abilities: async () => [],
    encounterCooldowns: async () => {
      const timeline = night(count).cooldowns();
      refs.push(new WeakRef(timeline.pulls[0]!));
      return timeline;
    },
    damageMechanics: async () => ({ encounterID, encounterName: 'Midnight Falls', mechanics }),
    damageTimeline: async () => {
      const timeline = night(count).damage();
      damageRefs.push(new WeakRef(timeline.pulls[0]!.players));
      return timeline;
    },
  });
  const view = () => (
    <EncounterView report={night(count).report} encounter={encounter} onSelectEncounter={() => {}}
      initialSection={section} initialActorId={fight.friendlyPlayers[0]} />
  );
  const { container, rerender } = render(view());
  await act(async () => {});
  for (count = 2; count <= last; count++) {
    rerender(view());
    await act(async () => {});
  }
  count = last;
  expect(container.querySelectorAll('[data-timeline-row]').length).toBeGreaterThanOrEqual(last);
  expect(refs).toHaveLength(last);
  // The first copy is the one in use. React may still be drawing from the newest.
  expect(await survivors(refs, 2)).toBeLessThanOrEqual(2);
  expect(damageRefs).toHaveLength(section === 'damage' ? last : 0);
  expect(await survivors(damageRefs, 2)).toBeLessThanOrEqual(2);
});
