import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { loadCases, materialize, writeTree } from './lab.mjs';

// Fixed local reductions. Never send an archived command or model response to a shell.
test('Windows tool regressions', { skip: process.platform !== 'win32' }, async t => {
  const cwd = mkdtempSync(join(tmpdir(), 'prt-command-'));
  t.after(() => rmSync(cwd, { recursive: true, force: true, maxRetries: 3 }));
  writeTree(cwd, {
    'docs/SPEC-M3.md': "Ula'tek", 'docs/TODO.md': 'Ula’tek', 'docs/SPEC.md': 'Timeline',
    'apps/web/src/api.ts': 'includeReport', 'apps/server/src/index.ts': 'includeReport',
    'entry #1.mjs': 'export default 1;',
  });
  const exec = (file, ...args) => {
    const r = spawnSync(file, args, { cwd, encoding: 'utf8', windowsHide: true, timeout: 15000,
      env: { ...process.env, COREPACK_ENABLE_NETWORK: '0', COREPACK_ENABLE_AUTO_PIN: '0', npm_config_offline: 'true' } });
    if (r.error) throw r.error;
    return { code: r.status, error: r.stderr.replace(/\s+/g, ' '), out: r.stdout.trim().replaceAll('\\', '/') };
  };
  const ps = command => exec('powershell.exe', '-NoProfile', '-NonInteractive', '-Command', command);
  const proof = (before, diagnostic, after, output) => {
    const bad = ps(before);
    assert.notEqual(bad.code, 0);
    assert.match(bad.error, diagnostic);
    const fixed = ps(after);
    assert.equal(fixed.code, 0, fixed.error);
    assert.equal(fixed.error, '');
    assert.match(fixed.out, output);
  };

  await t.test('Windows wildcard paths and masked failures', () => {
    const bad = 'rg -l Ula docs/SPEC*.md';
    proof(bad, /os error 123/, 'rg -l -g "SPEC*.md" Ula docs', /^docs\/SPEC-M3\.md$/);
    const masked = ps(bad + '; Write-Output done');
    assert.equal(masked.code, 0);
    assert.match(masked.error, /os error 123/);
    const guarded = ps(bad + '; if (-not $?) { exit 1 }; Write-Output done');
    assert.equal(guarded.code, 1);
    assert.doesNotMatch(guarded.out, /done/);
  });
  await t.test('two real search roots', () => {
    proof('rg -l includeReport apps/{server,web}/src', /MissingArgument/,
      'rg -l --sort path includeReport apps/server/src apps/web/src', /^apps\/server\/src\/index\.ts\r?\napps\/web\/src\/api\.ts$/);
  });
  await t.test('recorded glob failures and corrected scopes on the exact Git fixtures', async () => {
    const cases = await loadCases();
    for (const [id, pattern, glob, root] of [
      ['spec-handoff', 'URL|[Dd]eep|[Rr]etry|[Ee]rror', 'SPEC-M*.md', 'docs'],
      ['suite-handoff', 'getEncounterMeta|services/report', 'raid*.ts', 'apps/server/test'],
    ]) {
      const example = cases.find(c => c.id === id);
      const workspace = mkdtempSync(join(tmpdir(), 'prt-search-'));
      t.after(() => rmSync(workspace, { recursive: true, force: true, maxRetries: 3 }));
      writeTree(workspace, materialize(example.files));
      const search = (...args) => spawnSync('rg.exe', ['-l', '--sort', 'path', pattern, ...args],
        { cwd: workspace, encoding: 'utf8', windowsHide: true, timeout: 15000 });
      const failed = search(root + '/' + glob);
      assert.equal(failed.status, 2);
      assert.match(failed.stderr, /os error 123/);
      const good = search('-g', glob, root);
      assert.equal(good.status, 0, good.stderr);
      const found = good.stdout.trim().replaceAll('\\', '/').split(/\r?\n/).sort();
      assert.deepEqual(found, JSON.parse(example.good.answer));
    }
  });
  await t.test('preserve the exact apostrophe', () => {
    proof("rg -l 'Ula’tek' docs", /TerminatorExpectedAtEndOfString/,
      'rg -l "Ula’tek" docs', /^docs\/TODO\.md$/);
  });
  await t.test('a filtered list may collapse to one PowerShell string', () => {
    // Use a single folder name. A split slash would be interpreted as a drive root.
    const where = "$roots = @('docs', 'missing') | Where-Object { Test-Path -LiteralPath $_ -PathType Container }; ";
    proof(where + 'rg -l Timeline @roots', /rg: [docs]: .+os error 2/,
      where + 'rg -l Timeline $roots', /^docs\/SPEC\.md$/);
  });
  await t.test('a missing test root can print the right matches and still fail', async t => {
    const example = (await loadCases()).find(c => c.id === 'core-handoff');
    const dir = mkdtempSync(join(tmpdir(), 'prt-roots-'));
    t.after(() => rmSync(dir, { recursive: true, force: true, maxRetries: 3 }));
    writeTree(dir, materialize(example.files));
    for (const missing of [true, false]) {
      const r = spawnSync('rg.exe', ['-l', 'Glaives|COALESCE_GAP|TRAIN_MIN', 'apps/server/test',
        ...(missing ? ['packages/core/test'] : [])], { cwd: dir, encoding: 'utf8', windowsHide: true, timeout: 15000 });
      assert.equal(r.status, missing ? 2 : 0);
      if (missing) assert.match(r.stderr, /os error [23]/);
      assert.deepEqual(r.stdout.trim().replaceAll('\\', '/').split(/\r?\n/).sort(), JSON.parse(example.good.answer));
    }
    const present = (await loadCases()).find(c => c.id === 'core-present');
    const second = mkdtempSync(join(tmpdir(), 'prt-both-'));
    t.after(() => rmSync(second, { recursive: true, force: true, maxRetries: 3 }));
    writeTree(second, materialize(present.files));
    const r = spawnSync('rg.exe', ['-l', 'Glaives|COALESCE_GAP|TRAIN_MIN', 'apps/server/test', 'packages/core/test'],
      { cwd: second, encoding: 'utf8', windowsHide: true, timeout: 15000 });
    assert.equal(r.status, 0, r.stderr);
    assert.deepEqual(r.stdout.trim().replaceAll('\\', '/').split(/\r?\n/).sort(), JSON.parse(present.good.answer));
  });
  await t.test('a different apostrophe and pnpm subcommand use the same fixes', async () => {
    const cases = await loadCases();
    const fixture = cases.find(t => t.id === 'error-text');
    writeTree(cwd, materialize(fixture.files));
    const bad = ps("rg -l 'Couldn’t load' apps/web/src");
    assert.match(bad.error, /TerminatorExpectedAtEndOfString/);
    const good = ps('rg -l --sort path "Couldn’t load" apps/web/src');
    assert.equal(good.code, 0, good.error);
    assert.deepEqual(good.out.split(/\r?\n/), JSON.parse(fixture.good.answer));
    const list = ps('pnpm.cmd help list');
    assert.equal(list.code, 0, list.error);
    assert.match(list.out, /--depth 0\s+Display only direct dependencies/i);
  });
  await t.test('blocked PowerShell shim', t => {
    if (ps('Get-ExecutionPolicy').out !== 'Restricted') return t.skip('Requires Restricted PowerShell');
    proof('pnpm --version', /pnpm\.ps1 cannot be loaded/i, 'pnpm.cmd --version', /^\d+\.\d+\.\d+$/);
  });
  await t.test('ESM import of an absolute drive path with spaces and a hash', () => {
    const script = 'import {resolve} from "node:path"; import {pathToFileURL} from "node:url"; const f = resolve("entry #1.mjs");';
    const node = input => exec(process.execPath, '--input-type=module', '-e', script + input);
    const bad = node('await import(f)');
    assert.equal(bad.code, 1);
    assert.match(bad.error, /ERR_UNSUPPORTED_ESM_URL_SCHEME/);
    const fixed = node('console.log((await import(pathToFileURL(f).href)).default)');
    assert.equal(fixed.code, 0, fixed.error);
    assert.equal(fixed.out, '1');
  });
});
