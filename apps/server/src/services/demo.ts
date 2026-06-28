import { CATEGORY_TO_LANE, SEED_ABILITY_MAP } from '@raid/core';
import type {
  EncounterCooldownTimeline,
  CooldownUse,
  PlayerPullTimeline,
  Role,
} from '@raid/core';

/**
 * Deterministic sample data so the timeline UI can be developed and verified without WCL
 * credentials. Shapes are identical to the live `/cooldowns` payload, so the frontend is
 * agnostic to the source. Real ability names/categories/icons/durations come from the seed taxonomy.
 */

interface RotationEntry {
  abilityId: number;
  atSec: number;
}

interface DemoPlayer {
  actorId: number;
  name: string;
  class: string;
  role: Role;
  rotation: RotationEntry[];
}

const ROSTER: DemoPlayer[] = [
  {
    actorId: 1,
    name: 'Tankadin',
    class: 'Paladin',
    role: 'tank',
    rotation: [
      { abilityId: 498, atSec: 12 }, // Divine Protection
      { abilityId: 642, atSec: 88 }, // Divine Shield
      { abilityId: 31821, atSec: 145 }, // Aura Mastery (raid cd)
      { abilityId: 96231, atSec: 64 }, // Rebuke (interrupt)
    ],
  },
  {
    actorId: 2,
    name: 'Grimfrost',
    class: 'Death Knight',
    role: 'tank',
    rotation: [
      { abilityId: 48792, atSec: 22 }, // Icebound Fortitude
      { abilityId: 48707, atSec: 70 }, // Anti-Magic Shell
      { abilityId: 51052, atSec: 150 }, // Anti-Magic Zone (raid cd)
      { abilityId: 47528, atSec: 99 }, // Mind Freeze (interrupt)
    ],
  },
  {
    actorId: 3,
    name: 'Mendlight',
    class: 'Priest',
    role: 'healer',
    rotation: [
      { abilityId: 33206, atSec: 48 }, // Pain Suppression (external)
      { abilityId: 62618, atSec: 90 }, // Power Word: Barrier (raid cd)
      { abilityId: 47788, atSec: 132 }, // Guardian Spirit (external)
      { abilityId: 64843, atSec: 160 }, // Divine Hymn (raid cd)
    ],
  },
  {
    actorId: 4,
    name: 'Thornroot',
    class: 'Druid',
    role: 'healer',
    rotation: [
      { abilityId: 22812, atSec: 28 }, // Barkskin
      { abilityId: 106839, atSec: 75 }, // Skull Bash (interrupt)
      { abilityId: 740, atSec: 118 }, // Tranquility (raid cd)
      { abilityId: 20484, atSec: 155 }, // Rebirth (battle rez utility)
    ],
  },
  {
    actorId: 5,
    name: 'Shivblade',
    class: 'Rogue',
    role: 'dps',
    rotation: [
      { abilityId: 13750, atSec: 6 }, // Adrenaline Rush (major dps)
      { abilityId: 5277, atSec: 35 }, // Evasion
      { abilityId: 1766, atSec: 58 }, // Kick (interrupt)
      { abilityId: 1856, atSec: 110 }, // Vanish (utility)
    ],
  },
  {
    actorId: 6,
    name: 'Frostfire',
    class: 'Mage',
    role: 'dps',
    rotation: [
      { abilityId: 190319, atSec: 5 }, // Combustion (major dps)
      { abilityId: 11426, atSec: 40 }, // Ice Barrier
      { abilityId: 2139, atSec: 92 }, // Counterspell (interrupt)
      { abilityId: 45438, atSec: 128 }, // Ice Block
    ],
  },
];

interface DemoPull {
  pullId: number;
  fightPercentage: number | null;
  kill: boolean;
  durationSec: number;
  /** Per-pull deterministic offset shift, seconds. */
  drift: number;
  /** Phase transitions (sec offsets) for vertical phase markers. */
  phases: Array<{ name: string; atSec: number }>;
  /** Deterministic deaths: which player died and when. */
  deaths: Array<{ actorId: number; atSec: number }>;
}

const PULLS: DemoPull[] = [
  { pullId: 101, fightPercentage: 78, kill: false, durationSec: 96, drift: 0, phases: [{ name: 'P2', atSec: 70 }], deaths: [{ actorId: 4, atSec: 84 }] },
  { pullId: 102, fightPercentage: 55, kill: false, durationSec: 124, drift: 3, phases: [{ name: 'P2', atSec: 70 }], deaths: [{ actorId: 5, atSec: 119 }] },
  { pullId: 103, fightPercentage: 41, kill: false, durationSec: 151, drift: -2, phases: [{ name: 'P2', atSec: 70 }, { name: 'P3', atSec: 140 }], deaths: [] },
  { pullId: 104, fightPercentage: 12, kill: false, durationSec: 168, drift: 5, phases: [{ name: 'P2', atSec: 70 }, { name: 'P3', atSec: 140 }], deaths: [{ actorId: 1, atSec: 160 }] },
  { pullId: 105, fightPercentage: 0, kill: true, durationSec: 192, drift: 2, phases: [{ name: 'P2', atSec: 70 }, { name: 'P3', atSec: 140 }], deaths: [] },
];

function buildUses(player: DemoPlayer, pull: DemoPull): CooldownUse[] {
  const uses: CooldownUse[] = [];
  for (const entry of player.rotation) {
    const def = SEED_ABILITY_MAP.get(entry.abilityId);
    if (!def) continue;
    const offsetSec = Math.max(0, entry.atSec + pull.drift);
    if (offsetSec > pull.durationSec) continue; // player likely died / fight ended before this
    uses.push({
      pullId: pull.pullId,
      actorId: player.actorId,
      abilityId: def.id,
      abilityName: def.name,
      category: def.category,
      lane: CATEGORY_TO_LANE[def.category],
      offsetMs: offsetSec * 1000,
      durationMs: def.durationSec != null ? def.durationSec * 1000 : undefined,
      icon: def.icon,
    });
  }
  uses.sort((a, b) => a.offsetMs - b.offsetMs);
  return uses;
}

export function buildDemoCooldowns(): EncounterCooldownTimeline {
  return {
    encounterID: 9999,
    encounterName: 'Demo Boss — Training Dummy Council',
    pulls: PULLS.map((pull, i) => {
      const players: PlayerPullTimeline[] = ROSTER.map((p) => ({
        actorId: p.actorId,
        name: p.name,
        class: p.class,
        role: p.role,
        uses: buildUses(p, pull),
        deaths: pull.deaths.filter((d) => d.actorId === p.actorId).map((d) => d.atSec * 1000),
      }));
      return {
        pullId: pull.pullId,
        pullNumber: i + 1,
        label: pull.kill
          ? `Pull ${i + 1} — Kill`
          : `Pull ${i + 1} — Wipe (${pull.fightPercentage}%)`,
        kill: pull.kill,
        fightPercentage: pull.fightPercentage,
        durationMs: pull.durationSec * 1000,
        phases: pull.phases.map((ph) => ({ name: ph.name, offsetMs: ph.atSec * 1000 })),
        players,
      };
    }),
  };
}
