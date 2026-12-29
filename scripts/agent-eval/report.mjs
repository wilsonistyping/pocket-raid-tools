import { resolve, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { hash, text } from './lab.mjs';

// Pair only within a single frozen run. Repeated samples of a case share the same task.
export function compare(manifest, rows) {
  const { repeat, cases, profiles } = manifest;
  const names = Object.keys(profiles);
  if (names.length !== 2) throw new Error('Choose a run with two profiles for paired scoring');
  const [a, b] = names;
  const index = new Map();
  const key = (name, id, r) => JSON.stringify([name, id, r]);
  for (const row of rows) {
    const k = key(row.profile, row.id, row.r);
    if (!names.includes(row.profile) || !cases.some(c => c.id === row.id) || index.has(k) ||
        !Number.isInteger(row.r) || row.r < 1 || row.r > repeat ||
        !['pass', 'recurrence', 'other', 'error'].includes(row.status)) throw new Error('Invalid or duplicate trial');
    index.set(k, row);
  }
  function stats(selection) {
    const counts = () => ({
      pass: 0, recurrence: 0, other: 0, recovered: 0, errors: 0, missing: 0,
      outcome: { pass: 0, n: 0 }, tools: { pass: 0, n: 0 }, actions: { total: 0, n: 0 },
    });
    const first = counts(), second = counts();
    const result = { planned: selection.length * repeat, pairs: 0, first, second, wins: 0, losses: 0 };
    for (const { id } of selection) {
      for (let r = 1; r <= repeat; r++) {
        const left = index.get(key(a, id, r)), right = index.get(key(b, id, r));
        for (const [row, out] of [[left, first], [right, second]]) {
          if (!row) out.missing++;
          else if (row.status === 'error') out.errors++;
        }
        if (!left || !right || left.status === 'error' || right.status === 'error') continue;
        result.pairs++;
        for (const [row, out] of [[left, first], [right, second]]) {
          out[row.status]++;
          if (row.recovered) out.recovered++;
          for (const key of ['outcome', 'tools']) {
            const passed = row[key + 'Passed'];
            if (typeof passed !== 'boolean') continue;
            out[key].n++;
            if (passed) out[key].pass++;
          }
          if (Number.isSafeInteger(row.actions) && row.actions >= 0) {
            out.actions.total += row.actions;
            out.actions.n++;
          }
        }
        if (left.status !== 'pass' && right.status === 'pass') result.wins++;
        if (left.status === 'pass' && right.status !== 'pass') result.losses++;
      }
    }
    return result;
  }
  const by = split => stats(cases.filter(t => t.split === split));
  return {
    model: manifest.model, effort: manifest.effort, version: manifest.version, runner: manifest.runner,
    profiles: names.map(name => ({ name, hash: hash(profiles[name]) })),
    unavailable: manifest.unavailable ?? [], dev: by('dev'), holdout: by('holdout'), total: stats(cases),
    cases: cases.map(({ id, split, fingerprint }) => ({ id, split, fingerprint, ...stats([{ id }]) })),
  };
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const [, , dir, format] = process.argv;
  if (!dir || format && format !== '--json') throw new Error('Usage: node scripts/agent-eval/report.mjs RUN_DIRECTORY [--json]');
  const read = name => JSON.parse(text(join(dir, name + '.json')));
  const report = compare(read('manifest'), read('summary').results);
  if (format) console.log(JSON.stringify(report, null, 2));
  else {
    const [left, right] = report.profiles;
    console.log(report.model, report.effort, report.version);
    console.table([...report.cases, ...['dev', 'holdout', 'total'].map(id => ({ id, ...report[id] }))]
      .map(({ id, pairs, planned, first, second, wins, losses }) => ({
        case: id, pairs, excluded: planned - pairs, [left.name]: first.pass, [right.name]: second.pass,
        wins, losses, recurrences: first.recurrence + ' / ' + second.recurrence,
        recovered: first.recovered + ' / ' + second.recovered,
      })));
    const fraction = ({ pass, n }) => n ? pass + '/' + n : '—';
    console.table([report.total.first, report.total.second].map(({ outcome, tools, actions }, i) => ({
      profile: report.profiles[i].name, outcome: fraction(outcome), tools: fraction(tools),
      'actions per trial': actions.n ? (actions.total / actions.n).toFixed(2) : '—',
    })));
    if (report.unavailable.length) console.log('Unavailable:', report.unavailable.join(', '));
  }
  if (report.total.pairs !== report.total.planned) process.exitCode = 2;
}
