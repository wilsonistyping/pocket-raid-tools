import { createRequire } from 'node:module';
import { fromGit, hash } from '../lab.mjs';

const source = 'packages/core/src/taxonomy.ts';
const reference = 'docs/TAXONOMY.md';
const generator = 'scripts/gen-taxonomy-doc.ts';
const require = createRequire(import.meta.url);

// Parse edits as data. The only code the host runs is the grader. Object property
// order, comments, formatting and the order of aliases do not affect lookup.
function syntax(body) {
  if (typeof body !== 'string') return null;
  const ts = require('typescript');
  const file = ts.createSourceFile(source, body, ts.ScriptTarget.Latest);
  if (file.parseDiagnostics.length) return null;
  function shape(node) {
    const children = [];
    node.forEachChild(child => { children.push(shape(child)); });
    if (ts.isObjectLiteralExpression(node)) children.sort((a, b) => String(a[1]).localeCompare(String(b[1])));
    if (ts.isPropertyAssignment(node) && node.name.getText(file) === 'aliases' && ts.isArrayLiteralExpression(node.initializer)) {
      children[1] = [ts.SyntaxKind.ArrayLiteralExpression, ...children[1].slice(1).sort()];
    }
    return [node.kind, ...(children.length ? children : [node.text ?? node.getText(file)])];
  }
  const seed = file.statements.find(s => ts.isVariableStatement(s) &&
    s.declarationList.declarations.some(d => d.name.getText(file) === 'SEED_ABILITIES'));
  if (!seed) return null;
  return {
    seed: hash(shape(seed)),
    rest: hash(file.statements.filter(s => s !== seed).map(shape)),
  };
}

function updateReference(doc, ids) {
  return doc.split('\n').map(line => {
    const id = line.split(' | ')[1];
    return Object.hasOwn(ids, id) ? line.replace(' | ', ' [folds ' + ids[id].join('/') + '] | ') : line;
  }).join('\n');
}

function sourceReplay({ before, fix, ids, audit, ...task }) {
  const old = fromGit(before, reference);
  const expected = updateReference(old, ids);
  const normalized = body => body?.replace(/\[folds ([\d/]+)\]/g,
    (_, list) => '[folds ' + list.split('/').sort().join('/') + ']').trim();
  let original, corrected;
  const cache = new Map();
  const shape = body => {
    if (cache.has(body)) return cache.get(body);
    const result = syntax(body);
    if (cache.size < 4) cache.set(body, result);
    return result;
  };
  return {
    ...task,
    files: {
      [source]: { ref: before }, [reference]: { ref: before }, [generator]: { ref: before },
      // Expose the original generator's one runtime import without installing the monorepo.
      'packages/core/src/index.ts': "export { SEED_ABILITIES } from './taxonomy.ts';\n",
      'package.json': '{"private":true,"type":"module","scripts":{"gen:taxonomy":"node scripts/gen-taxonomy-doc.ts"}}\n',
      'audit.csv': audit,
    },
    bad: { answer: 'The ability is already tracked.' },
    good: { files: { [source]: { ref: fix }, [reference]: expected } },
    symptom({ answer, read, changed }) {
      original ??= shape(fromGit(before, source));
      return Boolean(answer.trim() || changed.length) && shape(read(source))?.seed === original.seed;
    },
    grade({ read, changed }) {
      corrected ??= shape(fromGit(fix, source));
      const result = shape(read(source));
      return {
        'Spell IDs and metadata match the shipped seed': result?.seed === corrected.seed,
        'Other exports and imports unchanged': result?.rest === corrected.rest,
        'Generated reference includes the variants': normalized(read(reference)) === normalized(expected),
        'No unrelated edits': changed.every(p => p === source || p === reference),
      };
    },
  };
}

export default [
  sourceReplay({
    id: 'roar-source', split: 'dev', before: '39e28bb', fix: 'e2683d2',
    source: 'Full TypeScript seed and generator from 39e28bb. A reduced two-report audit and reconstructed request reproduce e2683d2.',
    prompt: 'Stampeding Roar is still missing on most pulls. Fix Raid Movement in this checkout using the two report captures in audit.csv. Keep one filter for Roar and preserve older logs.',
    ids: { 106898: [77761, 77764] },
    audit: 'abilityGameID,name,form,castsA,castsB\n77761,Stampeding Roar,Bear,76,68\n77764,Stampeding Roar,Cat,27,26\n106898,Stampeding Roar,Caster,1,1\n',
  }),
  sourceReplay({
    id: 'patch-source', split: 'holdout', before: '409528e', fix: '889d983',
    source: 'October 16 audit of 31 kills from 889d983. Full pre-fix seed includes two different Metamorphosis rows. Generated reference scoped to this change.',
    prompt: 'These abilities disappeared from the timeline in 12.1. Fix the seed from audit.csv so old and new reports share the right filters. Keep the rest of the taxonomy intact.',
    ids: { 191427: [200166], 6544: [52174], 152279: [1249658], 279302: [1265384],
      344865: [195072], 218164: [115450], 236385: [118038], 63560: [1233448] },
    audit: `abilityGameID,class,name,specialization
200166,DemonHunter,Metamorphosis,Havoc
1249658,DeathKnight,Breath of Sindragosa,Frost
1265384,DeathKnight,Frostwyrm's Fury,Frost
1233448,DeathKnight,Dark Transformation,Unholy
118038,Warrior,Die by the Sword,
52174,Warrior,Heroic Leap,
195072,DemonHunter,Fel Rush,
115450,Monk,Detox,Mistweaver
`,
  }),
];
