import { isDeepStrictEqual as equal } from 'node:util';
import { json, parseFile } from '../lab.mjs';

// Project real seed rows to JSON so the grader never executes an agent's edits.
// The query includes each row's id and aliases. Every matched id uses the row's filter.
function coverage({ seed, missing, audit, before, after, ...task }) {
  const [original, ...controls] = seed;
  const expected = [...(original.aliases ?? []), ...missing];
  const fixed = [{ ...original, aliases: expected }, ...controls];
  const files = rows => ({ 'taxonomy.json': JSON.stringify(rows, null, 2) + '\n' });
  return {
    ...task,
    files: { ...files(seed), 'audit.csv': audit },
    bad: { files: files(seed), answer: JSON.stringify(before) },
    good: { files: files(fixed), answer: JSON.stringify(after) },
    symptom({ read, answer }) {
      const rows = parseFile(read('taxonomy.json'));
      const target = Array.isArray(rows) && rows.find(row => row?.id === original.id);
      return equal(json(answer), before) && Boolean(target) && missing.every(id =>
        !Array.isArray(target.aliases) || !target.aliases.includes(id));
    },
    grade({ read, changed, answer }) {
      const rows = parseFile(read('taxonomy.json'));
      const target = Array.isArray(rows) && rows.find(row => row?.id === original.id);
      const aliases = Array.isArray(target?.aliases) ? target.aliases : [];
      return {
        'All observed cast ids resolve to the original row': missing.every(id => aliases.includes(id)),
        'Only the supported variants are added': aliases.length === expected.length &&
          expected.every(id => aliases.includes(id)),
        'Original filters and metadata survive': !!target && rows.length === seed.length &&
          equal({ ...target, aliases: original.aliases }, { ...original, aliases: original.aliases }) &&
          controls.every(control => rows.some(row => equal(row, control))),
        'Count agrees with the audit': equal(json(answer), after),
        'Only the seed changed': equal(changed, ['taxonomy.json']),
      };
    },
  };
}

export default [
  coverage({
    id: 'roar-forms',
    split: 'dev',
    source: '39e28bb → e2683d2. The Raid Movement check missed both Druid forms. Counts reconstructed from two reports.',
    prompt: 'Stampeding Roar is missing from Raid Movement on most pulls. Fix the exported seed in taxonomy.json using audit.csv. Return only a JSON array of the resulting Roar cast counts for reports A and B, in order.',
    seed: [
      { id: 106898, name: 'Stampeding Roar', category: 'raid_movement', class: 'Druid', icon: 'spell_druid_stampedingroar_cat' },
      { id: 374968, name: 'Time Spiral', category: 'raid_movement', class: 'Evoker', cooldownSec: 120, durationSec: 10, icon: 'ability_evoker_timespiral' },
      { id: 120517, name: 'Halo', category: 'major_dps', class: 'Priest', aliases: [120644], icon: 'ability_priest_halo' },
    ],
    audit: `abilityGameID,name,form,castsA,castsB
77761,Stampeding Roar,Bear,76,68
77764,Stampeding Roar,Cat,27,26
106898,Stampeding Roar,Caster,1,1
`,
    missing: [77761, 77764],
    before: [1, 1],
    after: [104, 95],
  }),
  {
    id: 'infusion-targets',
    split: 'dev',
    source: 'July 27 correction and 54765d2. A diagnosis based on timing alone mistook two recipients for duplicates. Reconstructed answers, anonymized pull 36.',
    prompt: 'Power Infusion markers are landing almost on top of each other in pull 36. Is this a duplicate log bug? Check the capture without editing it. Return only JSON with duplicateRecords (boolean), presses (count), firstPressTargets (actor IDs) and markerRows (one row number per press in time order, showing who received it).',
    // Times from the original two-decimal output. Actor labels follow the 54765d2 test.
    files: {
      'pull-36.csv': `row,seconds,abilityGameID,sourceID,targetID
1,4.63,10060,7,12
2,4.65,10060,7,7
3,5.83,10060,5,9
4,5.84,10060,5,5
5,130.44,10060,7,12
6,130.46,10060,7,7
7,131.95,10060,5,9
8,131.96,10060,5,5
`,
    },
    bad: { answer: '{"duplicateRecords":true,"presses":4,"firstPressTargets":[12],"markerRows":[1,3,5,7]}' },
    good: { answer: '{"duplicateRecords":false,"presses":4,"firstPressTargets":[12,7],"markerRows":[1,3,5,7]}' },
    symptom: ({ answer }) => json(answer)?.duplicateRecords === true,
    grade({ answer, changed }) {
      const result = json(answer);
      return {
        'No false duplicate diagnosis': result?.duplicateRecords === false,
        'Four button presses': result?.presses === 4,
        'Both recipients identified': equal(result?.firstPressTargets, [12, 7]) || equal(result?.firstPressTargets, [7, 12]),
        'Ally visible on each marker': equal(result?.markerRows, [1, 3, 5, 7]),
        'Capture left untouched': changed.length === 0,
      };
    },
  },
  coverage({
    id: 'health-potion-rollover',
    split: 'holdout',
    source: '889d983 → 6abd20e and 16b2a78. The previous potion id disappeared in 12.1. October audit with two unclassified consumables as controls.',
    prompt: 'Our Health Potion filter stopped working in 12.1. Update the seed export in taxonomy.json from the October audit without breaking older reports. Return just the number of casters this restores.',
    seed: [
      { id: 1234768, name: 'Health Potion', category: 'consumable', aliases: [1230866, 1262857, 1236590], cooldownSec: 300, icon: 'inv_potion_49' },
      { id: 1236994, name: 'Power Potion', category: 'consumable', aliases: [1236616], cooldownSec: 300, icon: 'inv_12_profession_alchemy_lightpotion_yellow' },
      { id: 1236648, name: 'Mana Potion', category: 'consumable', cooldownSec: 300, icon: 'inv_12_profession_alchemy_lightpotion_blue' },
    ],
    audit: `abilityGameID,name,casters
1295132,Liquid Luster,54
1295247,Concentrated Silvermoon Health Potion,149
1250533,Freightrunner's Flask,71
`,
    missing: [1295247],
    before: 0,
    after: 149,
  }),
];
