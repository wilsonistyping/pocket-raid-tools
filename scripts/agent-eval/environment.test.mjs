import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { lab, loadCases, readTree, text, writeTree } from './lab.mjs';
import { prepare, stage } from './environment.mjs';

const profiles = JSON.parse(text(join(lab, 'profiles.json')));
const example = { files: { 'apps/web/sample.ts': '' }, prompt: 'Review the change' };
function scratch(t) {
  const dir = mkdtempSync(join(tmpdir(), 'prt-stage-'));
  t.after(() => rmSync(dir, { recursive: true, force: true, maxRetries: 3 }));
  return dir;
}

test('the two CLI adapters stage the same files and load just their own guide', t => {
  const baseline = prepare(profiles.baseline);
  assert.notEqual(baseline.content['AGENTS.md'], baseline.content['CLAUDE.md']);
  const a = stage(scratch(t), example, baseline, 'astra');
  const b = stage(scratch(t), example, baseline, 'claude');
  assert.deepEqual(readTree(a.cwd), readTree(b.cwd));
  assert.equal(a.system, baseline.system);
  assert.equal(b.system, [baseline.system, baseline.content['CLAUDE.md'], baseline.content['.claude/rules/frontend.md']].join('\n\n'));
  assert.equal(b.plugin, undefined);
  assert.equal(prepare(profiles.prompt).system.includes(baseline.system), true);
});

test('the staged workspace excludes answers, histories and the grading code', async t => {
  const project = prepare(profiles.project);
  const task = (await loadCases()).find(c => c.id === 'infusion-targets');
  const trial = stage(scratch(t), task, project, 'claude');
  const files = readTree(trial.cwd);
  const path = 'skills/prt-evidence/SKILL.md';
  assert.equal(files['.claude/' + path], readTree(trial.plugin)[path]);
  assert.equal(files['pull-36.csv'], task.files['pull-36.csv']);
  assert.ok(files['scripts/check-output.mjs']);
  assert.deepEqual(Object.keys(files).sort(), [...Object.keys(project.content), '.claude/' + path, 'pull-36.csv'].sort());
  assert.equal(trial.system.includes(task.good.answer), false);
  assert.equal(trial.system.includes(project.content['.claude/rules/frontend.md']), false);
});

test('a local profile file can pin a previous candidate without changing the defaults', t => {
  const dir = scratch(t);
  writeTree(dir, { 'profiles.json': JSON.stringify({ prior: profiles.baseline }) });
  const r = spawnSync(process.execPath, [join(lab, 'run.mjs'), '--stage', 'astra', '--config', join(dir, 'profiles.json'),
    '--cases', 'infusion-targets', '--profiles', 'prior'], { encoding: 'utf8', timeout: 15000 });
  assert.equal(r.status, 0, r.stderr);
  const staged = r.stdout.trim();
  assert.ok(staged.startsWith(join(lab, '../../.cache/agent-eval/example-')));
  t.after(() => rmSync(staged, { recursive: true, force: true, maxRetries: 3 }));
  assert.equal(text(join(staged, 'workspace/AGENTS.md')), prepare(profiles.baseline).content['AGENTS.md']);
});

test('rejects paths outside the profile and fixtures shadowing project rules', t => {
  assert.throws(() => prepare({ system: '../unrelated.md' }), /relative/);
  assert.throws(() => prepare({ skills: ['../other'] }), /relative/);
  const profile = prepare(profiles.project);
  assert.throws(() => stage(scratch(t), { files: { 'AGENTS.md': 'new' } }, profile, 'astra'), /overwrite/);
});

test('project settings reach Claude Code only for profiles that name them', async t => {
  const task = (await loadCases()).find(c => c.id === 'python-arrows');
  const dir = scratch(t);
  const staged = stage(dir, task, prepare(profiles.project), 'claude');
  assert.equal(JSON.parse(text(staged.settingsFile)).env.PYTHONUTF8, '1');
  assert.equal(stage(scratch(t), task, prepare(profiles.baseline), 'claude').settingsFile, undefined);
  assert.equal(stage(scratch(t), task, prepare(profiles.project), 'astra').settingsFile, undefined);
});
