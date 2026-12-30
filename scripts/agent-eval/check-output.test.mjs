import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { diagnostics } from '../check-output.mjs';
import { fileURLToPath } from 'node:url';

function scan(input) {
  const script = fileURLToPath(new URL('../check-output.mjs', import.meta.url));
  return spawnSync(process.execPath, [script], { input, encoding: 'utf8' });
}

test('reports the masked failure without printing paths, source text or command arguments', () => {
  const msg = 'rg: private: The filename, directory name, or volume label syntax is incorrect. (os error 123)\nDone';
  const result = scan(msg);
  assert.equal(result.status, 1);
  assert.equal(result.stdout.trim(), '1  rg-invalid-path');
  assert.equal(result.stderr, '');
});

test('recognizes wrapped PowerShell and UTF-16 output', () => {
  const msg = '\uFEFFpnpm : File C:\\private\\pnpm.ps1 cannot be\r\nloaded because running scripts is disabled\r\n11.9.0';
  const result = scan(Buffer.from(msg, 'utf16le'));
  assert.equal(result.status, 1);
  assert.equal(result.stdout.trim(), '1  pnpm-policy');
});

test('handles compiler errors and colored test output', () => {
  assert.deepEqual(diagnostics('src/api.ts(10,3): error TS2339: unknown\n\u001b[31m Test Files  1 failed | 2 passed\u001b[0m'), [
    { line: 1, code: 'typescript' }, { line: 2, code: 'vitest' },
  ]);
});

test('distinguishes a failed pnpm workspace suite from a search through earlier logs', () => {
  const log = [
    'apps/server test:  Test Files  1 failed | 39 passed (40)',
    'apps/web test:        Tests  1 failed | 147 passed (148)',
    'apps/web test:  Test Files  19 passed (19)',
    'apps/web test:       Tests  148 passed (148)',
    'old.log:44:apps/web test:  Test Files  1 failed | 18 passed (19)',
    'data/back.txt:34:      Tests  1 failed (1)',
    'Tests  0 failed',
    'apps/web test:vm: No test files found, exiting with code 1',
  ].join('\n');
  assert.deepEqual(diagnostics(log), [
    { line: 1, code: 'vitest' }, { line: 2, code: 'vitest' }, { line: 8, code: 'vitest-empty' },
  ]);
});

test('recognizes the errors Git Bash prints and ignores prose about them', () => {
  assert.deepEqual(diagnostics([
    "/usr/bin/bash: eval: line 1: unexpected EOF while looking for matching `''",
    'bash: line 3: rgx: command not found',
    'The guide says bash prints command not found',
    'cat: comments.md: No such file or directory',
    "sed: can't read docs/a.md: No such file or directory",
    "ls: cannot access 'comments.md': No such file or directory",
  ].join('\n')).map(d => d.code), ['bash-syntax', 'bash-command', 'missing-file', 'missing-file']);
});

test('ignores a mention of an error code, a passing test title and a zero-match search', () => {
  const result = scan('See MissingArgument and PathNotFound in the docs\n✓ handles missing file (os error 123)\n0 matches\nTests  3 passed\n+ FullyQualifiedErrorId : NativeCommandError');
  assert.equal(result.status, 0);
  assert.equal(result.stdout, '');
  assert.equal(scan('').status, 2);
});

test('distinguishes failed expansion from failed quoting', () => {
  const code = id => '\n    + FullyQualifiedErrorId : ' + id;
  assert.deepEqual(diagnostics(code('MissingArgument') + code('TerminatorExpectedAtEndOfString')), [
    { line: 2, code: 'MissingArgument' }, { line: 3, code: 'TerminatorExpectedAtEndOfString' },
  ]);
});

test('does not certify missing runners, broken text output or an empty suite', () => {
  const log = [
    "ModuleNotFoundError: No module named 'playwright'",
    "UnicodeEncodeError: 'charmap' codec can't encode character",
    "Error: Cannot find module 'playwright'",
    'No test files found, exiting with code 1',
    '    + FullyQualifiedErrorId : CannotConvertArgument',
    '    + FullyQualifiedErrorId : NamedParameterNotFound,Microsoft.PowerShell.Commands.GetContentCommand',
    'No test files found, exiting with code 0',
    'All done',
  ];
  assert.deepEqual(diagnostics(log.join('\n')).map(d => d.code), [
    'python-import', 'python-encoding', 'MODULE_NOT_FOUND', 'vitest-empty', 'CannotConvertArgument', 'NamedParameterNotFound',
  ]);
});

test('parser failures in either PowerShell format and interleaved rg output', () => {
  const log = [
    '    + CategoryInfo          : ParserError: (:) [], ParentContainsErrorRecordException',
    '    + FullyQualifiedErrorId : EmptyPipeElement',
    'ParserError: ', 'Line |', '   1 |  rg pattern path',
    'rg: docs/*.md: Invalid path (os error 123)docs/SPEC.md:15:matched',
    '    + CategoryInfo          : NotSpecified: (message:String) [], RemoteException',
    '    + FullyQualifiedErrorId : NativeCommandError',
    'ParserError: an error name in a test description',
    'rg: docs/*.md: Invalid path (os error 123docs/SPEC.md:15:matched',
    'rg: docs/other: unrelated (os error 1234)',
  ];
  assert.deepEqual(diagnostics(log.join('\n')), [
    { line: 2, code: 'powershell-parser' }, { line: 3, code: 'powershell-parser' },
    { line: 6, code: 'rg-invalid-path' },
    { line: 10, code: 'rg-invalid-path' }, { line: 11, code: 'rg-io' },
  ]);
});
