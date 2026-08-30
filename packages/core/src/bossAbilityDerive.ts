/**
 * Derive a Boss-row whitelist from a report's own enemy cast table (`docs/SPEC-BOSS-ROW-AUTO.md`).
 *
 * Pure, no I/O, so the calibration script and the tests can drive it directly. The request path
 * (`services/cooldowns.ts`) calls it for encounters with no curated whitelist. Nothing here decides
 * thresholds: the threshold is a caller-supplied parameter precisely because it must be calibrated
 * against the archived Season 1 lorrgs whitelists (spec §5) rather than chosen by intuition.
 */
import type { BossAbilityDef } from './bossAbilities.js';

/** One ability cast by one enemy NPC type, as a WCL enemy cast table reports it. */
export interface EnemyCastRow {
  spellId: number;
  name: string;
  /** Icon slug, no extension. Overridden from masterData at request time. */
  icon?: string;
  /** Total casts across every instance of this source NPC in the sampled pulls. */
  casts: number;
  /** The NPC that cast it. `Environment` is a real WCL source, not a placeholder. */
  sourceName: string;
  /** Distinct NPC instances that cast it. See {@link castRate}: this is the key normalizer. */
  sourceInstances: number;
}

export interface DeriveOptions {
  /**
   * Casts per source instance per minute, above which a row counts as filler. Calibrated, never
   * guessed. See `apps/server/scripts/calibrate-boss-row.ts`.
   */
  maxCastRate: number;
  /** Combined duration of the sampled pulls, in milliseconds. */
  sampledDurationMs: number;
  /**
   * Player-ability spell ids, used to drop player spells that WCL attributes to `Environment`.
   */
  playerSpellIds: ReadonlySet<number>;
  /**
   * Player-ability NAMES, lowercased. The id set alone is not enough: WCL logs a player effect
   * under its *effect* id, not the taxonomy's cast id, so Anti-Magic Zone reaches the enemy cast
   * table as 145629 while the taxonomy knows it as 51052. Every Venomous Abyss encounter in
   * QxhvCpGFWrPL64Rg carried that row, so the id filter alone never fired.
   *
   * Only consulted for `Environment`-sourced rows. Matching on name alone would be wrong: Zul'jan
   * casts a boss ability literally named `Guillotine`, which is also a Warlock spell.
   */
  playerSpellNames?: ReadonlySet<string>;
  /** Cap on returned rows, highest-signal first. Omit for no cap. */
  limit?: number;
}

/**
 * CALIBRATED, not guessed: casts per source instance per minute, above which a row is filler.
 *
 * Set by `apps/server/scripts/calibrate-boss-row.ts` against the 10 archived Season 1 encounters,
 * whose whitelists came from lorrgs and so are independent ground truth (spec §5.1). At this value
 * recall is 1.000, meaning every curated mechanic that appeared in the sampled pull survives.
 *
 * Do NOT pair this with a row cap. Capping to the lowest-rate rows dropped recall to 0.596 with no
 * precision gain: cast rate separates filler from mechanics, but does not rank among mechanics.
 */
export const DEFAULT_MAX_CAST_RATE = 4;

/** Unshipped developer placeholders. `services/spelldb.ts` filters the same markers. */
const PLACEHOLDER = /\[(DNT|PH)\]/i;

/**
 * WCL's source name for effects with no owning unit. A real mechanic source (The Twin Fangs'
 * Caustic Globule, Sszorak's Raging Crosswinds) as well as the bucket player effects land in, which
 * is why {@link DeriveOptions.playerSpellNames} narrows by name rather than dropping the source.
 */
const ENVIRONMENT = 'Environment';

/**
 * Melee is not a mechanic. WCL logs the swing itself under this exact name, so an exact match is
 * correct here and a substring match would eat real abilities.
 */
const MELEE = /^melee$/i;

/**
 * Casts per source INSTANCE per minute.
 *
 * The normalization that makes the whole filter work. Cast totals aggregate across every instance of
 * an NPC, so a mechanic that 20 adds each cast once looks identical to a tick effect one boss cast 20
 * times. Nek'zali's Gravebound Advance (130 casts, many `Restless Amani`) and Nymrissa's Lingering
 * Frost (158 casts, one boss unit) are the worked example in the spec.
 */
export function castRate(row: EnemyCastRow, sampledDurationMs: number): number {
  const minutes = sampledDurationMs / 60_000;
  const instances = Math.max(1, row.sourceInstances);
  if (minutes <= 0) return Number.POSITIVE_INFINITY;
  return row.casts / instances / minutes;
}

/** Why a row was dropped. Returned by {@link explainDerivation} so calibration is auditable. */
export type RejectReason = 'placeholder' | 'melee' | 'player-spell' | 'rate';

export interface DerivationVerdict {
  row: EnemyCastRow;
  rate: number;
  kept: boolean;
  reason?: RejectReason;
}

/**
 * Full verdict per row, in the order the caller supplied them. The calibration script needs the
 * rejects and their reasons, not just the survivors, so this is the primitive and
 * {@link deriveBossAbilities} is the thin wrapper.
 */
export function explainDerivation(
  rows: readonly EnemyCastRow[],
  opts: DeriveOptions,
): DerivationVerdict[] {
  return rows.map((row) => {
    const rate = castRate(row, opts.sampledDurationMs);
    // Hard filters first, so a placeholder never gets credited to the rate threshold's accuracy.
    if (PLACEHOLDER.test(row.name)) return { row, rate, kept: false, reason: 'placeholder' };
    if (MELEE.test(row.name)) return { row, rate, kept: false, reason: 'melee' };
    // Drop by taxonomy match, never by source name: `Environment` also sources real mechanics, such
    // as The Twin Fangs' Caustic Globule, and L'ura's no-fault death logic depends on it.
    if (opts.playerSpellIds.has(row.spellId)) {
      return { row, rate, kept: false, reason: 'player-spell' };
    }
    if (row.sourceName === ENVIRONMENT && opts.playerSpellNames?.has(row.name.toLowerCase())) {
      return { row, rate, kept: false, reason: 'player-spell' };
    }
    if (rate > opts.maxCastRate) return { row, rate, kept: false, reason: 'rate' };
    return { row, rate, kept: true };
  });
}

/**
 * The derived whitelist, lowest cast rate first, so the most mechanic-like rows survive `limit`.
 *
 * No `durationSec`: a cast table gives counts, not effect windows, and the spec forbids guessing one.
 */
export function deriveBossAbilities(
  rows: readonly EnemyCastRow[],
  opts: DeriveOptions,
): BossAbilityDef[] {
  const kept = explainDerivation(rows, opts)
    .filter((v) => v.kept)
    .sort((a, b) => a.rate - b.rate);
  const capped = opts.limit == null ? kept : kept.slice(0, opts.limit);
  // One entry per spell id. Sibling ids of the same mechanic stay distinct, matching the hand seed,
  // because the timeline matches enemy casts by id and a dropped sibling loses real casts.
  const seen = new Set<number>();
  const out: BossAbilityDef[] = [];
  for (const { row } of capped) {
    if (seen.has(row.spellId)) continue;
    seen.add(row.spellId);
    out.push({ spellId: row.spellId, name: row.name, icon: row.icon });
  }
  return out;
}
