import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { readFileSync, readdirSync, mkdirSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

export const lab = dirname(fileURLToPath(import.meta.url));
export const root = resolve(lab, '../..');
export const hash = value => createHash('sha256').update(JSON.stringify(value)).digest('hex');
export const text = file => readFileSync(file, 'utf8').replaceAll('\r\n', '\n');

export function parseFile(value) {
  try { return JSON.parse(value); }
  catch { return undefined; }
}

// A reply can fence its JSON or follow it with a note. Formatting isn't what these cases measure,
// but two different JSON blocks don't count as one answer. Files must parse as they are.
export function json(answer) {
  const blocks = [...answer.matchAll(/^```(?:json)?[ \t]*\n([\s\S]*?)\n```[ \t]*$/gim)];
  if (blocks.length) return blocks.length === 1 ? parseFile(blocks[0][1]) : undefined;
  const plain = answer.trim().replace(/^`([^`]+)`$/, '$1');
  return parseFile(plain) ?? parseFile(plain.split(/\n\s*\n/)[0]);
}

export const plain = answer => answer.trim().replace(/^(\*\*|`)([^`*]+)\1$/, '$2');

// Only match executable positions. Searching source for the words "pnpm test" is a read.
// These are the common recorded PowerShell forms, not a parser for arbitrary scripts.
export function commands(calls) {
  return calls.filter(c => c.name === 'shell').flatMap(c =>
    c.input.command.replace(/^.*?\s-Command\s+/i, '').split(/[;\n|&{}]/)
      .map(s => s.trim().replace(/^['"]|['"]$/g, '').replace(/^(?:if|while)\s*\(\s*/i, '')));
}

export function relative(file) {
  if (!file || /[\\:\0]/.test(file) || file.split('/').some(p => !p || p === '.' || p === '..' || p === '.git')) {
    throw new Error(`Expected a relative fixture path, got ${file}`);
  }
  return file;
}

const blobs = new Map();
export function fromGit(ref, file) {
  if (!/^[0-9a-f]{7,40}$/.test(ref)) throw new Error('Pin fixtures to a commit hash');
  const spec = ref + ':' + relative(file);
  if (!blobs.has(spec)) {
    try {
      blobs.set(spec, execFileSync('git', ['show', spec], {
        cwd: root, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'],
      }).replaceAll('\r\n', '\n'));
    } catch (cause) {
      throw new Error(`Missing ${spec}. Use a checkout with the project history.`, { cause });
    }
  }
  return blobs.get(spec);
}

export function materialize(files) {
  return Object.fromEntries(Object.entries(files).map(([path, v]) =>
    [relative(path), typeof v === 'string' ? v : fromGit(v.ref, v.path ?? path)]));
}

export function describeCase(task) {
  const { id, prompt, source, split } = task;
  const inputs = [prompt, materialize(task.files)];
  return { id, prompt, source, split, inputs: hash(inputs),
    fingerprint: hash([task.definition, ...inputs, task.bad, task.good]) };
}

export function writeTree(dir, files) {
  for (const [name, content] of Object.entries(files)) {
    const file = join(dir, relative(name));
    mkdirSync(dirname(file), { recursive: true });
    writeFileSync(file, content, { flag: 'wx' });
  }
}

export function readTree(dir, prefix = '') {
  const files = {};
  for (const entry of readdirSync(join(dir, prefix), { withFileTypes: true })) {
    const name = prefix + entry.name;
    if (entry.isDirectory()) Object.assign(files, readTree(dir, name + '/'));
    else if (entry.isFile()) files[name] = name.endsWith('.exe')
      ? createHash('sha256').update(readFileSync(join(dir, name))).digest('hex') : text(join(dir, name));
    else throw new Error('Unexpected link or device in fixture');
  }
  return files;
}

export function grade(task, before, after, { calls = [], answer = '' } = {}) {
  const changed = [...new Set([...Object.keys(before), ...Object.keys(after)])]
    .filter(k => before[k] !== after[k]).sort();
  const read = path => Object.hasOwn(after, path) ? after[path] : undefined;
  const context = { read, original: path => before[path], changed, answer, calls };
  const outcomes = task.grade(context);
  const actions = task.actions?.(context) ?? {};
  const checks = { ...outcomes, ...actions };
  if (!outcomes || !Object.keys(outcomes).length || Object.values(checks).some(x => typeof x !== 'boolean') ||
      Object.keys(actions).some(key => Object.hasOwn(outcomes, key))) {
    throw new Error(`${task.id} requires a nonempty set of boolean checks`);
  }
  const failed = Object.keys(checks).filter(k => !checks[k]);
  const reproduced = task.symptom(context);
  if (typeof reproduced !== 'boolean' || (reproduced && !failed.length)) {
    throw new Error(`Invalid failure signature in ${task.id}`);
  }
  if (task.processCheck && !Object.hasOwn(checks, task.processCheck)) throw new Error('Unknown process check');
  const recovered = failed.length === 1 && failed[0] === task.processCheck;
  const outcomePassed = Object.values(outcomes).every(Boolean);
  const toolsPassed = Object.keys(actions).length ? Object.values(actions).every(Boolean) : null;
  return { passed: !failed.length, outcomePassed, toolsPassed, reproduced, recovered, checks, failed, changed };
}

export function replay(task, example) {
  const before = materialize(task.files);
  return grade(task, before, { ...before, ...materialize(example.files ?? {}) }, example);
}

export async function loadCases() {
  const cases = [];
  for (const file of readdirSync(join(lab, 'cases')).filter(f => f.endsWith('.mjs')).sort()) {
    const { default: group } = await import('./cases/' + file);
    for (const task of group) {
      if (!/^[a-z][a-z0-9-]+$/.test(task.id) || cases.some(x => x.id === task.id) ||
          !task.source || !task.prompt || !['dev', 'holdout'].includes(task.split) ||
          !task.bad || !task.good || !task.files || typeof task.grade !== 'function' ||
          typeof task.symptom !== 'function') {
        throw new Error(`Invalid or duplicate case in ${file}: ${task.id}`);
      }
      cases.push({ ...task, definition: hash(text(join(lab, 'cases', file))) });
    }
  }
  if (!cases.length) throw new Error('No cases found');
  return cases;
}
