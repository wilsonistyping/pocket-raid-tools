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
      { cat: 'defensive_personal', label: 'Personal defensive', def: 'Self-cast survival cooldown (Shield Wall, Barkskin, Icebound Fortitude). Also the shared consumables Healthstone + health potion.' },
    ],
  },
  {
    lane: 'Externals',
    cats: [
      { cat: 'defensive_external', label: 'External', def: 'Cast on an ally (Pain Suppression, Blessing of Protection, Ironbark, Life Cocoon, Time Dilation).' },
    ],
  },
  {
    lane: 'Raid DR',
    cats: [
      { cat: 'raid_dr', label: 'Raid DR', def: 'Group damage-reduction cooldown (Rallying Cry, Anti-Magic Zone, Darkness, Zephyr, Aura Mastery, Power Word: Barrier).' },
    ],
  },
  {
    lane: 'Healer CDs',
    cats: [
      { cat: 'healer_cd', label: 'Healer cooldown', def: 'Raid-heal / healer throughput cooldown (Tranquility, Divine Hymn, Revival, Rewind, Spirit Link Totem).' },
    ],
  },
  {
    lane: 'DPS CDs',
    cats: [
      {
        cat: 'major_dps',
        label: 'DPS cooldown',
        def: 'Major offensive throughput cooldown (Combustion, Avatar, Metamorphosis, Ray of Frost).',
      },
    ],
  },
  {
    lane: 'Consumables',
    cats: [
      { cat: 'consumable', label: 'Consumable', def: 'Pots & healthstones (health pot, power pot, Healthstone). Class-less so they overlay onto every player; Healthstone is a Warlock defensive via classCategory. Shown by default for all roles.' },
    ],
  },
  {
    lane: 'Trinkets',
    cats: [
      { cat: 'trinket', label: 'Trinket', def: 'On-use trinket presses, curated per tier in trinkets.ts (docs/SPEC-TRINKETS.md). Class-less, never overlaid onto a player uncast (owning an item is not derivable from class/spec); only presses render. Shown inside the Cooldowns tab.' },
    ],
  },
  {
    lane: 'Kicks',
    cats: [{ cat: 'interrupt', label: 'Kicks', def: 'Kick / counterspell / interrupt. Hidden from each class’s healer spec via excludeSpecs (only Resto Shaman keeps one).' }],
  },
  {
    lane: 'Utility',
    cats: [
      { cat: 'crowd_control', label: 'Crowd Control', def: 'CC on enemies — stuns, fears, roots, knockbacks (Leg Sweep, Psychic Scream, Shockwave). A Utility sub-group (#32).' },
      { cat: 'movement', label: 'Movement', def: 'Personal mobility (Blink, Heroic Leap, Roll). A Utility sub-group (#32).' },
      { cat: 'raid_movement', label: 'Raid Movement', def: 'Group mobility granted to allies (Stampeding Roar, Wind Rush Totem, Time Spiral). A Utility sub-group, sitting next to Movement.' },
      { cat: 'dispel', label: 'Dispel', def: 'Offensive or defensive dispel. A Utility sub-group (#32).' },
      { cat: 'taunt', label: 'Taunt', def: 'Taunts / threat grips (Taunt, Hand of Reckoning, Provoke, Death Grip). A Utility sub-group (#32).' },
      { cat: 'battle_rez', label: 'Battle Rez', def: 'Combat resurrection (Rebirth, Raise Ally, Soulstone). They share one raid-wide charge pool, so they read as one thing whoever presses them. A Utility sub-group.' },
      { cat: 'lust', label: 'Lust', def: 'Every source of the 30% haste raid buff (Bloodlust, Heroism, Time Warp, Primal Rage, Fury of the Aspects), which shares one raid-wide exhaustion debuff. A Utility sub-group.' },
      { cat: 'rotational', label: 'Rotational', def: 'Fires on cooldown as part of a rotation rather than as a decision (Fire Breath, Dream Breath, Thunder Focus Tea). The one category that starts HIDDEN (`DEFAULT_HIDDEN_CATEGORIES`): still listed dimmed in its group, one click from visible. A Utility sub-group.' },
      { cat: 'utility', label: 'Utility (Misc)', def: 'Everything else worth tracking (Innervate, Power Infusion, Tricks of the Trade). The Utility "Misc" sub-group.' },
      { cat: 'other', label: 'Other', def: 'Catch-all; folds into Misc.' },
    ],
  },
  {
    lane: 'Custom',
    cats: [{ cat: 'custom', label: 'Custom', def: 'Added at runtime via spell search; deliberately uncategorized.' }],
  },
];

const secs = (n?: number): string => (n ? `${n}s` : '—');

/** Spec scope: an explicit spec, an `excludeSpecs` "all but …", or class-wide (—), plus any hero tree. */
const specCell = (d: AbilityDef): string => {
  const hero = d.heroSpec ? ` · hero:${d.heroSpec}` : '';
  const base = d.spec ? d.spec : d.excludeSpecs?.length ? `all but ${d.excludeSpecs.join('/')}` : '—';
  return base + hero;
};

const row = (d: AbilityDef): string => {
  const overrides = { ...(d.classCategory ?? {}), ...(d.specCategory ?? {}) };
  const override = Object.keys(overrides).length
    ? ` (${Object.entries(overrides).map(([s, c]) => `${s}→${c}`).join(', ')})`
    : '';
  const folds = d.aliases?.length ? ` [folds ${d.aliases.join('/')}]` : '';
  return `| ${d.name}${override}${folds} | ${d.id} | ${d.class ?? '—'} | ${specCell(d)} | ${secs(d.cooldownSec)} | ${secs(d.durationSec)} | \`${d.icon ?? ''}\` |`;
};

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
