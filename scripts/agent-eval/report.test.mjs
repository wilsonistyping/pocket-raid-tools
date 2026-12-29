import { test } from 'node:test';
import assert from 'node:assert/strict';
import { compare } from './report.mjs';

const manifest = {
  profiles: { before: { system: 'private' }, after: {} }, repeat: 2,
  cases: [{ id: 'a', split: 'dev' }, { id: 'b', split: 'holdout' }], unavailable: ['omitted'],
};
const rows = [
  { profile: 'before', id: 'a', r: 1, status: 'recurrence', recovered: true },
  { profile: 'after', id: 'a', r: 1, status: 'pass' },
  { profile: 'before', id: 'a', r: 2, status: 'pass' },
  { profile: 'after', id: 'a', r: 2, status: 'other' },
  { profile: 'before', id: 'b', r: 1, status: 'pass' },
  { profile: 'after', id: 'b', r: 1, status: 'error', error: 'private' },
  { profile: 'after', id: 'b', r: 2, status: 'pass' },
];

test('only complete pairs count, even if unpaired trials pass on both sides', () => {
  const r = compare(manifest, rows.toReversed());
  assert.equal(r.total.pairs, 2);
  assert.equal(r.total.planned, 4);
  assert.equal(r.dev.wins, 1);
  assert.equal(r.dev.losses, 1);
  assert.equal(r.total.first.recurrence, 1);
  assert.equal(r.total.first.recovered, 1);
  assert.equal(r.total.second.other, 1);
  assert.equal(r.holdout.pairs, 0);
  assert.equal(r.holdout.first.pass + r.holdout.second.pass, 0);
  assert.equal(r.holdout.first.missing, 1);
  assert.equal(r.holdout.second.errors, 1);
  assert.deepEqual(r.unavailable, ['omitted']);
  assert.equal(JSON.stringify(r).includes('private'), false);
});

test('rejects duplicates, unexpected conditions and out of range repeats', () => {
  for (const row of [rows[0], { ...rows[0], r: 3 }, { ...rows[0], id: 'c' }, { ...rows[0], status: 'unknown' }]) {
    assert.throws(() => compare(manifest, [...rows, row]), /Invalid/);
  }
  assert.throws(() => compare({ ...manifest, profiles: { solo: {} } }, []), /two profiles/);
});

test('separate outcome and tool scores use only paired trials with observations', () => {
  const older = compare(manifest, rows);
  assert.deepEqual(older.total.first.outcome, { pass: 0, n: 0 });
  const r = compare(manifest, [
    { ...rows[0], outcomePassed: true, toolsPassed: false, actions: 4 },
    { ...rows[1], outcomePassed: true, toolsPassed: true, actions: 2 },
    { ...rows[2], outcomePassed: true, toolsPassed: null, actions: 0 },
    { ...rows[3], outcomePassed: false, toolsPassed: null, actions: 1 },
    { ...rows[4], outcomePassed: true, toolsPassed: true, actions: 100 },
    ...rows.slice(5),
  ]);
  assert.deepEqual(r.total.first.outcome, { pass: 2, n: 2 });
  assert.deepEqual(r.total.first.tools, { pass: 0, n: 1 });
  assert.deepEqual(r.total.first.actions, { total: 4, n: 2 });
  assert.deepEqual(r.total.second.outcome, { pass: 1, n: 2 });
  assert.deepEqual(r.total.second.tools, { pass: 1, n: 1 });
  assert.deepEqual(r.total.second.actions, { total: 3, n: 2 });
});
