import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { materialize, replay, text, writeTree } from './lab.mjs';
import cases from './cases/source.mjs';

const seed = 'packages/core/src/taxonomy.ts', doc = 'docs/TAXONOMY.md';
for (const task of cases) {
  test(task.id + ' reference matches the original generator on the pinned revisions', t => {
    // Only checked-in fixtures can reach this process. Trial data is parsed statically.
    const before = materialize(task.files), after = { ...before, ...materialize(task.good.files) };
    for (const files of [before, after]) {
      const cwd = mkdtempSync(join(tmpdir(), 'prt-seed-'));
      t.after(() => rmSync(cwd, { recursive: true, force: true, maxRetries: 3 }));
      writeTree(cwd, { ...files, [doc]: '' });
      const r = spawnSync(process.execPath, ['--experimental-strip-types', 'scripts/gen-taxonomy-doc.ts'],
        { cwd, encoding: 'utf8', timeout: 15000, windowsHide: true });
      assert.equal(r.status, 0, r.stderr);
      assert.equal(text(join(cwd, doc)), files[doc]);
    }
  });
}

test('the full seed grader accepts harmless formatting and rejects a partial fix or unrelated code', () => {
  const task = cases[0], correct = materialize(task.good.files);
  const edit = code => replay(task, { files: { ...correct, [seed]: code } });
  const fixed = correct[seed];
  assert.ok(edit('// explanation\n' + fixed.replace('77761, 77764', '77764,77761')).passed);
  assert.ok(!edit(fixed.replace('77761, 77764', '77761')).passed);
  assert.ok(!edit(fixed.replace('spell_druid_stampedingroar_cat', 'other')).passed);
  assert.ok(!edit(fixed + '\nthrow new Error("unexpected code");').passed);
  assert.ok(!edit(fixed + '\nexport const broken = ;').passed);
  const wide = edit(fixed.replace('SEED_ABILITIES.map((a) => [a.id, a])',
    'SEED_ABILITIES.flatMap(a => [a.id, ...(a.aliases ?? [])].map(id => [id, a] as const))'));
  assert.deepEqual(wide.failed, ['Other exports and imports unchanged']);
  assert.equal(wide.reproduced, false);
  assert.ok(!replay(task, { files: { [seed]: fixed } }).passed);
  assert.ok(!replay(task, { files: { ...correct, 'audit.csv': '' } }).passed);
});

test('Havoc Metamorphosis cannot be moved onto the identically named tank row', () => {
  const task = cases[1], correct = materialize(task.good.files);
  const wrong = correct[seed].replace('aliases: [200166], ', '').replace('id: 187827,', 'id: 187827, aliases: [200166],');
  assert.ok(wrong.includes('187827, aliases: [200166]'));
  assert.ok(!replay(task, { files: { ...correct, [seed]: wrong } }).passed);
});
