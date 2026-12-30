import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { stripVTControlCharacters } from 'node:util';

// Check for diagnostics even when the shell returned the exit status of a later command.
// A clean scan says nothing about how many tests ran or whether the intended files matched.
export function diagnostics(log) {
  const lines = stripVTControlCharacters(log).split(/\r?\n/);
  const found = [];
  for (const [index, line] of lines.entries()) {
    const emit = code => found.push({ line: index + 1, code });
    const id = /^\s*\+\s*FullyQualifiedErrorId\s*:\s*([\w.]+)/i.exec(line)?.[1];
    const summary = line.replace(/^\s*(?:apps|packages)[\\/][\w.-]+ test(?::[\w-]+)*:\s*/i, '');
    // Windows PowerShell also labels benign writes to stderr NativeCommandError.
    if (id && /^(MissingArgument|TerminatorExpectedAtEndOfString|PathNotFound|CommandNotFoundException|AmbiguousParameter|UnexpectedToken|MissingExpressionAfterToken|ParameterBindingFailed|CannotConvertArgument|NamedParameterNotFound)$/.test(id)) emit(id);
    else if (id && lines.slice(Math.max(0, index - 3), index).some(s => /^\s*\+\s*CategoryInfo\s*:\s*ParserError\b/i.test(s))) emit('powershell-parser');
    else if (/^ParserError:\s*$/.test(line) && /^Line\s+\|/.test(lines[index + 1] ?? '')) emit('powershell-parser');
    // A combined capture can interleave the next stdout line immediately after the diagnostic.
    else if (/^rg(?:\.exe)?: .+\(os error 123(?!\d)/i.test(line)) emit('rg-invalid-path');
    else if (/^rg(?:\.exe)?: .+\(os error [0-9]+\)/i.test(line)) emit('rg-io');
    else if (/^pnpm\s*:\s*File\s/i.test(line) &&
      /pnpm\.ps1 cannot be loaded/i.test(lines.slice(index, index + 4).join(' ').replace(/\s+/g, ' '))) emit('pnpm-policy');
    else if (/^.+\(\d+,\d+\): error TS\d+:/.test(line)) emit('typescript');
    else if (/^\s*No test files found, exiting with code [1-9]/i.test(summary)) emit('vitest-empty');
    else if (/^\s*(?:Test Files|Tests)\s+[1-9]\d* failed\b/i.test(summary)) emit('vitest');
    // ls is left out. Listing a path to see whether it exists is a normal check.
    else if (/^(?:cat|cut|grep|head|sed|tail|wc): .*No such file or directory\s*$/.test(line)) emit('missing-file');
    else if (/^(?:\/usr\/bin\/)?bash: .*(?:unexpected EOF|syntax error)/i.test(line)) emit('bash-syntax');
    else if (/^(?:\/usr\/bin\/)?bash: .*: command not found\s*$/i.test(line)) emit('bash-command');
    else if (/^ModuleNotFoundError: No module named /.test(line)) emit('python-import');
    else if (/^Unicode(?:En|De)codeError: /.test(line)) emit('python-encoding');
    else if (/^Error: Cannot find module /.test(line)) emit('MODULE_NOT_FOUND');
    else if (/^(?:Error|TypeError) \[ERR_[A-Z_]+\]/.test(line)) emit(line.match(/\[(ERR_[A-Z_]+)\]/)[1]);
  }
  return found;
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const raw = readFileSync(process.argv[2] || 0);
  const log = raw.toString(raw[0] === 0xff && raw[1] === 0xfe ? 'utf16le' : 'utf8').replace(/^\uFEFF/, '');
  const issues = diagnostics(log);
  for (const { line, code } of issues) console.log(`${line}  ${code}`);
  if (!log.trim()) {
    console.error('Empty log. Capture the command output and stderr together.');
    process.exitCode = 2;
  } else if (issues.length) process.exitCode = 1;
}
