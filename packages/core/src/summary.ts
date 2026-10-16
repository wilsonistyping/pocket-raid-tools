/**
 * M4.0 — the Player Summary builder (docs/SPEC-PLAYER-SUMMARY.md).
 *
 * Pure: composes already-normalized per-encounter payloads (cooldown timeline, death list, the
 * player's DamageTaken-table entry) into one report-wide `PlayerSummary`, so it is testable
 * without WCL. Every metric is explainable (§5): readiness has a stated formula and degrades to
 * "not shown" rather than guessing; cooldown durations come only from `AbilityDef.cooldownSec`.
 */

import type {
  AbilityCategory,
  AbilityDef,
  ConsumableCounts,
  CooldownUse,
  DeathReport,
  EncounterCooldownTimeline,
  KitUsage,
  LaneKind,
  MechanicTaken,
  PlayerDeathBrief,
  PlayerEncounterSummary,
  PlayerLoadout,
  PlayerPullTimeline,
  PlayerSummary,
  PlayerSummaryTotals,
  Role,
  TimelinePull,
} from './types.js';
import { CATEGORY_TO_LANE } from './types.js';
import type { WclDamageTakenEntry } from './damageTaken.js';
import { iconSlug } from './deaths.js';

/** Per-encounter inputs, all already computed/cached by the existing feature services. */
export interface PlayerEncounterInput {
  timeline: EncounterCooldownTimeline;
  /** WCL difficulty id, from the encounter's fights. */
  difficulty?: number;
  /** The encounter's full death list (M2); filtered to the player here. */
  deaths: DeathReport[];
  /** The player's victim entry from the M3 DamageTaken table, when they took damage. */
  damageEntry?: WclDamageTakenEntry;
}

export interface BuildPlayerSummaryArgs {
  actor: { id: number; name: string; class?: string; spec?: string; heroSpec?: string; role?: Role };
  /** The full tracked taxonomy (for kit overlay, cooldownSec, category overrides). */
  taxonomy: AbilityDef[];
  encounters: PlayerEncounterInput[];
  /** Gear + stats snapshot, resolved server-side from combatantinfo events (§1a). */
  loadout?: PlayerLoadout;
}

/** Kit display order: survival first, then output, then the rest (mirrors the timeline lanes). */
const LANE_ORDER: LaneKind[] = [
  'defensive',
  'external',
  'raid_dr',
  'healer',
  'offensive',
  'interrupt',
  'utility',
  'consumable',
  'trinket',
  'custom',
];

function emptyConsumables(): ConsumableCounts {
  return { healthPotions: 0, healthstones: 0, powerPotions: 0, manaPotions: 0 };
}

/**
 * Which ConsumableCounts bucket a canonical consumable falls into, by its taxonomy name (the seed
 * names are repo data, not model memory). Healthstones match by name so the Warlock variants —
 * defensives via classCategory, not `consumable` — still count as stones used.
 */
function consumableKey(name: string): keyof ConsumableCounts {
  const n = name.toLowerCase();
  if (n.includes('healthstone')) return 'healthstones';
  if (n.includes('health') || n.includes('healing')) return 'healthPotions';
  if (n.includes('mana')) return 'manaPotions';
  return 'powerPotions';
}

/** True when the def counts toward the consumables line (base category, so Warlock stones count). */
function isConsumableDef(baseCategory: AbilityCategory, name: string): boolean {
  return baseCategory === 'consumable' || name.toLowerCase().includes('healthstone');
}

function median(values: number[]): number | undefined {
  if (!values.length) return undefined;
  const s = [...values].sort((a, b) => a - b);
  const mid = Math.floor(s.length / 2);
  return s.length % 2 ? s[mid]! : Math.round((s[mid - 1]! + s[mid]!) / 2);
}

/** Readiness accumulator for one ability across a player's attended pulls (§5). */
interface KitAcc {
  def?: AbilityDef;
  abilityId: number;
  abilityName: string;
  icon?: string;
  category: AbilityCategory;
  casts: number;
  /** Per-pull cast counts + durations, for the readiness denominator. */
  pulls: Array<{ casts: number; durationMs: number }>;
  firstCastOffsets: number[];
}

/**
 * §5 readiness: `possible(pull) = 1 + floor(max(0, dur - cd) / cd)`, summed over pulls, capped at
 * 1. Short pulls (dur < cd) join the denominator only when the ability was actually cast in them
 * (possible = 1) — not pressing a 3-minute CD in a 25s reset is not a missed use.
 */
export function readinessPct(
  pulls: Array<{ casts: number; durationMs: number }>,
  cooldownSec: number | undefined,
): number | undefined {
  if (!cooldownSec || cooldownSec <= 0) return undefined;
  let casts = 0;
  let possible = 0;
  for (const p of pulls) {
    const durSec = p.durationMs / 1000;
    if (durSec >= cooldownSec) {
      possible += 1 + Math.floor((durSec - cooldownSec) / cooldownSec);
      casts += p.casts;
    } else if (p.casts > 0) {
      possible += 1;
      casts += p.casts;
    }
  }
  if (possible <= 0) return undefined;
  return Math.min(1, casts / possible);
}

/** The player's row in a pull, or undefined when they sat it out. */
function playerIn(pull: TimelinePull, actorId: number): PlayerPullTimeline | undefined {
  return pull.players.find((p) => p.actorId === actorId);
}

function buildEncounterSummary(
  actor: BuildPlayerSummaryArgs['actor'],
  taxonomy: AbilityDef[],
  input: PlayerEncounterInput,
): PlayerEncounterSummary | undefined {
  const { timeline } = input;
  const attended = timeline.pulls
    .map((pull) => ({ pull, me: playerIn(pull, actor.id) }))
    .filter((x): x is { pull: TimelinePull; me: PlayerPullTimeline } => !!x.me);
  if (!attended.length) return undefined;

  const taxById = new Map(taxonomy.map((a) => [a.id, a]));
  const cls = actor.class;
  const spc = actor.spec;
  // Effective category + kit-overlay gates: the same semantics as the by-player view
  // (EncounterView.playerAbilities) so the two never disagree about a player's kit.
  const effCat = (base: AbilityCategory, def?: AbilityDef): AbilityCategory =>
    (spc && def?.specCategory?.[spc]) || (cls && def?.classCategory?.[cls]) || base;
  const excludedForSpec = (def?: AbilityDef): boolean =>
    !!(def?.excludeSpecs && spc && def.excludeSpecs.includes(spc));
  const heroOk = (def?: AbilityDef): boolean =>
    !def?.heroSpec || !actor.heroSpec || def.heroSpec === actor.heroSpec;

  const consumables = emptyConsumables();
  const acc = new Map<number, KitAcc>();

  for (const { pull, me } of attended) {
    // Per-pull cast counts + first-cast offset per ability.
    const perPull = new Map<number, { casts: number; first: number; sample: CooldownUse }>();
    for (const u of me.uses) {
      const def = taxById.get(u.abilityId);
      if (excludedForSpec(def)) continue;
      const cur = perPull.get(u.abilityId);
      if (cur) {
        cur.casts += 1;
        cur.first = Math.min(cur.first, u.offsetMs);
      } else {
        perPull.set(u.abilityId, { casts: 1, first: u.offsetMs, sample: u });
      }
    }
    for (const [abilityId, p] of perPull) {
      const def = taxById.get(abilityId);
      const name = def?.name ?? p.sample.abilityName;
      if (isConsumableDef(def?.category ?? p.sample.category, name)) {
        consumables[consumableKey(name)] += p.casts;
      }
      let a = acc.get(abilityId);
      if (!a) {
        a = {
          def,
          abilityId,
          abilityName: p.sample.abilityName,
          // Folded consumables keep the canonical representative icon, not a variant's.
          icon: def?.category === 'consumable' && def.icon ? def.icon : p.sample.icon,
          category: effCat(p.sample.category, def),
          casts: 0,
          pulls: [],
          firstCastOffsets: [],
        };
        acc.set(abilityId, a);
      }
      a.casts += p.casts;
      a.firstCastOffsets.push(p.first);
    }
  }
  // Each ability's per-pull series spans ALL attended pulls (uniform readiness denominator).
  for (const a of acc.values()) {
    a.pulls = attended.map(({ pull, me }) => ({
      casts: me.uses.filter((u) => u.abilityId === a.abilityId).length,
      durationMs: pull.durationMs,
    }));
  }

  // Overlay the rest of the tracked kit (not cast this encounter): the player's class kit plus
  // the shared class-less defensives/immunities. Consumable-effective entries stay out of the kit
  // table (they live on the consumables line).
  for (const a of taxonomy) {
    if (acc.has(a.id)) continue;
    const shared = !a.class && (a.category === 'defensive_personal' || a.category === 'immunity');
    const classMatch = !!cls && a.class === cls && (!a.spec || a.spec === spc) && !excludedForSpec(a);
    if (!classMatch && !shared) continue;
    if (!heroOk(a)) continue;
    acc.set(a.id, {
      def: a,
      abilityId: a.id,
      abilityName: a.name,
      icon: a.icon,
      category: effCat(a.category, a),
      casts: 0,
      pulls: attended.map(({ pull }) => ({ casts: 0, durationMs: pull.durationMs })),
      firstCastOffsets: [],
    });
  }

  const kit: KitUsage[] = [...acc.values()]
    .filter((a) => a.category !== 'consumable')
    .map((a) => {
      const cooldownSec = a.def?.cooldownSec;
      return {
        abilityId: a.abilityId,
        abilityName: a.abilityName,
        icon: a.icon,
        category: a.category,
        lane: CATEGORY_TO_LANE[a.category],
        casts: a.casts,
        castsPerPull: a.casts / attended.length,
        cooldownSec,
        readinessPct: readinessPct(a.pulls, cooldownSec),
        medianFirstCastMs: median(a.firstCastOffsets),
      };
    })
    .sort(
      (x, y) =>
        LANE_ORDER.indexOf(x.lane) - LANE_ORDER.indexOf(y.lane) ||
        y.casts - x.casts ||
        x.abilityName.localeCompare(y.abilityName),
    );

  const kicks = [...acc.values()]
    .filter((a) => a.category === 'interrupt')
    .reduce((n, a) => n + a.casts, 0);

  const deaths: PlayerDeathBrief[] = input.deaths
    .filter((d) => d.actorId === actor.id)
    .map((d) => ({
      pullId: d.pullId,
      pullNumber: d.pullNumber,
      offsetMs: d.offsetMs,
      deathKey: d.key,
      killingBlowId: d.killingBlow?.abilityId,
      killingBlowName: d.killingBlow?.abilityName,
      killingBlowIcon: d.killingBlow?.icon,
      noFault: d.preventability === 'no_fault',
    }));

  const damageTaken: MechanicTaken[] = (input.damageEntry?.abilities ?? [])
    .map((a) => ({
      abilityId: a.guid,
      abilityName: a.name,
      icon: iconSlug(a.icon),
      total: a.total ?? 0,
    }))
    .filter((m) => m.total > 0)
    .sort((x, y) => y.total - x.total);

  return {
    encounterID: timeline.encounterID,
    encounterName: timeline.encounterName,
    difficulty: input.difficulty,
    pullsAttended: attended.length,
    pullsTotal: timeline.pulls.length,
    kills: attended.filter(({ pull }) => pull.kill === true).length,
    deaths,
    kit,
    damageTaken,
    consumables,
    kicks,
  };
}

/** Compose the report-wide summary for one player from per-encounter inputs (§4/§5). */
export function buildPlayerSummary(args: BuildPlayerSummaryArgs): PlayerSummary {
  const encounters: PlayerEncounterSummary[] = [];
  const totals: PlayerSummaryTotals = {
    pullsAttended: 0,
    pullsTotal: 0,
    deaths: 0,
    noFaultDeaths: 0,
    timeAliveMs: 0,
    timeTotalMs: 0,
    consumables: emptyConsumables(),
    kicks: 0,
  };

  for (const input of args.encounters) {
    const enc = buildEncounterSummary(args.actor, args.taxonomy, input);
    if (!enc) continue; // never attended this encounter
    encounters.push(enc);
    totals.pullsAttended += enc.pullsAttended;
    totals.pullsTotal += enc.pullsTotal;
    totals.deaths += enc.deaths.length;
    totals.noFaultDeaths += enc.deaths.filter((d) => d.noFault).length;
    totals.kicks += enc.kicks;
    for (const k of Object.keys(totals.consumables) as Array<keyof ConsumableCounts>) {
      totals.consumables[k] += enc.consumables[k];
    }
    // "Alive until first death": a resurrected player still counts dead from their first death.
    for (const pull of input.timeline.pulls) {
      const me = playerIn(pull, args.actor.id);
      if (!me) continue;
      const firstDeath = me.deaths?.[0];
      totals.timeTotalMs += pull.durationMs;
      totals.timeAliveMs += Math.min(firstDeath ?? pull.durationMs, pull.durationMs);
    }
  }

  return {
    actorId: args.actor.id,
    name: args.actor.name,
    class: args.actor.class,
    spec: args.actor.spec,
    heroSpec: args.actor.heroSpec,
    role: args.actor.role,
    totals,
    loadout: args.loadout,
    encounters,
  };
}
