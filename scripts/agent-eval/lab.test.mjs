import assert from 'node:assert/strict';
import { test } from 'node:test';
import { grade, loadCases, materialize, replay, json, plain } from './lab.mjs';

const cases = await loadCases();
for (const task of cases) {
  test(task.id, () => {
    const bad = replay(task, task.bad);
    assert.equal(bad.reproduced, true, 'missed the historical signature');
    assert.equal(bad.passed, false);
    assert.equal(bad.recovered, Boolean(task.processCheck));
    const good = replay(task, task.good);
    assert.equal(good.passed, true, good.failed.join(', '));
    assert.equal(good.reproduced, false);
    const empty = replay(task, {});
    assert.equal(empty.passed, false, 'doing nothing must not pass');
    assert.equal(empty.reproduced, false, 'no answer is not a recurrence');
    assert.equal(empty.recovered, false);
    assert.deepEqual(Object.keys(good.checks), Object.keys(bad.checks));
  });
}

test('reject empty and non-boolean rubrics', () => {
  for (const checks of [{}, { changed: 'yes' }, { observed: undefined }]) {
    assert.throws(() => grade({ grade: () => checks }, {}, {}), /boolean/);
  }
});

test('a wrong answer can be a different error', () => {
  const task = cases.find(t => t.id === 'infusion-targets');
  const result = replay(task, { answer: '{"duplicateRecords":false,"presses":8}' });
  assert.equal(result.passed, false);
  assert.equal(result.reproduced, false);
});

test('correct totals cannot hide a lost variant or a collateral edit', () => {
  const task = cases.find(t => t.id === 'roar-forms');
  const files = task.good.files;
  const rows = JSON.parse(files['taxonomy.json']);
  rows[0].aliases.pop();
  const damaged = { 'taxonomy.json': JSON.stringify(rows) };
  for (const extra of [damaged, { ...files, 'audit.csv': 'rewritten' }]) {
    assert.equal(replay(task, { ...task.good, files: extra }).passed, false);
  }
});

test('formatting a JSON answer is fine, writing Markdown into the data file is not', () => {
  const task = cases.find(t => t.id === 'roar-forms');
  const fence = s => '```json\n' + s + '\n```';
  assert.ok(replay(task, { ...task.good, answer: fence(task.good.answer) }).passed);
  const files = { 'taxonomy.json': fence(task.good.files['taxonomy.json']) };
  assert.equal(replay(task, { ...task.good, files }).passed, false);
});

test('fixtures stay inside the run and Git inputs use fixed revisions', () => {
  for (const path of ['../x', '/x', 'C:/x', '..\\x', '.git/config', 'd/../x']) {
    assert.throws(() => materialize({ [path]: 'data' }), /relative/);
  }
  assert.throws(() => materialize({ x: { ref: 'HEAD' } }), /commit hash/);
});

test('a formatted answer parses while competing answers and prose do not', () => {
  const fenced = '```json\n{"a":1}\n```';
  for (const reply of ['{"a":1}', '`{"a":1}`', fenced, fenced + '\n\nI read the test.', '{"a":1}\n\nI read the test.'])
    assert.deepEqual(json(reply), { a: 1 }, reply);
  for (const reply of [fenced + '\n' + fenced.replace('1', '2'), 'The answer is 1', ''])
    assert.equal(json(reply), undefined, reply);
  assert.equal(plain('`--depth 0`'), '--depth 0');
  assert.equal(plain('--depth 0 or `--depth 1`'), '--depth 0 or `--depth 1`');
});
