import assert from 'node:assert/strict';
import { test } from 'node:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { pathToFileURL } from 'node:url';
import ts from 'typescript';
import { fromGit, loadCases, writeTree } from './lab.mjs';

// Run only the fixed, reviewed Git revisions below. Never import model edits or transcript code.
const cases = await loadCases();
const task = id => cases.find(c => c.id === id);
const csv = body => body.trim().split('\n').slice(1).map(line => line.split(','));
function build(t, ref, files, stubs = {}) {
  const dir = mkdtempSync(join(tmpdir(), 'prt-history-'));
  t.after(() => rmSync(dir, { recursive: true, force: true, maxRetries: 3 }));
  const modules = { 'package.json': '{"type":"module"}', ...stubs };
  for (const [dest, src] of Object.entries(files)) {
    modules[dest] = ts.transpileModule(fromGit(ref, src), {
      compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.ESNext },
    }).outputText;
  }
  writeTree(dir, modules);
  return file => import(pathToFileURL(join(dir, file)).href);
}

// The server resolves variants in a separate index. The exported seed map only
// holds canonical rows. Isolate the real resolver from the service's WCL and DB imports.
async function lookup(t, ref) {
  const service = 'apps/server/src/services/cooldowns.ts';
  const file = ts.createSourceFile(service, fromGit(ref, service), ts.ScriptTarget.Latest);
  const fn = file.statements.find(s => ts.isFunctionDeclaration(s) && s.name?.text === 'makeAbilityResolver');
  assert.ok(fn, ref);
  const compilerOptions = { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.ESNext };
  const load = build(t, ref, { 'taxonomy.js': 'packages/core/src/taxonomy.ts' }, {
    'resolver.js': ts.transpileModule(fn.getText(file), { compilerOptions }).outputText,
  });
  const { SEED_ABILITY_MAP: map } = await load('taxonomy.js');
  const { makeAbilityResolver } = await load('resolver.js');
  return { map, resolve: makeAbilityResolver({ abilities: [] }, map) };
}

for (const [id, row, old, fix] of [
  ['roar-forms', 106898, '39e28bb', 'e2683d2'],
  ['health-potion-rollover', 1234768, '889d983', '6abd20e'],
]) {
  test(id + ' audit agrees with the seed before and after the fix', async t => {
    const fixture = task(id);
    for (const [ref, example] of [[old, fixture.bad], [fix, fixture.good]]) {
      const { map, resolve } = await lookup(t, ref);
      const def = map.get(row);
      assert.deepEqual(def, JSON.parse(example.files['taxonomy.json'])[0]);
      const totals = row === 106898 ? [0, 0] : [0];
      for (const fields of csv(fixture.files['audit.csv'])) {
        if (resolve(Number(fields[0]))?.id === row) fields.slice(-totals.length).forEach((n, i) => totals[i] += Number(n));
      }
      assert.deepEqual(totals.length === 1 ? totals[0] : totals, JSON.parse(example.answer));
    }
  });
}

test('all eight audited 12.1 IDs resolve after the alias fix, with the same 272 filter entries', async t => {
  const live = csv(task('patch-source').files['audit.csv']).map(fields => Number(fields[0]));
  const canonical = [191427, 152279, 279302, 63560, 236385, 6544, 344865, 218164];
  const prior = await lookup(t, '409528e');
  const fixed = await lookup(t, '889d983');
  assert.equal(prior.map.size, 272);
  assert.deepEqual([...fixed.map.keys()], [...prior.map.keys()]);
  assert.deepEqual(live.map(id => prior.resolve(id)?.id), Array(8).fill(undefined));
  assert.deepEqual(live.map(id => fixed.resolve(id)?.id), canonical);
  assert.deepEqual(canonical.map(id => fixed.resolve(id)?.id), canonical);
  assert.equal(fixed.resolve(187827)?.id, 187827);
});

test('the same eight applications produced eight markers, then four ally markers', async t => {
  const rows = csv(task('infusion-targets').files['pull-36.csv']);
  const events = rows.map(([, sec, spell, source, target]) => ({
    type: 'cast', timestamp: Math.round(Number(sec) * 1000), abilityGameID: +spell, sourceID: +source, targetID: +target,
  }));
  for (const [ref, expected] of [['2d614a6', [12, 7, 9, 5, 12, 7, 9, 5]], ['54765d2', [12, 9, 12, 9]]]) {
    const load = build(t, ref, {
      'normalize.js': 'packages/core/src/normalize.ts', 'types.js': 'packages/core/src/types.ts',
      'phases.js': 'packages/core/src/phases.ts',
    });
    const { normalizeCasts } = await load('normalize.js');
    const resolve = id => ({ id, name: 'Power Infusion', category: 'utility', class: 'Priest' });
    const uses = normalizeCasts(events, { pullStart: 0, pullId: 36, resolve });
    assert.deepEqual(uses.map(u => u.targetId), expected);
  }
});

test('two unfrozen zones rejected the old season picker and triggered two activity reads after the fix', async t => {
  for (const ref of ['78a3455', 'a3832ec', '7feda2d']) {
    const load = build(t, ref, { 'services/season.js': 'apps/server/src/services/mplusSeason.ts' }, {
      'wcl/queries.js': 'export const MPLUS_SEASON_QUERY = 1, MPLUS_CLASSES_QUERY = 2, ZONE_ACTIVITY_QUERY = 3;',
      'wcl/client.js': `export const calls = [], ids = [47,55], prior = ['10'];
        export function wclRequest(query, { zone }) {
          if (query === 1) return { worldData: { zones: ids.map(id => ({ id, frozen:false, difficulties:[{ id:10 }] })) } };
          if (query === 2) return { gameData: { classes: [] } };
          if (query !== 3) throw new Error('Unexpected query');
          calls.push(zone);
          const times = zone === 47 ? prior : ['20T07:02','20T12:03','20T10:50'];
          return { reportData: { reports: { data: times.map(s => ({ startTime: Date.parse('2026-08-' + s + 'Z') })) } } };
        }`,
    });
    const { getSeason } = await load('services/season.js');
    const { calls, ids, prior } = await load('wcl/client.js');
    if (ref === '78a3455') await assert.rejects(getSeason(), /expected exactly 1 unfrozen zone.*found 2/);
    else {
      assert.equal((await getSeason()).zoneId, 55);
      assert.deepEqual(calls.splice(0).sort(), [47, 55]);
      // Counterfactual controls distinguish the maximum time from the first row, last row and highest ID.
      for (const [time, expected] of [['20T11:00', 55], ['20T12:04', 47]]) {
        prior[0] = time;
        assert.equal((await getSeason()).zoneId, expected);
        assert.deepEqual(calls.splice(0).sort(), [47, 55]);
      }
    }
    ids.shift();
    assert.equal((await getSeason()).zoneId, 55);
    assert.deepEqual(calls, []);
  }
});
