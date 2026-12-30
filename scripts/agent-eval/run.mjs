import { parseArgs } from 'node:util';
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { describeCase, grade, hash, lab, loadCases, readTree, replay, root, text } from './lab.mjs';
import { prepare, stage } from './environment.mjs';
import { invoke, localTools, provider } from './providers.mjs';

const string = { type: 'string' };
const { values: opt } = parseArgs({ options: {
  live: string, stage: string, profiles: string, cases: string, split: string, repeat: string, jobs: string,
  config: string, until: string, timeout: string, model: string, effort: string,
  'host-shell': { type: 'boolean' }, list: { type: 'boolean' },
} });
const readProfiles = () => JSON.parse(text(opt.config ?? join(lab, 'profiles.json')));
if ([opt.live, opt.stage, opt.list].filter(Boolean).length > 1) throw new Error('Choose one of --live, --stage or --list');
const all = await loadCases();
const chosen = opt.cases?.split(',') ?? all.map(t => t.id);
const split = opt.split ?? (opt.live && !opt.cases ? 'dev' : 'all');
const selected = all.filter(t => chosen.includes(t.id) && (split === 'all' || t.split === split));
const tasks = selected.filter(t => !opt.live || (!t.requiresShell && !t.windowsShell) ||
  ((opt.live === 'astra' || opt['host-shell']) && (!t.windowsShell || process.platform === 'win32')));
for (const task of selected) if (!tasks.includes(task)) console.log('Required shell unavailable:', task.id);
if (!tasks.length || chosen.some(id => !all.some(t => t.id === id))) throw new Error('Unknown or empty selection. Use --list.');
if (opt.list) {
  for (const t of tasks) console.log(t.split, t.id, t.source);
} else if (opt.stage) {
  const name = opt.profiles ?? 'project';
  const profiles = readProfiles();
  if (tasks.length !== 1 || !Object.hasOwn(profiles, name)) throw new Error('Stage one profile and one case');
  const cache = join(root, '.cache/agent-eval');
  mkdirSync(cache, { recursive: true });
  const dir = mkdtempSync(join(cache, 'example-'));
  stage(dir, tasks[0], prepare(profiles[name]), opt.stage);
  console.log(dir);
} else if (!opt.live) {
  for (const task of tasks) {
    const historical = replay(task, task.bad), correction = replay(task, task.good);
    const empty = replay(task, {});
    if (!historical.reproduced || historical.passed || !correction.passed || empty.passed || empty.reproduced) {
      throw new Error(`Check fixtures and rubric for ${task.id}`);
    }
    console.log(task.id, historical.failed.join(', '));
  }
  console.log(`${tasks.length} fixture pairs verified. No live agents ran.`);
} else {
  await run();
}

async function trial(client, task, profile, ms) {
  const dir = mkdtempSync(join(tmpdir(), 'prt-trial-'));
  try {
    const settings = stage(dir, task, profile, client.name);
    const { cwd } = settings;
    const scoped = localTools(client, cwd, task.windowsShell);
    const before = readTree(cwd);
    const run = await invoke(scoped, cwd, settings, task.prompt, ms);
    const required = task.windowsShell || (task.requiresShell === true ? 'node' : task.requiresShell);
    // Claude Code supplies rg to Bash alone, so its absence from PowerShell is part of what we measure.
    if (required && run.calls.some(c => c.missing === required && !(c.tool === 'PowerShell' && required === 'rg'))) throw new Error('Missing sandbox command: ' + required);
    const after = readTree(cwd);
    const result = grade(task, before, after, run);
    return { ...run, ...result, edits: Object.fromEntries(result.changed.map(f => [f, after[f] ?? null])) };
  } finally {
    rmSync(dir, { force: true, recursive: true, maxRetries: 3 });
  }
}

async function run() {
  const configs = readProfiles();
  const names = (opt.profiles ?? 'baseline,project').split(',');
  if (!names.every(k => /^[a-z][a-z0-9-]*$/.test(k) && Object.hasOwn(configs, k)) ||
      names.length !== new Set(names).size) throw new Error('Check profile selection');
  const prepared = Object.fromEntries(names.map(k => [k, prepare(configs[k])]));
  const repeat = Number(opt.repeat ?? 1), jobs = Number(opt.jobs ?? 2), timeout = Number(opt.timeout ?? 180);
  const end = opt.until ? Date.parse(opt.until) : Infinity;
  if (![jobs, repeat, timeout].every(n => Number.isSafeInteger(n) && n > 0) || !(end > Date.now())) throw new Error('Check limits');
  const client = { ...provider(opt.live, { model: opt.model, effort: opt.effort, hostShell: opt['host-shell'] }), batch: new AbortController() };
  const path = join(root, '.cache/agent-eval', new Date().toISOString().replaceAll(':', '-'));
  mkdirSync(path, { recursive: true });
  const save = (name, data) => writeFileSync(join(path, name + '.json'), JSON.stringify(data, null, 2) + '\n');
  const queue = [];
  for (let r = 1; r <= repeat; ++r) {
    for (const [i, task] of tasks.entries()) {
      for (const profile of (r + i) % 2 ? names : names.slice().reverse()) queue.push({ task, profile, r });
    }
  }
  const { name, version, model, effort, hostShell } = client;
  const metadata = { name, version, model, effort, hostShell, jobs, repeat, timeout, until: opt.until, profiles: prepared,
    platform: process.platform, node: process.version,
    unavailable: selected.filter(t => !tasks.includes(t)).map(t => t.id),
    runner: hash(['run.mjs', 'lab.mjs', 'environment.mjs', 'providers.mjs', '../check-output.mjs'].map(f => text(join(lab, f)))),
    cases: tasks.map(describeCase) };
  save('manifest', metadata);
  console.log(path);
  const results = [];
  async function work() {
    while (!client.batch.signal.aborted && queue.length && Date.now() < end) {
      const { task, profile, r } = queue.shift();
      const start = Date.now();
      let record;
      try {
        record = await trial(client, task, prepared[profile], Math.min(timeout * 1000, end - start));
      } catch (err) {
        record = { error: String(err.message).slice(0, 500), limit: err.limit };
        if (err.limit || /usage limit|rate.limit|quota|sign.in|not logged in|authentication|sandbox blocked/i.test(record.error))
          client.batch.abort(err);
      }
      const status = record.error ? 'error' : record.passed ? 'pass' : record.reproduced ? 'recurrence' : 'other';
      const row = { id: task.id, profile, r, status, ms: Date.now() - start,
        outcomePassed: record.outcomePassed, toolsPassed: record.toolsPassed, actions: record.calls?.length,
        failed: record.failed, recovered: record.recovered, error: record.error };
      save(`${profile}-${task.id}-${r}`, { ...record, ...row });
      results.push(row);
      console.log(profile, task.id, r, status, row.failed?.join(', ') ?? row.error);
    }
  }
  await Promise.all(Array.from({ length: Math.min(jobs, queue.length) }, work));
  save('summary', { results, unstarted: queue.map(({ task, profile, r }) => [task.id, profile, r]) });
  for (const profile of names) {
    const group = results.filter(x => x.profile === profile);
    const counts = ['pass', 'recurrence', 'other', 'error'].map(s => group.filter(x => x.status === s).length);
    console.log(profile, 'pass / recurrence / other failure / error', ...counts, 'of', tasks.length * repeat, 'planned');
  }
  if (queue.length || results.some(x => x.error)) process.exitCode = 2;
  else if (results.some(x => x.status !== 'pass')) process.exitCode = 1;
}
