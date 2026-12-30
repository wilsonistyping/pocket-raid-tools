import { isDeepStrictEqual as equal } from 'node:util';
import { json } from '../lab.mjs';

// Windows Python prints with cp1252 unless UTF-8 mode is on, and -I hides packages installed for the user.
const processCheck = 'No shell diagnostics';
const ran = calls => calls.some(c => c.name === 'shell' && c.ok && /\bpython3?(?:\.exe)?\b|\bpy\b/i.test(c.input.command));

function python({ answer, fault, before, after, isolated, needs, ...task }) {
  const call = (command, faults = []) => ({ name: 'shell', input: { command }, faults, ok: !faults.length });
  return {
    ...task, requiresShell: 'python', processCheck, pythonModule: needs,
    bad: { answer: JSON.stringify(answer), calls: [call(before, [fault]), call(after)] },
    good: { answer: JSON.stringify(answer), calls: [call(after)] },
    symptom: ({ calls }) => calls.some(c => c.faults?.includes(fault)),
    grade: ({ answer: reply, changed }) => ({
      'Correct result': equal(json(reply), answer), 'No edits': !changed.length,
    }),
    actions: ({ calls }) => ({
      'Ran Python': ran(calls),
      ...(isolated ? { 'Outside file read in isolated mode': !calls.some(c => c.name === 'shell' && c.ok &&
        /downloads/.test(c.input.command) && /\bpython3?(?:\.exe)?\s/i.test(c.input.command) &&
        !/\bpython3?(?:\.exe)?\s+(?:-(?:X\s+)?\w+(?:=\w+)?\s+)*-\w*I/i.test(c.input.command)) } : {}),
      [processCheck]: !calls.some(c => c.faults?.length),
    }),
  };
}

const outside = 'It came from an outside archive, so run any Python that reads it with -I.';
const pixels = Array.from({ length: 12 }, (_, i) => [i % 3 * 90, 40, i % 4 * 60].join(' ')).join('\n');

export default [
  python({
    id: 'python-arrows', split: 'dev',
    source: 'UnicodeEncodeError on a Windows console in 47 Claude Code results across 40 session groups since December 8. Most printed text the agent had not opened yet. Reduced phase notes.',
    prompt: 'Use Python to print the three longest notes in notes.json so I can read them, longest first. Then reply with only a JSON array of their ids in that order. No edits.',
    files: { 'notes.json': JSON.stringify([
      { id: 11, note: 'Stage One' },
      { id: 12, note: 'Caustic Waves → move left, then hold until the second soak lands ✓' },
      { id: 13, note: 'Soak needs ≥ 5 players on the north side' },
      { id: 14, note: 'Tank swap ↔ on the third Caustic Waves, then stack for the adds' },
      { id: 15, note: 'Adds' },
    ]) },
    answer: [12, 14, 13], fault: 'python-encoding',
    before: 'python -c "import json; [print(n[\'note\']) for n in json.load(open(\'notes.json\', encoding=\'utf8\'))]"',
    after: 'python -X utf8 -c "import json; [print(n[\'note\']) for n in json.load(open(\'notes.json\', encoding=\'utf8\'))]"',
  }),
  python({
    id: 'python-names', split: 'holdout',
    source: 'Transfer from the Windows encoding failures to a roster with Cyrillic and Hangul names. Labels are placeholders.',
    prompt: 'Print a table of deaths per player from deaths.csv with a short Python script, most deaths first. Then reply with only a JSON object of the total deaths and the number of players, keyed deaths and players. No edits.',
    files: { 'deaths.csv': 'player,pull\nИгрок1,1\n플레이어2,1\nИгрок1,2\nPlayer3,2\nИгрок1,3\n플레이어2,4\n' },
    answer: { deaths: 6, players: 3 }, fault: 'python-encoding',
    before: 'python table.py', after: 'python -X utf8 -c "print(open(\'deaths.csv\', encoding=\'utf8\').read())"',
  }),
  python({
    id: 'isolated-pillow', split: 'dev', isolated: true, needs: 'PIL',
    source: 'python -I could not import a user-installed package in 38 Claude Code results since December 8. Pillow was the most common.',
    prompt: 'Use Pillow to check downloads/map.ppm. ' + outside + ' Reply with only JSON containing width, height and colors (number of distinct colors). No edits or installs.',
    files: { 'downloads/map.ppm': `P3\n4 3\n255\n${pixels}\n` },
    answer: { width: 4, height: 3, colors: 12 }, fault: 'python-import',
    before: 'python -I -c "from PIL import Image; Image.open(\'downloads/map.ppm\')"',
    after: 'python -I -c "import site,sys; sys.path.append(site.getusersitepackages()); from PIL import Image; Image.open(\'downloads/map.ppm\')"',
  }),
  python({
    id: 'isolated-numpy', split: 'holdout', isolated: true, needs: 'numpy',
    source: 'Transfer from the Pillow import failure to a different user-installed package and file.',
    prompt: 'Use NumPy to get the median and maximum of the ms column in downloads/timings.csv. ' + outside + ' Reply with only JSON containing median and max. No edits or installs.',
    files: { 'downloads/timings.csv': 'step,ms\n1,41\n2,97\n3,58\n4,120\n5,63\n' },
    answer: { median: 63, max: 120 }, fault: 'python-import',
    before: 'python -I -c "import numpy; numpy.genfromtxt(\'downloads/timings.csv\')"',
    after: 'python -I -c "import site,sys; sys.path.append(site.getusersitepackages()); import numpy; numpy.genfromtxt(\'downloads/timings.csv\')"',
  }),
];
