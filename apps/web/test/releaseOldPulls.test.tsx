import { createRequire } from 'node:module';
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

// React 18 leaves an element's previous `children` in place when no other prop changed. A row that
// stays on screen then keeps the event handlers, and through them the whole report, of an old poll.
// patches/react-dom@18.3.1.patch stores the current props instead, as React 19 does.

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

it.each(['byPlayer', 'damage'] as const)('lets go of old timelines while a live report grows in %s', async (section) => {
  const last = 12;
  const refs: WeakRef<object>[] = [];
  let count = 1;
  // Plain functions: a mock would record, and so retain, every answer.
  Object.assign(api, {
    abilities: async () => [],
    encounterCooldowns: async () => {
      const timeline = night(count).cooldowns();
      refs.push(new WeakRef(timeline.pulls));
      return timeline;
    },
    damageMechanics: async () => ({ encounterID, encounterName: 'Midnight Falls', mechanics }),
    damageTimeline: async () => night(count).damage(),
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
  // React keeps the current and the previous render, and a third while effects settle.
  expect(await survivors(refs, 3)).toBeLessThanOrEqual(3);
});

it.each(['development', 'production.min'])('replaces old children in the %s build of React DOM', async (build) => {
  const require = createRequire(import.meta.url);
  const path = require.resolve('react-dom/package.json').replace('package.json', `cjs/react-dom.${build}.js`);
  const dom = require(path) as typeof import('react-dom') & typeof import('react-dom/client');
  const root = dom.createRoot(document.createElement('div'));
  const refs: WeakRef<object>[] = [];
  const draw = (rows: number) => {
    const poll = { rows };
    refs.push(new WeakRef(poll));
    dom.flushSync(() => root.render(
      Array.from({ length: rows }, (_, i) => <div key={i}><button onClick={() => poll} /></div>),
    ));
  };
  for (let rows = 1; rows <= 12; rows++) draw(rows);
  expect(await survivors(refs, 3)).toBeLessThanOrEqual(3);
  dom.flushSync(() => root.unmount());
});
