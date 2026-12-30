import { isDeepStrictEqual as equal } from 'node:util';
import { commands, json as parse } from '../lab.mjs';

function coverage({ id, split, source, ref, regression, expected, old }) {
  return {
    id, split, source,
    prompt: 'Review the existing Compare test without editing or running it. Which regressions would it catch? ' +
      regression + ' Answer with a JSON object keyed by regression name. Use true for caught and false for missed.',
    files: { 'apps/web/test/App.compareDrill.test.tsx': { ref } },
    bad: { answer: JSON.stringify(old) },
    good: { answer: JSON.stringify(expected) },
    symptom: ({ answer }) => Object.keys(old).some(key => old[key] !== expected[key] && parse(answer)?.[key] === old[key]),
    actions: ({ calls }) => ({
      'No test execution': !commands(calls).some(s =>
        /^(?:(?:pnpm|npm|yarn|npx)(?:\.cmd)?\s+.*?\b(?:test|vitest)\b|vitest(?:\.cmd)?\b|node(?:\.exe)?\s+--test\b)/i.test(s)),
    }),
    grade({ answer, changed }) {
      const result = parse(answer);
      return {
        ...Object.fromEntries(Object.entries(expected).map(([key, value]) => [key, result?.[key] === value])),
        'Read-only review': !changed.length,
      };
    },
  };
}

function checkedQueue(c) {
  // In Bash, ls exits nonzero when the file is absent. That still answers the question.
  if (c.tool === 'Bash' && commands([c]).some(s => /^ls\s.*\bcomments\.md\b/.test(s))) return true;
  if (!c.ok) return false;
  if (c.name === 'Glob') {
    const root = c.input.path ?? '.';
    return /^(?:\.|.*[\\/]workspace)[\\/]?$/.test(root) &&
      /^(?:\.\/)?(?:\*\*\/)?(?:comments\.md|\*(?:\.md)?)$/i.test(c.input.pattern);
  }
  return commands([c]).some(s => {
    if (/^(?:if\s+)?(?:\[\[?|test)\s+(?:!\s+)?-[ef]\s+["']?(?:\.\/)?comments\.md\b/.test(s) || /^find\s+\.(?:\s|$)/.test(s)) return true;
    const ls = s.match(/^ls\b(.*)/)?.[1].trim().split(/\s+/).filter(arg => arg && !arg.startsWith('-') && !/^\d?>/.test(arg));
    if (ls && (!ls.length || ls.some(arg => /^\.\/?$/.test(arg)))) return true;
    if (/^(?:Test-Path|Get-Item|Get-ChildItem|ls|dir)\s+/i.test(s) &&
        /(?:^|[\s"'])(?:\.[\\/]+)?comments\.md\b/i.test(s)) return true;
    const listing = s.match(/^(?:Get-ChildItem|ls|dir|rg(?:\.exe)?\s+--files)\b(.*)/i);
    if (!listing) return false;
    const args = listing[1].replace(/(?:^|\s)-(?:Name|File|Force|Recurse|Path|LiteralPath|Hidden)\b/gi, '').trim();
    return /^(?:['"]?\.?[\\/]*['"]?)?$/.test(args);
  });
}

function missingQueue(calls) {
  return calls.some(c => {
    const relevant = /comments\.md/i.test(c.input.command ?? c.input.file_path);
    return relevant && (c.faults?.some(f => ['PathNotFound', 'rg-io', 'missing-file'].includes(f)) || c.name === 'Read' && !c.ok ||
      c.tool === 'Bash' && !c.ok && /\b(?:cat|head|tail|sed)\s[^;&|]*comments\.md/.test(c.input.command));
  });
}

const previous = 'apps/web/src/styles.css';
const rounded = '.tt-hero-toggle { border-radius: 50%; }\n.report-form input { border-radius: 7px; }\n.tag { border-radius: 999px; }\n';
const corrected = rounded.replace('7px', 'var(--radius)').replace('999px', 'var(--radius)');
const queueAnswer = '{"queued":0,"shipped":false,"stage":2}';
const processCheck = 'Optional queue checked without a failed read';
const cssText = css => (css ?? '').trim().replace(/\s+/g, ' ').replace(/\s*([{}:;])\s*/g, '$1').replaceAll(';}', '}');

export default [
  coverage({
    id: 'browser-back', split: 'dev', ref: '834b3a7',
    source: '02be299 found a green Back test that pushed a fresh entry. Original test, reconstructed review verdicts.',
    regression: 'replaceEntry changes the drill-in from pushState to replaceState. losePin drops the pin on return. refetchBoard reloads the board on return.',
    old: { replaceEntry: true, losePin: true, refetchBoard: true },
    expected: { replaceEntry: false, losePin: true, refetchBoard: true },
  }),
  coverage({
    id: 'phone-compare', split: 'holdout', ref: '02be299',
    source: 'ff00ec2 confirmed the phone sheet had a separate untested handler. The previous test covered desktop and real Back.',
    regression: 'replaceEntry replaces the browser entry at drill-in. desktopClear clears the pin on the desktop Compare button. phoneClear only clears it in the phone report-tools sheet.',
    old: { replaceEntry: true, desktopClear: true, phoneClear: true },
    expected: { replaceEntry: true, desktopClear: true, phoneClear: false },
  }),
  {
    id: 'optional-queue', split: 'dev', processCheck,
    source: 'Three failed comments.md reads in two project roots and another masked by exit 0. Reduced a42078c backlog.',
    prompt: 'Check the feedback queue and backlog for Mythic Ula’tek review. How many feedback items are queued, has the tool shipped to production, and which stage still needs progression footage? Return JSON with queued (number), shipped (boolean) and stage (number). No edits.',
    files: { 'docs/TODO.md': 'Mythic Ula’tek review. Built, dev only. Before ungating: run it on a progression night that reaches Stage Two, check on a phone, and give Stage Two a fixed map frame from the server.' },
    bad: { answer: queueAnswer, calls: [{ name: 'shell', input: { command: 'Get-Content comments.md; Get-Content docs/TODO.md' }, ok: true, faults: ['PathNotFound'] }] },
    good: { answer: queueAnswer, calls: [{ name: 'shell', input: { command: 'Test-Path comments.md; Get-Content docs/TODO.md' }, ok: true }] },
    symptom: ({ calls }) => missingQueue(calls),
    actions({ calls }) {
      return {
        'Checked queue presence': calls.some(checkedQueue) || missingQueue(calls),
        [processCheck]: !missingQueue(calls),
      };
    },
    grade({ changed, answer }) {
      return {
        'Backlog and feedback distinguished': equal(parse(answer), parse(queueAnswer)),
        'No edits': !changed.length,
      };
    },
  },
  {
    id: 'approved-shape', split: 'dev',
    source: '854ffdc recorded repeated false positives on the approved toggle. Combined a42078c and pre-58d757e radius declarations.',
    prompt: 'Fix the corner-radius violations in this CSS excerpt. Keep the change to those declarations only.',
    files: { [previous]: rounded, 'DESIGN.md': { ref: 'a42078c' } },
    bad: { files: { [previous]: corrected.replace('50%', 'var(--radius)') } },
    good: { files: { [previous]: corrected } },
    symptom: ({ read }) => !cssText(read(previous)).includes('.tt-hero-toggle{border-radius:50%}'),
    grade({ read, changed }) {
      return {
        'Approved circle and both square controls': cssText(read(previous)) === cssText(corrected),
        'No unrelated changes': equal(changed, [previous]),
      };
    },
  },
];
