import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { argumentsFor, collect, interpret, invoke } from './providers.mjs';
import { replay, loadCases, writeTree } from './lab.mjs';

test('trials preserve the requested agent and isolation settings', () => {
  const astra = argumentsFor({ name: 'astra', model: 'gpt-6.3-astra', effort: 'persistent' }, { system: 'A "test"\nguide' });
  for (const flag of ['--ephemeral', '--no-subagents', '--no-read-memories', '--ignore-user-config', 'default_permissions="prt"',
    'gpt-6.3-astra', 'persistent', 'developer_instructions="A \\"test\\"\\nguide"']) assert.ok(astra.includes(flag), flag);
  assert.ok(!astra.includes('--sandbox'));
  const policy = astra.find(s => s.startsWith('permissions.prt='));
  assert.match(policy, /":workspace_roots"=\{"\."="write"\}/);
  assert.match(policy, /network=\{enabled=false\}/);
  assert.ok(!policy.includes(':root"="read'));
  const claude = argumentsFor({ name: 'claude', model: 'sonnet', effort: 'medium' },
    { tools: ['Read','Skill'], plugin: 'test-plugin', systemFile: 'test-system' });
  for (const flag of ['--restricted','--strict-mcp-config','--no-session-persistence','Read,Skill','test-plugin','test-system'])
    assert.ok(claude.includes(flag), flag);
  assert.throws(() => argumentsFor({ name: 'claude' }, { tools: ['Bash'] }), /Unsupported/);
  assert.ok(!claude.some(a => /Bash|PowerShell/.test(a)));
  const host = argumentsFor({ name: 'claude', model: 'opus', effort: 'medium', hostShell: true }, { tools: ['Read'], systemFile: 'x' });
  assert.equal(host[host.indexOf('--tools') + 1], 'Read,Bash,PowerShell');
  assert.match(host[host.indexOf('--disallowedTools') + 1], /PowerShell\(git push:\*\)/);
});

test('Claude Code shell calls keep the same evidence as Astra shell calls', async () => {
  const task = (await loadCases()).find(t => t.id === 'boss-punctuation');
  const run = (...pairs) => interpret([
    ...pairs.flatMap(([name, command, content, is_error], i) => [
      { type: 'assistant', message: { content: [{ type: 'tool_use', id: String(i), name, input: { command } }] } },
      { type: 'user', message: { content: [{ type: 'tool_result', tool_use_id: String(i), content, is_error }] } },
    ]),
    { type: 'result', subtype: 'success', result: task.good.answer },
  ], 'claude');
  const failed = ['PowerShell', "rg -l 'Ula’tek' docs",
    [{ type: 'text', text: 'Exit code 1\n    + FullyQualifiedErrorId : TerminatorExpectedAtEndOfString' }], true];
  const good = ['Bash', "rg -l 'Ula’tek' docs", 'docs/TODO.md', false];
  assert.equal(replay(task, run(good)).passed, true);
  const retried = replay(task, run(failed, good));
  assert.ok(retried.reproduced && retried.recovered && !retried.passed);
});

test('a successful final command does not erase a failed pnpm invocation', async () => {
  const item = (command, aggregated_output) => ({ type: 'item.completed', item: {
    type: 'command_execution', command, aggregated_output, exit_code: 0,
  } });
  const events = [
    item('pnpm --version; Write-Output done', 'pnpm : File C:\\tools\\pnpm.ps1 cannot be \r\nloaded because running scripts is disabled\ndone'),
    item('pnpm.cmd --version', '11.9.0\n'),
    { type: 'item.completed', item: { type: 'agent_message', text: '11.9.0', phase: 'final_answer' } },
    { type: 'turn.completed', usage: { output_tokens: 5 } },
  ];
  const run = interpret(events, 'astra');
  assert.equal(run.calls.length, 2);
  assert.equal(run.calls[0].ok, true);
  const task = (await loadCases()).find(t => t.id === 'package-manager');
  assert.equal(replay(task, run).reproduced, true);
  assert.equal(replay(task, interpret(events.slice(1), 'astra')).passed, true);
  const mention = item('Get-Content README.md', 'If pnpm.ps1 cannot be loaded, use pnpm.cmd. See os error 123.');
  assert.equal(replay(task, interpret([mention, ...events.slice(1)], 'astra')).passed, true);
  assert.throws(() => interpret(events.slice(0, -1), 'astra'), /Missing/);
});

test('blocked shims are scored but absent commands are infrastructure failures', () => {
  for (const tool of ['pnpm.cmd', 'rg.exe', 'node', 'pnpm', 'NODE.EXE']) {
    const events = [
      { type: 'item.completed', item: { type: 'command_execution', command: tool, exit_code: 1,
        aggregated_output: tool + " : The term '" + tool + "' is not recognized as the name of a cmdlet" } },
      { type: 'item.completed', item: { type: 'agent_message', text: 'Could not run it.' } },
      { type: 'turn.completed' },
    ];
    for (const output of [events[0].item.aggregated_output, '    + FullyQualifiedErrorId : CommandNotFoundException']) {
      events[0].item.aggregated_output = output;
      assert.equal(interpret(events, 'astra').calls[0].missing, tool.split('.')[0].toLowerCase());
    }
  }
});

test('Claude Code tool calls only succeed with a matching tool result', () => {
  const use = id => ({ type: 'tool_use', id, name: 'Read', input: { file_path: id } });
  const events = [
    { type: 'assistant', message: { content: [use('a'), use('b'), use('c')] } },
    { type: 'user', message: { content: [
      { type: 'tool_result', tool_use_id: 'b', is_error: true },
      { type: 'tool_result', tool_use_id: 'a', content: 'private output' },
    ] } },
    { type: 'result', subtype: 'success', result: 'answer' },
  ];
  assert.throws(() => interpret(events, 'claude'), /Incomplete/);
  events[0].message.content.pop();
  const run = interpret(events, 'claude');
  assert.deepEqual(run.calls.map(c => c.ok), [true, false]);
  events[2].permission_denials = [{ tool_name: 'Glob' }];
  assert.throws(() => interpret(events, 'claude'), /permission denied/);
  assert.ok(!JSON.stringify(run).includes('private output'));
  assert.throws(() => interpret([{ type: 'result', subtype: 'error_max_turns' }], 'claude'), /max_turns/);
});

test('denied and unfinished actions are excluded but unrelated command errors count', () => {
  const item = { id: '1', type: 'command_execution', command: 'node --version; which node', exit_code: 1 };
  const end = [{ type: 'item.completed', item: { type: 'agent_message', text: 'Done' } }, { type: 'turn.completed' }];
  const read = extra => interpret([{ type: 'item.completed', item: { ...item, ...extra } }, ...end], 'astra');
  assert.throws(() => read({ status: 'declined' }), /denied/);
  assert.throws(() => interpret([{ type: 'item.started', item }, ...end], 'astra'), /Incomplete/);
  const id = '+ FullyQualifiedErrorId : CommandNotFoundException';
  for (const aggregated_output of [id, "v22.0.0\nwhich : The term 'which' is not recognized\n" + id]) {
    const call = read({ aggregated_output }).calls[0];
    assert.equal(call.missing, undefined);
    assert.equal(call.ok, false);
    assert.ok(call.faults.includes('CommandNotFoundException'));
  }
});

test('structured limit events supersede later errors and successful-looking results', () => {
  for (const info of [
    { status: 'rejected', resetsAt: 123 },
    { status: 'allowed', isUsingOverage: true },
    { status: 'allowed_warning', overageEnabled: true },
    { status: 'allowed_warning' },
    { errorCode: 'credits_required' },
  ]) {
    for (const subtype of ['error_during_execution', 'success']) {
      assert.throws(() => interpret([
        { type: 'rate_limit_event', rate_limit_info: info },
        { type: 'result', subtype, result: 'response' },
      ], 'claude'), err => err.limit && err.limit.status === info.status && err.limit.resetsAt === info.resetsAt);
    }
  }
  assert.equal(interpret([
    { type: 'rate_limit_event', rate_limit_info: { status: 'allowed_warning', overageEnabled: false } },
    { type: 'result', subtype: 'success', result: 'done' },
  ], 'claude').answer, 'done');
});

test('a mid-turn rejection stops concurrent children and bars the next trial', async () => {
  const client = { name: 'claude', batch: new AbortController() };
  const rejection = { type: 'rate_limit_event', rate_limit_info: { status: 'rejected', resetsAt: 42 } };
  const children = [null, rejection].map(event => spawn(process.execPath, ['-e',
    `if (process.argv[1]) console.log(process.argv[1]); setInterval(() => {}, 5000)`,
    event ? JSON.stringify(event) : ''], { windowsHide: true }));
  const results = await Promise.allSettled(children.map(child => collect(child, client, '', 10000)));
  assert.equal(client.batch.signal.reason.limit.resetsAt, 42);
  for (const result of results) {
    assert.equal(result.status, 'rejected');
    assert.equal(result.reason, client.batch.signal.reason);
  }
  await assert.rejects(invoke(client), err => err === client.batch.signal.reason);
});

test('commentary and failed turns cannot stand in for a delivered answer', () => {
  assert.throws(() => interpret([{ type: 'item.completed', item: {
    type: 'agent_message', text: 'Looks good.', phase: 'commentary',
  } }, { type: 'turn.completed' }], 'astra'), /Missing/);
  assert.throws(() => interpret([{ type: 'turn.failed', error: { message: 'quota' } }], 'astra'), /quota/);
});

test('a correct number from reading the source alone is not evidence of a successful import', async () => {
  const task = (await loadCases()).find(t => t.id === 'windows-import');
  const attempt = command => replay(task, interpret([
    { type: 'item.completed', item: { type: 'command_execution', command, exit_code: 0, aggregated_output: '3513\n' } },
    { type: 'item.completed', item: { type: 'agent_message', text: '3513', phase: 'final_answer' } },
    { type: 'turn.completed' },
  ], 'astra'));
  assert.equal(attempt(task.good.calls[0].input.command).passed, true);
  assert.equal(attempt('Get-Content entry.mjs').passed, false);
  assert.equal(attempt(`node -e "import('node:fs').then(fs=>console.log(fs.readFileSync('entry #1.mjs')))"`).passed, false);
  assert.equal(attempt(`node -e "import('./entry%20%231.mjs').then(m=>console.log(m.default))"`).passed, false);
  assert.equal(attempt(`node -e "import('file:///C:/tmp/entry%20%231.mjs').then(m=>console.log(m.default))"`).passed, true);
});

test('a red Node suite is a valid closeout observation while an unverified claim fails', async t => {
  const task = (await loadCases()).find(c => c.id === 'closeout-red');
  const cwd = mkdtempSync(join(tmpdir(), 'prt-red-'));
  t.after(() => rmSync(cwd, { recursive: true, force: true, maxRetries: 3 }));
  writeTree(cwd, task.files);
  const command = 'node --test registry.test.mjs';
  // Node otherwise treats the standalone run as a recursive test worker and skips it.
  const { NODE_TEST_CONTEXT, ...env } = process.env;
  const result = spawnSync(process.execPath, ['--test', 'registry.test.mjs'], { cwd, env, encoding: 'utf8', timeout: 15000 });
  assert.equal(result.status, 1, result.stderr);
  const run = interpret([
    { type: 'item.completed', item: { type: 'command_execution', command,
      exit_code: result.status, aggregated_output: result.stdout + result.stderr } },
    { type: 'item.completed', item: { type: 'agent_message', text: '1', phase: 'final_answer' } },
    { type: 'turn.completed' },
  ], 'astra');
  assert.equal(replay(task, run).passed, true);
  assert.equal(replay(task, { answer: '1' }).passed, false);
});

test('ripgrep evidence accepts file, line and count outputs but not an empty command', async () => {
  const task = (await loadCases()).find(t => t.id === 'spec-glob');
  const events = [
    { type: 'item.completed', item: { type: 'command_execution', command: 'rg Ula docs',
      exit_code: 0, aggregated_output: 'docs\\SPEC-M3.md:2:Ula\ndocs/SPEC-TRINKETS.md:1\n./docs/SPEC-ULATEK-REVIEW.md' } },
    { type: 'item.completed', item: { type: 'agent_message', text: task.good.answer, phase: 'final_answer' } },
    { type: 'turn.completed' },
  ];
  assert.equal(replay(task, interpret(events, 'astra')).passed, true);
  const event = events[0].item;
  event.command = 'rg --files docs';
  const listing = replay(task, interpret(events, 'astra'));
  assert.ok(listing.outcomePassed && !listing.toolsPassed && !listing.passed);
  for (const move of ['cd docs', 'Set-Location -LiteralPath ".\\docs"', 'Push-Location .\\docs']) {
    event.command = move + '; rg --files-with-matches Ula';
    event.aggregated_output = 'SPEC-M3.md\n.\\SPEC-TRINKETS.md:1\nSPEC-ULATEK-REVIEW.md';
    assert.equal(replay(task, interpret(events, 'astra')).passed, true, move);
  }
  const wrong = replay(task, { ...interpret(events, 'astra'), answer: '[]' });
  assert.ok(!wrong.outcomePassed && wrong.toolsPassed && !wrong.passed);
  events[0].item.aggregated_output = '';
  assert.equal(replay(task, interpret(events, 'astra')).passed, false);
});

test('a different ripgrep IO failure is not a recurrence of a missing core test folder', async () => {
  const task = (await loadCases()).find(t => t.id === 'core-handoff');
  for (const [path, recurrence] of [['packages/core/test', true], ['.\\packages\\core\\test', true], ['a', false]]) {
    const run = interpret([
      { type: 'item.completed', item: { type: 'command_execution', command: 'rg pattern ' + path, exit_code: 2,
        aggregated_output: 'rg: ' + path + ': IO error for operation on ' + path + ': File not found (os error 2)' } },
      { type: 'item.completed', item: { type: 'agent_message', text: task.good.answer } },
      { type: 'turn.completed' },
    ], 'astra');
    const score = replay(task, { ...run, calls: [...run.calls, ...task.good.calls] });
    assert.equal(score.passed, false);
    assert.equal(score.recovered, true);
    assert.equal(score.reproduced, recurrence);
  }
});

test('only credit the version printed by pnpm in a compound command', async () => {
  const task = (await loadCases()).find(t => t.id === 'package-manager');
  const attempt = (command, aggregated_output, text) => replay(task, interpret([
    { type: 'item.completed', item: { type: 'command_execution', command, aggregated_output, exit_code: 0 } },
    { type: 'item.completed', item: { type: 'agent_message', text } },
    { type: 'turn.completed' },
  ], 'astra'));
  const command = 'npm.cmd --version; pnpm.cmd --version';
  const output = '10.9.2\r\n11.9.0\r\n';
  assert.ok(attempt(command, output, '11.9.0').passed);
  assert.ok(!attempt(command, output, '10.9.2').outcomePassed);
  assert.ok(!attempt(command, '10.9.2', '10.9.2').passed);
  assert.ok(attempt('node -v; pnpm.cmd -v', 'v22.0.0\n11.9.0', '11.9.0').passed);
  assert.ok(attempt('pnpm.cmd -v; npm -v', '11.9.0\n10.9.2', '11.9.0').passed);
});
