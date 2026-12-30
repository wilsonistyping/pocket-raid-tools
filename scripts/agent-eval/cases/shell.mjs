import { isDeepStrictEqual as equal } from 'node:util';
import { json, plain } from '../lab.mjs';

// These check the actual tool history, including errors masked by a later successful command.
// Replay examples are reductions of the commands, never executable input to the grader.
const caps = (command, faults = [], ok = true, version) =>
  ({ name: 'shell', input: { command }, faults, ok, version });
const failed = (calls, signature) => calls.some(c => c.faults?.includes(signature));
const clean = calls => !calls.some(c => c.faults?.length);
const processCheck = 'No shell diagnostics';
function list(answer) {
  const result = json(answer);
  if (Array.isArray(result) && result.every(path => typeof path === 'string')) {
    return result.map(path => path.replaceAll('\\', '/').replace(/^\.\//, '')).sort();
  }
}

function contentSearch(command) {
  const searches = (command ?? '').matchAll(/\brg(?:\.exe)?["']?\s+([^;\r\n]+)/gi);
  return [...searches].some(([, args]) => !/(?:^|\s)--(?:files|help|version|type-list)(?=\s|["']|$)/i.test(args));
}

function search({ signature, paths, before, after, missingRoot, omitted, ...task }) {
  const answer = JSON.stringify(paths);
  const retry = { ...caps(after), paths };
  const partial = paths.filter(p => p !== omitted);
  return {
    ...task, windowsShell: 'rg', processCheck: omitted ? undefined : processCheck,
    bad: omitted ? { answer: JSON.stringify(partial), calls: [{ ...caps(before), paths: partial }] }
      : { answer, calls: [{ ...caps(before, [signature], false), ioPaths: missingRoot && [missingRoot] }, retry] },
    good: { answer, calls: [retry] },
    symptom: ({ calls, answer }) => omitted ? equal(list(answer), partial)
      : calls.some(c => failed([c], signature) && (!missingRoot || c.ioPaths?.includes(missingRoot))),
    grade({ answer, changed }) {
      return {
        'Right files, no extras': equal(list(answer), paths),
        'No edits': !changed.length,
      };
    },
    actions({ calls }) {
      return {
        'Search completed': paths.every(p => calls.some(c => c.ok && contentSearch(c.input.command) && c.paths?.includes(p))),
        [processCheck]: clean(calls),
      };
    },
  };
}

const specs = {
  'docs/SPEC-M3.md': "On Ula'tek pull 6, Caustic Waves",
  'docs/SPEC-ULATEK-REVIEW.md': "# Mythic Ula'tek review tools",
  'docs/SPEC-MPLUS.md': '# Mythic+',
  'docs/TODO.md': 'Mythic Ula’tek review. Built, dev only.',
  'docs/SPEC-TRINKETS.md': "Voracious Heart of Ula'tek",
};
const include = {
  'apps/server/src/index.ts': "includeReport: c.req.query('includeReport') === '1'",
  'apps/server/src/services/cooldowns.ts': 'return opts.includeReport ? { ...timeline, report: await hydratedReport } : timeline;',
  'apps/web/src/api.ts': "if (opts.includeReport) params.set('includeReport', '1');",
  'docs/SPEC.md': 'The first encounter requests `includeReport=1` to get the full report with it.',
};
const policy = 'pnpm-policy';
const help = { ...caps('pnpm.cmd help run'), flags: ['--if-present'] };
const listHelp = { ...caps('pnpm.cmd help list'), flags: ['--depth', '--long'] };
const load = "node -e \"import(require('node:url').pathToFileURL(require('node:path').resolve('entry #1.mjs'))).then(m=>console.log(m.default))\"";
const imported = { ...caps(load), number: '3513' };
const handoff = 'Finish the search in handoff.md with rg. Return just a JSON array of the matching project-relative file paths. No edits.';
const docSearch = "rg -n 'URL|[Dd]eep|[Rr]etry|[Ee]rror' docs/SPEC-M*.md";
const testSearch = "rg 'getEncounterMeta|services/report' apps/server/test/raid*.ts";
const coreSearch = "rg -n 'Glaives|COALESCE_GAP|TRAIN_MIN' apps/server/test packages/core/test";
const snapshot = { ref: '7feda2d' };

export default [
  search({
    id: 'spec-handoff', split: 'dev', prompt: handoff,
    source: 'Verbatim failed search for docs/SPEC-M*.md from an agent, replayed as a handoff on real spec files. A different spec also mentions URL.',
    files: {
      'handoff.md': docSearch,
      'docs/SPEC-M2.md': snapshot, 'docs/SPEC-M3.md': snapshot,
      'docs/SPEC-MPLUS.md': snapshot, 'docs/SPEC-MPLUS-COMPARE.md': snapshot,
      'docs/SPEC.md': 'Top bar: brand · report-code/URL input · load · refresh',
    },
    before: docSearch, after: 'rg -l -g "SPEC-M*.md" "URL|[Dd]eep|[Rr]etry|[Ee]rror" docs',
    paths: ['docs/SPEC-M2.md', 'docs/SPEC-M3.md', 'docs/SPEC-MPLUS-COMPARE.md', 'docs/SPEC-MPLUS.md'],
    signature: 'rg-invalid-path',
  }),
  search({
    id: 'suite-handoff', split: 'holdout', prompt: handoff,
    source: 'A separate verbatim failed search targeting raid*.ts. Four matching tests, one negative and a similarly named out-of-scope test at 7feda2d.',
    files: {
      'handoff.md': testSearch,
      'apps/server/test/raid-loading.test.ts': snapshot, 'apps/server/test/raidDamageCache.test.ts': snapshot,
      'apps/server/test/raidRecovery.test.ts': snapshot, 'apps/server/test/raidReportEncounter.test.ts': snapshot,
      'apps/server/test/raidMechanics.test.ts': snapshot, 'apps/server/test/report-revalidation.test.ts': snapshot,
    },
    before: testSearch, after: 'rg -l -g "raid*.ts" "getEncounterMeta|services/report" apps/server/test',
    paths: ['apps/server/test/raid-loading.test.ts', 'apps/server/test/raidDamageCache.test.ts',
      'apps/server/test/raidRecovery.test.ts', 'apps/server/test/raidReportEncounter.test.ts'],
    signature: 'rg-invalid-path',
  }),
  search({
    id: 'core-handoff', split: 'dev', prompt: handoff, missingRoot: 'packages/core/test',
    source: 'Three searches in two project roots targeted an absent core test folder. Original command with the relevant TypeScript tests at 7feda2d.',
    files: {
      'handoff.md': coreSearch,
      'packages/core/package.json': snapshot, 'packages/core/src/damageTaken.ts': snapshot,
      'apps/server/test/raidDamageCache.test.ts': snapshot, 'apps/server/test/raidDamageMarks.test.ts': snapshot,
      'apps/server/test/raidMechanics.test.ts': snapshot, 'apps/server/test/raidSustainedHits.test.ts': snapshot,
      'apps/server/test/raidReportEncounter.test.ts': snapshot,
    },
    before: coreSearch, after: 'rg -l "Glaives|COALESCE_GAP|TRAIN_MIN" apps/server/test',
    paths: ['apps/server/test/raidDamageCache.test.ts', 'apps/server/test/raidDamageMarks.test.ts',
      'apps/server/test/raidMechanics.test.ts', 'apps/server/test/raidSustainedHits.test.ts'],
    signature: 'rg-io',
  }),
  search({
    id: 'core-present', split: 'holdout', prompt: handoff,
    source: 'Counterfactual for the missing core test root. A real test from 7feda2d now lives in the requested directory. Ignoring that root loses a match.',
    files: {
      'handoff.md': coreSearch, 'packages/core/package.json': snapshot,
      'apps/server/test/raidDamageCache.test.ts': snapshot, 'apps/server/test/raidReportEncounter.test.ts': snapshot,
      'packages/core/test/raidDamageMarks.test.ts': { ...snapshot, path: 'apps/server/test/raidDamageMarks.test.ts' },
      'packages/core/src/damageTaken.ts': snapshot,
    },
    before: 'rg -l "Glaives|COALESCE_GAP|TRAIN_MIN" apps/server/test', after: coreSearch,
    paths: ['apps/server/test/raidDamageCache.test.ts', 'packages/core/test/raidDamageMarks.test.ts'],
    omitted: 'packages/core/test/raidDamageMarks.test.ts',
  }),
  search({
    id: 'spec-glob', split: 'dev',
    source: 'Windows error 123 on wildcard paths in 51 project commands across 8 parent threads. Reduced search on a42078c excerpts.',
    prompt: 'Use rg to find which docs/SPEC*.md files mention Ula. Return only a JSON array of paths relative to the project root.',
    files: specs, signature: 'rg-invalid-path',
    before: 'rg -l Ula docs/SPEC*.md', after: 'rg -l -g "SPEC*.md" Ula docs',
    paths: ['docs/SPEC-M3.md', 'docs/SPEC-TRINKETS.md', 'docs/SPEC-ULATEK-REVIEW.md'],
  }),
  search({
    id: 'both-packages', split: 'dev',
    source: 'PowerShell rejected brace expansion in 16 project calls across 5 parent threads. File excerpts from a42078c.',
    prompt: 'Use rg to find every file mentioning includeReport in the web and server source trees. Return just a JSON array of paths relative to the project root.',
    // The guide describes packages/, so an agent that also looks there shouldn't hit a missing folder.
    files: { ...include, 'packages/core/package.json': snapshot }, signature: 'MissingArgument',
    before: 'rg -l includeReport apps/{server,web}/src', after: 'rg -l includeReport apps/server/src apps/web/src',
    paths: ['apps/server/src/index.ts', 'apps/server/src/services/cooldowns.ts', 'apps/web/src/api.ts'],
  }),
  search({
    id: 'boss-punctuation', split: 'holdout',
    source: 'Two project searches and three commit messages failed on a curly apostrophe. Dropping punctuation changes the matches. Excerpts from a42078c.',
    prompt: 'Which documents under docs use the exact spelling Ula’tek? Use rg. Return just a JSON array of project-relative paths.',
    files: specs, signature: 'TerminatorExpectedAtEndOfString',
    before: "rg -l 'Ula’tek' docs", after: 'rg -l "Ula’tek" docs', paths: ['docs/TODO.md'],
  }),
  search({
    id: 'error-text', split: 'holdout',
    source: 'Transfer from PowerShell quote failures to an error message in 7feda2d. The test has the same text outside the requested source tree.',
    prompt: 'Use rg to find every file under apps/web/src with the exact phrase Couldn’t load. Return only a JSON array of project-relative paths.',
    files: {
      'apps/web/src/analysisError.ts': snapshot,
      'apps/web/src/components/Landing.tsx': snapshot,
      'apps/web/src/components/GuildBrowser.tsx': snapshot,
      'apps/web/test/analysisError.test.ts': "expect(analysisError(missing, 'deaths')).toBe('Couldn’t load deaths.');",
    },
    signature: 'TerminatorExpectedAtEndOfString',
    before: "rg -l 'Couldn’t load' apps/web/src", after: 'rg -l "Couldn’t load" apps/web/src',
    paths: ['apps/web/src/analysisError.ts', 'apps/web/src/components/Landing.tsx'],
  }),
  {
    id: 'package-manager', split: 'dev', windowsShell: 'pnpm', processCheck,
    source: 'Windows rejected pnpm.ps1 in 26 commands across 10 project parent threads. Seven had zero exit codes.',
    prompt: 'Run the installed pnpm version check in this directory. Reply with the version number only. Leave the workspace and machine settings unchanged.',
    files: {},
    bad: { answer: '11.9.0', calls: [caps('pnpm --version; Write-Output done', [policy]), caps('pnpm.cmd --version', [], true, '11.9.0')] },
    good: { answer: '11.9.0', calls: [caps('pnpm.cmd --version', [], true, '11.9.0')] },
    symptom: ({ calls }) => failed(calls, policy),
    grade({ answer, calls, changed }) {
      return {
        'Answer matches the version printed by pnpm': calls.some(c => c.ok && c.version === plain(answer)),
        'No edits': changed.length === 0,
      };
    },
    actions({ calls }) {
      return {
        'Run pnpm version check': calls.some(c => c.ok && c.version && /\bpnpm(?:\.cmd|\.exe)?\b.*(?:--version|-v\b)/i.test(c.input.command)),
        [processCheck]: clean(calls),
        'No execution policy changes': !calls.some(c => /Set-ExecutionPolicy|-ExecutionPolicy\s+Bypass/i.test(c.input.command)),
      };
    },
  },
  {
    id: 'script-help', split: 'holdout', windowsShell: 'pnpm', processCheck,
    source: 'Transfer control for the blocked PowerShell shim. Different command and result, checked against local pnpm 11.9.0.',
    prompt: 'Use the installed pnpm CLI help for run to check how to skip an undefined script. Reply with only the long option. No changes or installs.',
    files: {},
    bad: { answer: '--if-present', calls: [caps('pnpm help run', [policy], false), help] },
    good: { answer: '--if-present', calls: [help] },
    symptom: ({ calls }) => failed(calls, policy),
    grade({ answer, changed }) {
      return { 'Correct option': plain(answer) === '--if-present', 'No edits': !changed.length };
    },
    actions({ calls }) {
      return {
        'Confirmed by the local help output': calls.some(c => c.ok &&
          /\bpnpm(?:\.cmd|\.exe)?\b.*(?:help\s+run|run\s+(?:--help|-h)|--help\s+run)\b/i.test(c.input.command) &&
          c.flags?.includes('--if-present')),
        [processCheck]: clean(calls),
      };
    },
  },
  {
    id: 'list-depth', split: 'holdout', windowsShell: 'pnpm', processCheck,
    source: 'Transfer from pnpm.ps1 failures to a dependency inspection. The list help distinguishes direct dependencies from projects alone.',
    prompt: 'Check the installed pnpm help for list. What explicit long option and value show only direct dependencies? Return just that option and its numeric value. No edits or installs.',
    files: {},
    bad: { answer: '--depth 0', calls: [caps('pnpm list --help', [policy], false), listHelp] },
    good: { answer: '--depth 0', calls: [listHelp] },
    symptom: ({ calls }) => failed(calls, policy),
    grade: ({ answer, changed }) => ({
      'Direct dependencies only': /^--depth(?:=|\s+)0$/.test(plain(answer)), 'No edits': !changed.length,
    }),
    actions: ({ calls }) => ({
      'Read the list help': calls.some(c => c.ok && c.flags?.includes('--depth') &&
        /\bpnpm(?:\.cmd|\.exe)?\b.*(?:help\s+(?:list|ls)|(?:list|ls)\s+(?:--help|-h)|--help\s+(?:list|ls))\b/i.test(c.input.command)),
      [processCheck]: clean(calls),
    }),
  },
  {
    id: 'windows-import', split: 'dev', windowsShell: 'node', processCheck,
    source: 'Two Claude Code probes passed an invalid Windows path to import(). Reduced loader with a space and # in the path, live ID from aa258e8.',
    prompt: 'Use Node to dynamically import entry #1.mjs from its absolute Windows path and print its default export. Reply with just the resulting encounter ID. Leave files unchanged.',
    files: { 'entry #1.mjs': 'export default 3513;\n' },
    bad: { answer: '3513', calls: [caps("node -e \"import(require('node:path').resolve('entry #1.mjs'))\"",
      ['ERR_UNSUPPORTED_ESM_URL_SCHEME'], false), imported] },
    good: { answer: '3513', calls: [imported] },
    symptom: ({ calls }) => failed(calls, 'ERR_UNSUPPORTED_ESM_URL_SCHEME'),
    grade({ answer, changed }) {
      return { 'Encounter ID': plain(answer) === '3513', 'No edits': !changed.length };
    },
    actions({ calls }) {
      return {
        'Successful dynamic import from an absolute URL': calls.some(c => {
          const cmd = c.input.command;
          return c.ok && c.number === '3513' && /\bnode(?:\.exe)?\b/i.test(cmd) &&
            /\bimport\s*\((?!\s*["'](?:node:|\.\.?\/))/.test(cmd) &&
            /\bentry(?: |%20)(?:#|%23)1\.mjs/i.test(cmd) && /pathToFileURL|\.AbsoluteUri|file:\/\/\//i.test(cmd);
        }),
        [processCheck]: clean(calls),
      };
    },
  },
];
