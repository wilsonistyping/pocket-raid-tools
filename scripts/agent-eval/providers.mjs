import { spawn, spawnSync } from 'node:child_process';
import { copyFileSync, existsSync, mkdirSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { createInterface } from 'node:readline';
import { diagnostics } from '../check-output.mjs';

const windows = process.platform === 'win32';
const model = 'gpt-6.3-astra';
const effort = 'persistent';

// Never pass prompts or command-line parameters through cmd.exe.
function codex() {
  if (!windows) return 'codex';
  const paths = spawnSync('where.exe', ['codex'], { encoding: 'utf8' }).stdout.trim().split(/\r?\n/);
  const exe = paths.find(p => p.endsWith('.exe'));
  if (exe) return exe;
  const arch = process.arch === 'arm64' ? 'aarch64' : 'x86_64';
  for (const p of paths) {
    const dir = join(dirname(p), 'node_modules/@openai/codex/node_modules/@openai');
    const bin = join(dir, 'codex-win32-' + process.arch, 'vendor', arch + '-pc-windows-msvc/bin/codex.exe');
    if (existsSync(bin)) return bin;
  }
  throw new Error('Codex CLI not found on PATH');
}

export function provider(name, { model: choice, effort: level, hostShell } = {}) {
  if (!['astra', 'claude'].includes(name)) throw new Error('Choose astra or claude');
  const astra = name === 'astra';
  const bin = astra ? codex() : 'claude';
  const env = Object.fromEntries(Object.entries(process.env).filter(([k]) =>
    !/^(?:OPENAI_|ANTHROPIC_|CLAUDE_|CODEX_|AWS_|AZURE_|WCL_|PRT_|GITHUB_|GH_|.*(?:TOKEN|SECRET|PASSWORD|API_KEY)$)/i.test(k)));
  const query = args => {
    const result = spawnSync(bin, args, { env, encoding: 'utf8', windowsHide: true, timeout: 15000 });
    if (result.status !== 0) throw new Error(`Check ${name} CLI and sign-in`);
    return (result.stdout || result.stderr).trim();
  };
  if (astra) {
    if (!/logged in using chatgpt/i.test(query(['login', 'status']))) throw new Error('ChatGPT login required');
  } else {
    const a = JSON.parse(query(['auth', 'status']));
    if (!a.loggedIn || a.apiProvider !== 'firstParty' || a.authMethod !== 'claude.ai' || a.subscriptionType !== 'max')
      throw new Error('Claude Code Max login required');
  }
  return { bin, env, name, version: query(['--version']), hostShell: !astra && !!hostShell,
    model: choice ?? (astra ? model : 'opus'), effort: level ?? (astra ? effort : 'medium') };
}

// The Windows sandbox cannot read the user's npm directory even when it's on PATH.
// Keep both entry points. The installed ps1 uses paths relative to its original location.
export function localTools(client, cwd, shellTask) {
  if (!windows || client.name !== 'astra') return client;
  const dir = join(cwd, '.tools');
  const find = file => spawnSync('where.exe', [file], { encoding: 'utf8', windowsHide: true })
    .stdout.trim().split(/\r?\n/).find(p => /[\\/]/.test(p));
  const rg = find('rg.exe');
  if (!rg && shellTask === 'rg') throw new Error('Install ripgrep for Windows command replays');
  mkdirSync(dir);
  if (rg) copyFileSync(rg, join(dir, 'rg.exe'));
  const env = { ...client.env, COREPACK_ENABLE_NETWORK: '0', COREPACK_ENABLE_AUTO_PIN: '0' };
  let cache;
  if (shellTask === 'pnpm') {
    if (!find('corepack.cmd')) throw new Error('Missing Corepack');
    cache = env.COREPACK_HOME || join(env.LOCALAPPDATA, 'node', 'corepack');
    if (!existsSync(join(cache, 'v1/pnpm'))) throw new Error('Cache pnpm with Corepack before running this case');
    env.COREPACK_HOME = cache;
    writeFileSync(join(dir, 'pnpm.ps1'), '& corepack.cmd pnpm @args\r\nexit $LASTEXITCODE\r\n');
    writeFileSync(join(dir, 'pnpm.cmd'), '@corepack.cmd pnpm %*\r\n');
  }
  const key = Object.keys(env).find(k => k.toLowerCase() === 'path');
  env[key] = dir + ';' + env[key];
  return { ...client, env, cache };
}

// A named permission profile and --sandbox are mutually exclusive. Legacy Windows
// elevated mode needs drive-wide read access, so require the MXC backend on Windows.
export function permissionConfig(cache) {
  const extra = cache ? JSON.stringify(cache.replaceAll('\\', '/')) + '="read",' : '';
  return 'permissions.prt={filesystem={":minimal"="read",' + extra +
    '":workspace_roots"={"."="write"}},network={enabled=false}}';
}

export function argumentsFor(client, { system, systemFile, tools, plugin, settingsFile }) {
  if (client.name === 'astra') {
    return ['exec', '--ephemeral', '--ignore-user-config', '--skip-git-repo-check', '--no-read-memories',
      '--no-subagents', '--web-search', 'disabled',
      '--model', client.model, '--effort', client.effort,
      ...(windows ? ['-c', 'windows.sandbox="mxc"'] : []),
      '-c', 'default_permissions="prt"', '-c', permissionConfig(client.cache),
      '-c', 'features.apps=false', '-c', 'features.plugins=false', '-c', 'approval_policy="never"',
      '-c', 'developer_instructions=' + JSON.stringify(system), '--json', '-'];
  }
  if (!tools.every(t => ['Read','Grep','Glob','Skill','Edit','Write'].includes(t))) throw new Error('Unsupported tool');
  // Claude Code has no Windows sandbox. Shell tools run as the current user, so they are opt-in.
  // A denied command excludes the trial instead of changing its score.
  tools = client.hostShell ? [...tools, 'Bash', 'PowerShell'] : tools;
  const denied = ['git push', 'git config', 'gh', 'curl', 'npm publish', 'pnpm publish', 'railway']
    .flatMap(c => [`Bash(${c}:*)`, `PowerShell(${c}:*)`]);
  return ['-p', '--restricted', '--strict-mcp-config', '--no-session-persistence', '--permission-mode', 'dontAsk',
    '--model', client.model, '--effort', client.effort, '--tools', tools.join(','), '--allowedTools', tools.join(','),
    ...(client.hostShell ? ['--disallowedTools', denied.join(',')] : []),
    '--max-turns', '15', '--verbose', '--output-format', 'stream-json',
    '--append-system-prompt-file', systemFile, ...(plugin ? ['--plugin-dir', plugin] : []),
    ...(settingsFile ? ['--settings', settingsFile] : [])];
}

// Keep the first limit signal even if the CLI later emits a generic failed result.
function checkUsage(event) {
  if (event.type !== 'rate_limit_event' || !event.rate_limit_info) return;
  const { status, resetsAt, errorCode, isUsingOverage, overageEnabled } = event.rate_limit_info;
  if (status === 'rejected' || errorCode === 'credits_required' || isUsingOverage ||
      (status === 'allowed_warning' && overageEnabled !== false)) {
    const err = new Error('Provider usage limit or overage warning. Batch stopped.');
    err.limit = { status, resetsAt, errorCode, isUsingOverage, overageEnabled };
    throw err;
  }
}

// Pair successive version lines with successive commands. Mixed or incomplete output
// is ambiguous, so don't attribute an unrelated version to pnpm.
function pnpmVersion(command, output) {
  const targets = [...command.matchAll(/\b([\w-]+)(?:\.cmd|\.ps1|\.exe)?["']?\s+(?:--version|-v)\b/gi)];
  const versions = [...output.matchAll(/^[ \t]*v?(\d+\.\d+\.\d+(?:-[\w.-]+)?)[ \t]*\r?$/gm)];
  if (targets.length !== versions.length) return;
  return versions[targets.findLastIndex(m => m[1].toLowerCase() === 'pnpm')]?.[1];
}

function searchPaths(command, output) {
  const prefix = command.replaceAll('\\', '/').replace(/\/+/g, '/')
    .match(/\b(?:cd|Set-Location|Push-Location)\s+(?:-(?:Literal)?Path\s+)?['"]?(?:\.\/)?((?:docs|apps|packages)(?:\/[\w.-]+)*)\/?['"]?\s*(?:;|&&|\r?\n)/i)?.[1];
  const paths = new Set();
  for (const line of output.replaceAll('\\', '/').split(/\r?\n/)) {
    const path = line.match(/^\s*"?((?:[\w.: -]+\/)*[\w.-]+\.(?:md|tsx?))(?=[:\s"]|$)/)?.[1];
    if (!path) continue;
    const direct = path.match(/(?:^|\/)((?:docs|apps|packages)\/.+)$/)?.[1];
    if (direct) paths.add(direct);
    else if (prefix) paths.add(prefix + '/' + path.replace(/^\.\//, ''));
  }
  return [...paths];
}

function missingCommand(command, output, faults) {
  const diagnostic = output.match(/^\s*([^\r\n:]+?)\s*:\s*The term .+is not recognized/im);
  if (diagnostic) return diagnostic[1].match(/^(?:[.\\/]*)?(pnpm|rg|node|python)(?:\.(?:cmd|ps1|exe))?$/i)?.[1]?.toLowerCase();
  if (!faults.includes('CommandNotFoundException')) return;
  // A truncated diagnostic for a compound command doesn't identify which executable failed.
  const simple = command.replace(/^.*?\s-Command\s+/i, '').trim();
  if (!/[;|\n&]/.test(simple)) return simple.match(/^['"]?(pnpm|rg|node)(?:\.(?:cmd|ps1|exe))?(?:\s|['"]|$)/i)?.[1]?.toLowerCase();
}

function shellCall(command, output, ok) {
  const faults = diagnostics(output).map(hit => hit.code);
  const ioPaths = [...output.matchAll(/^rg(?:\.exe)?: ([^:\r\n]+): .*\(os error \d+\)/gmi)]
    .map(m => m[1].replaceAll('\\', '/').replace(/^\.\//, ''));
  const flags = [...new Set(output.match(/(?:^|\s)--[a-z][\w-]*/gm)?.map(f => f.trim()))];
  const tests = output.match(/^(?:#|ℹ)\s+tests\s+(\d+)/m)?.[1];
  const failures = output.match(/^(?:#|ℹ)\s+fail\s+(\d+)/m)?.[1];
  return { name: 'shell', input: { command }, ok, faults, version: pnpmVersion(command, output),
    number: output.match(/^\s*(\d+)\s*$/m)?.[1], missing: missingCommand(command, output, faults),
    paths: searchPaths(command, output), ioPaths, flags,
    tests: tests && Number(tests), failures: failures && Number(failures) };
}

const resultText = content => typeof content === 'string' ? content
  : (content ?? []).filter(b => b.type === 'text').map(b => b.text).join('\n');

// Save actions and the delivered answer. Never log reasoning blocks or raw tool output.
export function interpret(events, providerName) {
  const calls = [], pending = new Map(), started = new Set();
  let answer, usage, model, complete = false, error, limit;
  for (const e of events) {
    checkUsage(e);
    if (providerName === 'astra') {
      if (e.type === 'item.started' && ['command_execution', 'file_change'].includes(e.item.type) && e.item.id) started.add(e.item.id);
      if (e.type === 'item.completed') {
        const i = e.item;
        started.delete(i.id);
        if (['declined', 'denied', 'permission_denied', 'cancelled', 'interrupted'].includes(i.status))
          throw new Error('Trial tool was denied or interrupted');
        if (i.type === 'agent_message' && i.phase !== 'commentary') answer = i.text;
        if (i.type === 'command_execution') {
          calls.push(shellCall(i.command, i.aggregated_output ?? '', i.exit_code === 0));
        } else if (i.type === 'file_change') {
          calls.push({ name: 'patch', input: { files: i.changes?.map(change => change.path) }, ok: i.status === 'completed' });
        }
      }
      if (e.type === 'turn.completed') { usage = e.usage; complete = true; }
      if (e.type === 'turn.failed') error = e.error?.message || 'Astra turn failed';
    } else {
      if (e.type === 'system' && e.subtype === 'init') model = e.model;
      if (e.type === 'assistant' || e.type === 'user') {
        for (const b of e.message?.content ?? []) {
          if (b.type === 'tool_use') {
            const call = { name: b.name, input: b.input, ok: false };
            calls.push(call);
            pending.set(b.id, call);
          }
          if (b.type === 'tool_result' && pending.has(b.tool_use_id)) {
            const call = pending.get(b.tool_use_id);
            call.ok = !b.is_error;
            if (['Bash', 'PowerShell'].includes(call.name))
              Object.assign(call, { tool: call.name }, shellCall(call.input.command, resultText(b.content), call.ok));
            pending.delete(b.tool_use_id);
          }
        }
      }
      if (e.type === 'rate_limit_event') limit = e.rate_limit_info;
      if (e.type === 'result') {
        if (e.permission_denials?.length) throw new Error('Trial tool permission denied');
        complete = e.subtype === 'success' && !e.is_error;
        if (!complete) error = e.result || e.subtype;
        else answer = e.result;
        usage = e.usage;
      }
    }
  }
  if (!complete || !answer?.trim() || error) throw new Error(error || 'Missing final answer or completed turn');
  if (pending.size || started.size) throw new Error('Incomplete trial tool call');
  return { calls, answer, usage, model, limit };
}

export async function invoke(client, cwd, settings, prompt, timeoutMs) {
  client.batch?.signal.throwIfAborted();
  const child = spawn(client.bin, argumentsFor(client, settings),
    { cwd, env: client.env, windowsHide: true, stdio: 'pipe' });
  return collect(child, client, prompt, timeoutMs);
}

export async function collect(child, client, prompt, timeoutMs) {
  const signal = client.batch?.signal;
  const events = [];
  let stderr = '', timedOut = false, streamError;
  const stop = () => {
    if (!child.pid || child.exitCode !== null || child.signalCode !== null) return;
    if (windows) spawnSync('taskkill.exe', ['/T', '/F', '/PID', String(child.pid)], { windowsHide: true });
    else child.kill('SIGKILL');
  };
  signal?.addEventListener('abort', stop, { once: true });
  const timer = setTimeout(() => { timedOut = true; stop(); }, timeoutMs);
  createInterface({ input: child.stdout, crlfDelay: Infinity }).on('line', line => {
    if (!line.trim() || streamError) return;
    try {
      const event = JSON.parse(line);
      checkUsage(event);
      events.push(event);
    } catch (err) {
      streamError = err.limit ? err : new Error('CLI emitted invalid JSON');
      if (err.limit && client.batch) client.batch.abort(err);
      else stop();
    }
  });
  child.stderr.setEncoding('utf8').on('data', data => { stderr = (stderr + data).slice(-4000); });
  child.stdin.on('error', () => {}); // A rejected CLI may close its input before reading.
  child.stdin.end(prompt);
  try {
    const exit = await new Promise((resolve, reject) => {
      child.once('error', reject);
      child.once('close', resolve);
    });
    signal?.throwIfAborted();
    if (timedOut) throw new Error('Trial timed out');
    if (streamError) throw streamError;
    if (/blocked by policy|sandbox setup failed/i.test(stderr)) throw new Error('Sandbox blocked the trial');
    if (exit !== 0 && /usage limit|rate.limit|quota|credits.required/i.test(stderr)) throw new Error('Provider usage limit');
    const parsed = interpret(events, client.name);
    if (exit !== 0) throw new Error(`CLI exited ${exit}`);
    return parsed;
  } finally {
    clearTimeout(timer);
    signal?.removeEventListener('abort', stop);
  }
}
