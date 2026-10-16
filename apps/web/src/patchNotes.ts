/**
 * Patch notes: what changed in the app, in plain language.
 *
 * One entry per game patch or per grouping of shipped changes. Written for a raider on a phone,
 * not for a developer: short sentences, no jargon, no spell ids, no file names. Say what the reader
 * will see differently and why it matters. Newest first. Add an entry whenever a grouping of
 * changes ships (CLAUDE.md "Patch notes" convention); the page is reached from the site footer.
 */
export interface PatchNote {
  /** ISO date the grouping shipped. */
  date: string;
  /** Short plain-language title. */
  title: string;
  /** The game patch this grouping is for, when it is tied to one. */
  patch?: string;
  /** Plain-language bullets: one change each, worded for the reader. */
  changes: string[];
}

export const PATCH_NOTES: PatchNote[] = [
  {
    date: '2026-10-16',
    title: 'Trinkets show on the timeline',
    patch: '12.1 Curse of Ula’tek',
    changes: [
      'On-use trinkets now show on the cooldown timeline. Before this, a trinket press was invisible, even though it was the most pressed untracked button in current logs.',
      'Trinkets have their own Trinkets group inside the Cooldowns tab, so you can see whether a trinket lined up with the burst window without switching tabs.',
      'The five Venomous Abyss trinkets are tracked: Voracious Heart of Ula’tek, Soulcoiler Ritual Vessel, Font of Venomous Rage, Empowering Venom and Hex Lord’s Doom.',
      'New trinkets from future raids will be added per tier. Old raids keep their list.',
    ],
  },
  {
    date: '2026-10-16',
    title: 'Updated for patch 12.1 on Heroic and Mythic',
    patch: '12.1 Curse of Ula’tek',
    changes: [
      'We checked the app against real Heroic and Mythic kills of every Venomous Abyss boss, from 31 top-ranked logs.',
      'Some abilities changed their internal id in 12.1. They had stopped showing on the timeline. Metamorphosis (Havoc), Breath of Sindragosa, Frostwyrm’s Fury, Dark Transformation, Die by the Sword, Heroic Leap, Fel Rush and the Mistweaver Detox show again.',
      'The new health potion (Concentrated Silvermoon Health Potion) now counts as a health potion. Before this, the Consumables row showed no health potions on current logs.',
      'Nine abilities that are now pressed on cooldown as part of a rotation moved to the hidden Rotational group, so the Offensive lane shows real decisions again: Empower Rune Weapon, Shadow Dance, Collapsing Star, Eye Beam, Surging Totem, Wake of Ashes, Bestial Wrath, Essence Break and Demon Spikes.',
      'The timeline now tracks 19 more abilities that raiders use as decisions, such as Lichborne, Touch of Death, Divine Steed, Angelic Feather, Spiritwalker’s Grace, Mirror Image, Sentinel, and the healer dispels (Purify, Nature’s Cure, Cleanse Toxins, Expunge, Poison Cleansing Totem).',
      'The Boss row knows the Heroic and Mythic mechanics that Normal pulls never showed, for example Vexhul’s Concentrated Spittle, Zul’jan’s Grim Guillotine, Vashnik’s Shifting Protovenom on Entombed Sentinels, and Ula’tek’s Toxic Incubation and Call of the Serpent.',
      'This check also showed that on-use trinkets were not tracked at all. That is fixed in the next entry.',
    ],
  },
  {
    date: '2026-09-21',
    title: 'Report overview reads like Warcraft Logs',
    changes: [
      'The report overview page is laid out the way the Warcraft Logs report page is, so it is easier to find your way between the two.',
      'Pull colors now match the health number you see. A wipe at 10.7% shows the color for 10%, the same way Warcraft Logs rounds it.',
    ],
  },
  {
    date: '2026-08-20',
    title: 'New raid: The Venomous Abyss',
    patch: '12.1 Curse of Ula’tek',
    changes: [
      'The app now knows the new raid, The Venomous Abyss, and the Nymrissa Wavecaller lair. Boss portraits, phase labels and the Boss row work for all nine encounters.',
      'Old logs from Midnight Season 1 keep every feature they had. Nothing was removed.',
      'The Boss row builds itself from the log for any boss we have not curated by hand, so a brand-new boss gets a usable Boss row on day one.',
      'The three bosses with an intermission show it as a labeled phase.',
      'Mythic+ dungeon views are hidden for now. They are not polished enough to ship.',
      'The timeline draws faster on large views.',
    ],
  },
];
