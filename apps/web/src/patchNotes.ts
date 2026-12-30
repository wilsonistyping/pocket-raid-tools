/**
 * Patch notes: what changed in the app, structured like World of Warcraft patch notes.
 *
 * One entry per game patch or per grouping of shipped changes, newest first. Each entry is a list
 * of SECTIONS named like Blizzard's (Classes, Items, Dungeons and Raids, User Interface), with
 * optional sub-sections (a class, a raid, a boss) and terse bullets that state the change and
 * nothing else: "X now appears on the timeline." Not "we checked", not why, not how. A
 * `devNote` is the one place for context, and it is rare: only when the reader would otherwise
 * misread the change. No spell ids, no file names. Rules: CLAUDE.md "Patch notes".
 */
export type PatchItem = string | { text: string; devNote?: string };

export interface PatchSection {
  /** Blizzard-style area heading: Classes, Items, Dungeons and Raids, User Interface, ... */
  heading: string;
  /** Bullets directly under the heading. */
  items?: PatchItem[];
  /** Sub-sections: a class, a raid, a boss. */
  sub?: Array<{ heading: string; items: PatchItem[] }>;
}

export interface PatchNote {
  /** ISO date the grouping shipped. */
  date: string;
  /** Short title, like a patch-notes headline. */
  title: string;
  /** The game patch this grouping is for, when it is tied to one. */
  patch?: string;
  /** One entry-level developers' note at most, for context the whole entry needs. */
  devNote?: string;
  sections: PatchSection[];
}

const ULATEK = '12.1 Curse of Ula’tek';

export const PATCH_NOTES: PatchNote[] = [
  {
    date: '2026-12-30',
    title: 'Bug fixes',
    sections: [
      {
        heading: 'User Interface',
        items: [
          'Death details no longer change the killing blow shown in the list.',
          'Death details now show your own recent defensive when an ally’s copy of it is active.',
          'Cooldown filters no longer hide casts that load after the first pulls.',
          'Copied talent builds now keep every point in multi-rank talents.',
          'Player summaries now show gear from the latest pull when a raid returns to a boss.',
          'Switching guilds quickly no longer lists the previous guild’s reports.',
        ],
      },
    ],
  },
  {
    date: '2026-12-30',
    title: 'Faster raid reports',
    sections: [
      {
        heading: 'User Interface',
        items: [
          'Damage taken by pull now loads only the pull on screen.',
          'Going back to a boss you already opened no longer downloads it again.',
          'Opening a boss now shows the default player with filters already applied.',
          'Timelines now follow your finger more closely while dragging.',
          'Hiding, showing and selecting spells on busy timelines is now faster.',
          'Older pulls now load sooner the first time a boss is opened.',
          'Live reports now check for new pulls as soon as a phone wakes or reconnects.',
          'Live reports now stop checking for new pulls after 30 minutes without a new pull or a touch.',
          'Live reports no longer build up memory with every new pull.',
          'The home page now loads a smaller background image on phones.',
        ],
      },
    ],
  },
  {
    date: '2026-12-21',
    title: 'Tooltips',
    sections: [
      {
        heading: 'User Interface',
        items: [
          'Spell and item tooltips now come directly from Wowhead.',
          'Item tooltips now include gems and enchants.',
          'Spell tooltips now open full screen on phones.',
          'Gear and gems now have tooltips on phones.',
        ],
      },
    ],
  },
  {
    date: '2026-12-21',
    title: 'Privacy',
    sections: [
      {
        heading: 'User Interface',
        items: [
          'Added a privacy page, linked from the footer.',
          'Trademark notices moved from the footer to a Legal page.',
          'Reports made private or deleted on Warcraft Logs now stop loading here within about 10 minutes.',
        ],
      },
    ],
  },
  {
    date: '2026-12-19',
    title: 'Raid deaths and damage taken',
    sections: [
      {
        heading: 'User Interface',
        items: [
          'Deaths shows the killing blow, absorbs and defensive abilities used before each death.',
          'Repeats shows which abilities killed the same player on multiple pulls.',
          'Damage taken compares hits across pulls and links lethal hits to death details.',
          'Shared links can open a death or a damage comparison with the selected mechanics.',
        ],
      },
    ],
  },
  {
    date: '2026-11-01',
    title: 'Report overview',
    sections: [
      {
        heading: 'User Interface',
        items: [
          'The pull count now appears in the boss panel header.',
          'The kill and wipe counts and best pull were removed from boss panels.',
          'Pull colors now follow progress through the whole fight instead of the boss health shown on the pull.',
          'Pull progress bars now follow progress through the whole fight.',
          'Pull cards are narrower.',
          'Report overview borders now have higher contrast.',
          'Report overview phase headings and the last pull now use the phase name from the encounter.',
        ],
      },
    ],
  },
  {
    date: '2026-10-19',
    title: 'Mixed difficulties',
    sections: [
      {
        heading: 'User Interface',
        items: [
          'A boss pulled on more than one difficulty in a log now has one panel per difficulty, and its pulls are no longer combined.',
          'Pull numbers, kills, best pull, deaths, damage taken and the player summary now count each difficulty separately.',
          'The encounter switcher lists each difficulty of a boss as its own entry.',
        ],
      },
    ],
  },
  {
    date: '2026-10-16',
    title: 'Role swaps',
    sections: [
      {
        heading: 'User Interface',
        items: [
          'A player who changed role during a log now appears under the role they played in most fights.',
          'A player who changed spec along with their role now shows their class instead of the last spec played.',
        ],
      },
    ],
  },
  {
    date: '2026-10-16',
    title: 'Kith’ix',
    patch: ULATEK,
    sections: [
      {
        heading: 'Dungeons and Raids',
        sub: [
          {
            heading: 'The Venomous Abyss',
            items: [
              'Kith’ix, the tenth encounter, is now recognized: boss portrait and Boss row.',
              'Kith’ix Boss row: Eightfold Eclipse, Dark Devastation, Extinguish, Suffocating Darkness, Negation, Venom Roar and Voidweave.',
            ],
          },
        ],
      },
    ],
  },
  {
    date: '2026-10-16',
    title: 'Labels in sentence case',
    sections: [
      {
        heading: 'User Interface',
        items: [
          'Group labels, section titles and tab names are now in sentence case. No label is shown in all capitals.',
          'Titles and names no longer use tightened letter spacing.',
        ],
      },
    ],
  },
  {
    date: '2026-10-16',
    title: 'Trinket tracking',
    patch: ULATEK,
    sections: [
      {
        heading: 'Items',
        sub: [
          {
            heading: 'Trinkets',
            items: [
              {
                text: 'On-use trinkets now appear on the cooldown timeline, in a new Trinkets group under the Cooldowns tab.',
                devNote:
                  'A trinket press is judged by whether it lined up with the burst window, and the Cooldowns tab is where that window is. Trinkets share that tab rather than getting one of their own.',
              },
              'Tracked for The Venomous Abyss: Voracious Heart of Ula’tek, Soulcoiler Ritual Vessel, Font of Venomous Rage, Empowering Venom, Hex Lord’s Doom.',
              'Trinket lists are per raid tier. Older raids keep theirs.',
            ],
          },
        ],
      },
    ],
  },
  {
    date: '2026-10-16',
    title: 'Patch 12.1 Heroic and Mythic update',
    patch: ULATEK,
    devNote:
      'Everything below was measured on 31 top-ranked Heroic and Mythic kills across every Venomous Abyss boss. "Moved to Rotational" means the ability is now pressed on cooldown as part of a rotation; the Rotational group is hidden by default and can be turned on in the filter.',
    sections: [
      {
        heading: 'Classes',
        sub: [
          {
            heading: 'Death Knight',
            items: [
              'Breath of Sindragosa, Frostwyrm’s Fury and Dark Transformation appear on the timeline again.',
              'Lichborne and Death Pact are now tracked as defensives.',
              'Empower Rune Weapon moved to Rotational.',
            ],
          },
          {
            heading: 'Demon Hunter',
            items: [
              'Metamorphosis (Havoc) and Fel Rush appear on the timeline again.',
              'Eye Beam, Essence Break, Collapsing Star and Demon Spikes moved to Rotational.',
            ],
          },
          {
            heading: 'Druid',
            items: ['Wild Charge (all forms) and Nature’s Cure are now tracked.'],
          },
          { heading: 'Evoker', items: ['Expunge is now tracked.'] },
          { heading: 'Hunter', items: ['Bestial Wrath moved to Rotational.'] },
          { heading: 'Mage', items: ['Mirror Image is now tracked as a defensive.'] },
          {
            heading: 'Monk',
            items: [
              'Touch of Death and Tiger’s Lust are now tracked.',
              'Detox (Mistweaver) appears on the timeline again.',
            ],
          },
          {
            heading: 'Paladin',
            items: [
              'Divine Steed, Sentinel (Protection), Blinding Light and Cleanse Toxins are now tracked.',
              'Wake of Ashes moved to Rotational.',
            ],
          },
          { heading: 'Priest', items: ['Angelic Feather and Purify are now tracked.'] },
          { heading: 'Rogue', items: ['Shadow Dance moved to Rotational.'] },
          {
            heading: 'Shaman',
            items: [
              'Spiritwalker’s Grace, Gust of Wind, Spirit Walk (Enhancement) and Poison Cleansing Totem are now tracked.',
              'Surging Totem moved to Rotational.',
            ],
          },
          {
            heading: 'Warrior',
            items: ['Die by the Sword and Heroic Leap appear on the timeline again.'],
          },
        ],
      },
      {
        heading: 'Items',
        sub: [
          {
            heading: 'Consumables',
            items: ['Concentrated Silvermoon Health Potion now counts as a health potion.'],
          },
        ],
      },
      {
        heading: 'Dungeons and Raids',
        sub: [
          {
            heading: 'The Venomous Abyss',
            items: [
              'Nymrissa Wavecaller: the Boss row now shows Alluring Bubble, Water Jet and Swirling Whirlpools.',
              'The Twin Fangs: the Boss row now shows Concentrated Spittle.',
              'The Coiled Altar: Wail of Terror appears on the Boss row again. Grim Guillotine added.',
              'Entombed Sentinels: Shifting Protovenom and Concealing Shadows added (Mythic).',
              'Ula’tek: Caustic Waves and Submerge appear on the Boss row again. Call of the Serpent, Toxic Incubation, Toxin Cloud and Fester Burst added.',
              'The Lost Explorers: Icebound Flames added (Mythic).',
            ],
          },
        ],
      },
    ],
  },
  {
    date: '2026-09-21',
    title: 'Report overview update',
    sections: [
      {
        heading: 'User Interface',
        items: [
          'The report overview now follows the layout of the Warcraft Logs report page.',
          'Pull colors now match the health percentage shown, rounded down the way Warcraft Logs rounds it.',
        ],
      },
    ],
  },
  {
    date: '2026-08-20',
    title: 'The Venomous Abyss',
    patch: ULATEK,
    sections: [
      {
        heading: 'Dungeons and Raids',
        sub: [
          {
            heading: 'The Venomous Abyss',
            items: [
              'All eight bosses and the Nymrissa Wavecaller lair are supported: boss portraits, phase labels and the Boss row.',
              'The Coiled Altar, Entombed Sentinels and Nek’zali the Soulcoiler show their intermission as a labeled phase.',
              {
                text: 'Bosses without a hand-made Boss row get one built from the log.',
                devNote:
                  'The row keeps the casts that fire at mechanic frequency and drops filler, so a new boss has a usable Boss row on day one.',
              },
            ],
          },
          {
            heading: 'Midnight Season 1',
            items: ['Reports from Midnight Season 1 keep every feature they had.'],
          },
        ],
      },
      {
        heading: 'Mythic+',
        items: ['Mythic+ dungeon views are hidden until they are ready.'],
      },
      {
        heading: 'User Interface',
        items: ['The timeline draws faster on large views.'],
      },
    ],
  },
];
