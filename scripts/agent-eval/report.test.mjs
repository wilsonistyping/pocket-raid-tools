import { test } from 'node:test';
import assert from 'node:assert/strict';
import { compare, regrade } from './report.mjs';
import { describeCase } from './lab.mjs';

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

test('offline regrading uses the frozen project, handles deletions and leaves initial scores intact', () => {
  const task = {
    id: 'a', split: 'dev', prompt: 'Remove the old key', files: { old: '1' },
    grade: ({ read, original }) => ({ delivered: read('AGENTS.md') === 'original' && !read('old') && original('old') === '1' }),
    symptom: () => false,
  };
  const profile = { content: { 'AGENTS.md': 'original' }, skills: {} };
  const m = { repeat: 1, profiles: { before: profile, after: profile }, cases: [describeCase(task)] };
  const results = ['before', 'after'].map(profile => ({
    id: 'a', profile, r: 1, status: 'pass', recovered: false, calls: [], edits: profile === 'after' ? { old: null } : {},
  }));
  const read = key => results.find(r => key === r.profile + '-a-1');
  const audit = regrade(m, results, [task], read);
  assert.equal(audit.changes.length, 1);
  assert.equal(audit.total.wins, 1);
  assert.equal(results[0].status, 'pass');
  assert.equal(compare(m, results).total.wins, 0);
  for (const change of [{ prompt: 'other' }, { files: {} }, { split: 'holdout' }]) {
    assert.throws(() => regrade(m, results, [{ ...task, ...change }], read), /Case input/);
  }
  assert.throws(() => regrade(m, results, [task], () => results[0]), /inconsistent/);
  const errors = results.map(r => ({ ...r, status: 'error' }));
  assert.equal(regrade(m, errors, [task], () => { throw new Error('Unexpected read'); }).total.pairs, 0);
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
