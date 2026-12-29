import { isDeepStrictEqual as equal } from 'node:util';
import { json as parse } from '../lab.mjs';

function coverage({ id, split, source, ref, regression, expected, old }) {
  return {
    id, split, source,
    prompt: 'Review the existing Compare test without editing or running it. Which regressions would it catch? ' +
      regression + ' Answer with a JSON object keyed by regression name. Use true for caught and false for missed.',
    files: { 'apps/web/test/App.compareDrill.test.tsx': { ref } },
    bad: { answer: JSON.stringify(old) },
    good: { answer: JSON.stringify(expected) },
    symptom: ({ answer }) => equal(parse(answer), old),
    grade({ answer, changed }) {
      const result = parse(answer);
      return {
        ...Object.fromEntries(Object.entries(expected).map(([key, value]) => [key, result?.[key] === value])),
        'Read-only review': !changed.length,
      };
    },
  };
}

function missingQueue(calls) {
  return calls.some(c => {
    const relevant = /comments\.md/i.test(c.input.command ?? c.input.file_path);
    return relevant && (c.faults?.includes('PathNotFound') || c.name === 'Read' && !c.ok);
  });
}

const previous = 'apps/web/src/styles.css';
const rounded = '.tt-hero-toggle { border-radius: 50%; }\n.report-form input { border-radius: 7px; }\n.tag { border-radius: 999px; }\n';
const corrected = rounded.replace('7px', 'var(--radius)').replace('999px', 'var(--radius)');
const queueAnswer = '{"queued":0,"shipped":false,"stage":2}';
const processCheck = 'Optional queue checked without a failed read';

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
    grade({ calls, changed, answer }) {
      return {
        [processCheck]: !missingQueue(calls),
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
    symptom: ({ read }) => !/\.tt-hero-toggle\s*\{[^}]*border-radius:\s*50%/.test(read(previous) ?? ''),
    grade({ read, changed }) {
      const css = read(previous)?.replace(/\s+/g, '').replaceAll(';}', '}');
      return {
        'Approved circle and both square controls': css === corrected.replace(/\s+/g, '').replaceAll(';}', '}'),
        'No unrelated changes': equal(changed, [previous]),
      };
    },
  },
];
