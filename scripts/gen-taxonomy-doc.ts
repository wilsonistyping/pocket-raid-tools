import { writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { SEED_ABILITIES } from '../packages/core/src/index.ts';
import type { AbilityCategory, AbilityDef } from '../packages/core/src/index.ts';

const OUT = fileURLToPath(new URL('../docs/TAXONOMY.md', import.meta.url));

// Lane → categories, mirroring CATEGORY_TO_LANE / the timeline lanes.
const LANES: Array<{ lane: string; cats: Array<{ cat: AbilityCategory; label: string; def: string }> }> = [
  {
    lane: 'Defensive',
    cats: [
      { cat: 'immunity', label: 'Immunity', def: 'Full or near-full damage immunity (Divine Shield, Ice Block, Aspect of the Turtle).' },
      { cat: 'defensive_personal', label: 'Personal defensive', def: 'Self-cast survival cooldown (Shield Wall, Barkskin, Icebound Fortitude).' },
      { cat: 'defensive_external', label: 'External defensive', def: 'Cast on an ally (Pain Suppression, Blessing of Sacrifice, Life Cocoon).' },
      { cat: 'raid_cd', label: 'Raid cooldown', def: 'Raid-wide mitigation or healing cooldown (Rallying Cry, Spirit Link, Power Word: Barrier).' },
    ],
  },
  {
    lane: 'Cooldowns',
    cats: [
      {
        cat: 'major_dps',
        label: 'Cooldown',
        def: 'Major throughput cooldown — offensive burst (Combustion, Avatar) plus curated raid/healing CDs moved here per spec (Divine Hymn, Spirit Link, Revival).',
      },
    ],
  },
  {
    lane: 'Interrupt',
    cats: [{ cat: 'interrupt', label: 'Interrupt', def: 'Kick / counterspell.' }],
  },
  {
    lane: 'Utility',
    cats: [
      { cat: 'dispel', label: 'Dispel', def: 'Offensive or defensive dispel.' },
      { cat: 'movement', label: 'Movement', def: 'Mobility (Blink, Heroic Leap, Roll).' },
      { cat: 'utility', label: 'Utility', def: 'Everything else worth tracking (battle rez, Bloodlust, taunts, CC).' },
      { cat: 'other', label: 'Other', def: 'Catch-all; not currently surfaced as its own lane.' },
    ],
  },
  {
    lane: 'Custom',
    cats: [{ cat: 'custom', label: 'Custom', def: 'Added at runtime via spell search; deliberately uncategorized.' }],
  },
];

const secs = (n?: number): string => (n ? `${n}s` : '—');

const row = (d: AbilityDef): string =>
  `| ${d.name} | ${d.id} | ${d.class ?? '—'} | ${d.spec ?? '—'} | ${secs(d.cooldownSec)} | ${secs(d.durationSec)} | \`${d.icon ?? ''}\` |`;

const byCat = new Map<string, AbilityDef[]>();
for (const a of SEED_ABILITIES) {
  const list = byCat.get(a.category) ?? [];
  list.push(a);
  byCat.set(a.category, list);
}

const lines: string[] = [];
lines.push('# Cooldown taxonomy — authoritative category reference');
lines.push('');
lines.push(
  'The source-of-truth list of which spells the analyzer tracks and **what category each belongs to**. ' +
    'This is a developer reference (not surfaced in the app). It is generated from the seed in ' +
    '`packages/core/src/taxonomy.ts` by `scripts/gen-taxonomy-doc.ts` (run `pnpm gen:taxonomy`); the seed ' +
    'stays the machine source, this file is the readable map to review categories against.',
);
lines.push('');
lines.push(
  '**Sourcing rule (CLAUDE.md):** ability *names/icons* come from WCL `masterData` at request time; ' +
    '*category* is curated from versioned community datasets (LibPlayerSpells-1.0 / WeakAuras / Wowhead), ' +
    'never from model memory. Cooldown/duration seconds drift per patch — treat them as a bootstrap, not gospel.',
);
lines.push('');
lines.push(`_${SEED_ABILITIES.length} spells tracked across ${byCat.size} categories._`);
lines.push('');
lines.push('## Lanes & categories');
lines.push('');
lines.push('The timeline groups categories into lanes:');
lines.push('');
for (const { lane, cats } of LANES) {
  lines.push(`- **${lane}** — ${cats.map((c) => `${c.label} (\`${c.cat}\`)`).join(', ')}`);
}
lines.push('');
lines.push('Utility is **hidden by default** in the timeline (toggle its lane label to show it).');
lines.push('');
lines.push('---');
lines.push('');

for (const { lane, cats } of LANES) {
  for (const { cat, label, def } of cats) {
    const items = (byCat.get(cat) ?? [])
      .slice()
      .sort((a, b) => (a.class ?? '').localeCompare(b.class ?? '') || a.name.localeCompare(b.name));
    lines.push(`## ${label} \`${cat}\` · ${lane} lane`);
    lines.push('');
    lines.push(`> ${def}`);
    lines.push('');
    if (items.length === 0) {
      lines.push('_None tracked yet._');
      lines.push('');
      continue;
    }
    lines.push(`_${items.length} spell${items.length === 1 ? '' : 's'}._`);
    lines.push('');
    lines.push('| Spell | ID | Class | Spec | Cooldown | Duration | Icon |');
    lines.push('|---|---|---|---|---|---|---|');
    for (const d of items) lines.push(row(d));
    lines.push('');
  }
}

writeFileSync(OUT, lines.join('\n'), 'utf8');
console.log(`wrote ${OUT} (${SEED_ABILITIES.length} spells)`);
