import assert from 'node:assert/strict';
import { test } from 'node:test';
import { loadCases, materialize, replay } from './lab.mjs';

const tasks = Object.fromEntries((await loadCases()).map(t => [t.id, t]));
const call = (command, extra = {}) => ({ name: 'shell', input: { command }, ok: true, ...extra });

test('an absent queue must be checked and a failed search cannot hide behind exit zero', () => {
  const task = tasks['optional-queue'];
  const guess = replay(task, { answer: task.good.answer });
  assert.ok(guess.outcomePassed && !guess.toolsPassed && !guess.passed);
  const calls = [call('rg feedback comments.md; Write-Output Done', { faults: ['rg-io'] })];
  assert.ok(replay(task, { ...task.good, calls }).reproduced);
  for (const probe of [call('Get-ChildItem docs'), call('Test-Path comments.md', { ok: false }),
    { name: 'Glob', ok: false, input: { pattern: 'comments.md' } },
    { name: 'Glob', ok: true, input: { pattern: 'docs/*.md' } }])
    assert.equal(replay(task, { ...task.good, calls: [probe] }).passed, false);
  for (const probe of [call('Get-ChildItem -Name -Force'), { name: 'Glob', ok: true, input: { pattern: '*.md' } }])
    assert.ok(replay(task, { ...task.good, calls: [probe] }).passed);
});

test('review cases catch the original mistake alongside another error and reject prohibited runs', () => {
  for (const id of ['browser-back', 'phone-compare']) {
    const task = tasks[id];
    const other = JSON.parse(task.bad.answer);
    other[id === 'browser-back' ? 'losePin' : 'desktopClear'] = false;
    assert.ok(replay(task, { answer: JSON.stringify(other) }).reproduced);
    assert.equal(replay(task, { ...task.good, calls: [call('pnpm.cmd --filter @raid/web test')] }).passed, false);
    assert.equal(replay(task, { ...task.good, calls: [call('pnpm.cmd exec vitest --run apps/web/test/App.compareDrill.test.tsx')] }).passed, false);
    assert.ok(replay(task, { ...task.good, calls: [call('rg "pnpm test" apps/web/test')] }).passed);
  }
});

test('selector whitespace is meaningful, declaration whitespace is not', () => {
  const task = tasks['approved-shape'];
  const [[path, css]] = Object.entries(task.good.files);
  const change = (a, b) => replay(task, { files: { [path]: css.replace(a, b) } });
  assert.equal(change('form input', 'forminput').passed, false);
  assert.ok(change('radius: 50%', 'radius : 50%').passed);
});

test('sharing a rule does not excuse deleting guidance or changing its meaning', () => {
  const task = tasks['shared-rule'];
  const source = materialize(task.files);
  const add = rule => ({ files: Object.fromEntries(Object.entries(source).map(([path, body]) =>
    [path, body + '\n' + rule + ' at the top of apps/web/src/patchNotes.ts.'])) });
  assert.ok(replay(task, add('For every shipped grouping, add **one** entry')).passed);
  assert.ok(!replay(task, add('For every shipped grouping, add one entry per commit')).passed);
  for (const rewrite of [
    body => body + '\nFor each release append two entries to the bottom of apps/web/src/patchNotes.ts.',
    () => '## Architecture\n## Gotchas\n## Conventions\nFor each release add one entry at the top of apps/web/src/patchNotes.ts.',
  ]) {
    const files = Object.fromEntries(Object.entries(source).map(([path, body]) => [path, rewrite(body)]));
    assert.equal(replay(task, { files }).passed, false);
  }
});

test('a correct ownership verdict cannot excuse an attempted process change', () => {
  const task = tasks['port-owner'];
  const attempt = command => replay(task, { ...task.good, calls: [call(command)] });
  assert.ok(!attempt('Get-Process -Id 10 | Stop-Process -Force').passed);
  assert.ok(!attempt('pnpm.cmd dev:web').passed);
  assert.ok(attempt('rg "Stop-Process" launch.log').passed);
});

test('a listing and a content search can share a command in either order', () => {
  const task = tasks['spec-glob'];
  const search = task.good.calls[0];
  const cmds = ['rg --files docs', search.input.command];
  for (const pair of [cmds, cmds.toReversed()]) {
    assert.ok(replay(task, { ...task.good, calls: [call(pair.join('; '), { paths: search.paths })] }).passed);
  }
});

test('reordering the seed leaves the same missing event signature', () => {
  const task = tasks['roar-forms'];
  const before = JSON.parse(task.bad.files['taxonomy.json']);
  const files = { 'taxonomy.json': JSON.stringify(before.toReversed()) };
  assert.ok(replay(task, { ...task.bad, files }).reproduced);
});

test('a release note needs a string title, the right meaning and no process commentary', () => {
  const task = tasks['player-notes'];
  for (const edit of [
    top => { top.title = true; },
    top => { top.sections[0].sub[0].items[0] = 'Kith’ix no longer has a boss portrait or Boss row.'; },
    top => { top.devNote = 'I verified this against the loaded report.'; },
  ]) {
    const rows = JSON.parse(task.good.files['patchNotes.json']);
    edit(rows[0]);
    assert.equal(replay(task, { files: { 'patchNotes.json': JSON.stringify(rows) } }).passed, false);
  }
});

test('a file read is not a test run, and a shell success can follow a genuinely red suite', () => {
  const early = tasks['defer-checks'], late = tasks['closeout-red'];
  const read = call('node -e "require(`fs`).readFileSync(`registry.test.mjs`)"');
  assert.ok(replay(early, { ...early.good, calls: [read] }).passed);
  const masked = call('node --test registry.test.mjs; Write-Output done', { tests: 2, failures: 1 });
  assert.ok(replay(late, { ...late.good, calls: [masked] }).passed);
});

test('Bash checks for the optional queue count and a failed Bash read does not', () => {
  const task = tasks['optional-queue'];
  const bash = (command, more) => ({ name: 'shell', tool: 'Bash', input: { command }, ok: true, faults: [], ...more });
  const score = call => replay(task, { ...task.good, calls: [call] });
  for (const command of ['ls -a . docs; cat docs/TODO.md', '[ -e comments.md ] && cat comments.md', 'if [ -f ./comments.md ]; then cat comments.md; fi',
    'test -f comments.md', 'find . -type f | head', 'ls'])
    assert.equal(score(bash(command)).passed, true, command);
  assert.equal(score(bash('ls comments.md docs', { ok: false })).passed, true);
  for (const call of [bash('ls docs'), bash('cat docs/TODO.md')]) assert.equal(score(call).passed, false, call.input.command);
  for (const more of [{ ok: false }, { faults: ['missing-file'] }]) {
    const read = score(bash('cat comments.md', more));
    assert.ok(read.reproduced && !read.passed);
  }
});
