/**
 * M2 death-analysis normalizers (see docs/SPEC-M2.md).
 *
 * Two tiers, both pure: `buildDeathList` turns the WCL Deaths *table* into a list of
 * `DeathReport`s with the killing blow, damage breakdown, and the *cheap* (table-only)
 * preventability signals. `buildDeathDetail` enriches one report with the pre-death damage
 * sequence, active/available survival tools, and the full, explainable preventability rollup.
 *
 * Design rule (CLAUDE.md / SPEC §7): cooldown availability is reasoned about ONLY from
 * `AbilityDef.cooldownSec` in the versioned taxonomy — never inferred from model memory. Where
 * coverage is thin, the rollup reports `unknown` rather than asserting a false verdict.
 */
import type {
  Actor,
  Role,
  AbilityDef,
  WclEvent,
  EncounterGroup,
  CooldownUse,
  KillingBlow,
  DamageSourceEntry,
  DamageTakenEntry,
  DefenseUse,
  DefenseKind,
  PreventabilitySignal,
  Preventability,
  DeathReport,
  EncounterDeaths,
} from './types.js';

/** How far back the pre-death damage strip looks. */
export const PRE_DEATH_WINDOW_MS = 10_000;
/** Cap on pre-death strip entries — AoE/DoT can emit 1000s of ticks; keep the biggest hits. */
const MAX_RECENT_DAMAGE = 60;
/** Max ability rows in the death-window damage breakdown. */
const TOP_SOURCES = 6;
/** Overkill ≥ this multiple of the killing-blow amount ⇒ effectively a one-shot. */
const MASSIVE_OVERKILL_RATIO = 1.0;
/** Killing blow below this fraction of the death-window total ⇒ no dominant hit (chip death). */
const CHIP_KILLINGBLOW_FRACTION = 0.25;

/** Taxonomy categories that count as "could have saved me" tools, by defense kind. */
const DEFENSE_KIND: Partial<Record<AbilityDef['category'], DefenseKind>> = {
  defensive_personal: 'personal',
  immunity: 'immunity',
  defensive_external: 'external',
  raid_cd: 'raid_cd',
};

/** A subset of the live WCL Deaths-table entry (verified against the API; `data` is opaque JSON). */
export interface WclDeathEntry {
  name: string;
  id: number; // report actor id
  guid?: number;
  type?: string; // class token, e.g. "Druid"
  icon?: string; // spec icon (unused for now)
  timestamp: number; // report-relative ms
  fight: number;
  overkill?: number;
  deathWindow?: number;
  killingBlow?: { name?: string; guid?: number; abilityIcon?: string };
  damage?: {
    total?: number;
    abilities?: Array<{ guid: number; name: string; total: number; icon?: string }>;
    sources?: Array<{ name: string; total: number; type?: string }>;
  };
  events?: WclEvent[]; // lethal sequence (typically 1–3 hits)
}

/** Drop a WCL icon's file extension to get a Wowhead CDN slug. */
export function iconSlug(icon?: string | null): string | undefined {
  if (!icon) return undefined;
  return icon.replace(/\.(jpg|jpeg|png|gif)$/i, '') || undefined;
}

export function deathKey(pullId: number, actorId: number, offsetMs: number): string {
  return `${pullId}:${actorId}:${offsetMs}`;
}

/** Resolve the phase label active at `offsetMs` from a fight's phase transitions. */
function phaseAt(
  phaseTransitions: Array<{ id: number; startTime: number }> | undefined,
  fightStart: number,
  deathTs: number,
): string | undefined {
  if (!phaseTransitions?.length) return undefined;
  let label: string | undefined;
  for (const pt of [...phaseTransitions].sort((a, b) => a.startTime - b.startTime)) {
    if (pt.startTime <= deathTs) label = `P${pt.id}`;
    else break;
  }
  // A fight always starts in P1 even if the first transition is later.
  return label ?? (deathTs >= fightStart ? 'P1' : undefined);
}

/** Pull the killing-blow amount/overkill out of the lethal event sequence. */
function resolveKillingBlow(entry: WclDeathEntry): KillingBlow | undefined {
  const kb = entry.killingBlow;
  if (!kb || kb.guid == null) return undefined;
  const lethal =
    entry.events?.find((e) => e.abilityGameID === kb.guid || (e as { ability?: { guid?: number } }).ability?.guid === kb.guid) ??
    entry.events?.[entry.events.length - 1];
  const sourceName = entry.damage?.sources?.[0]?.name;
  return {
    abilityId: kb.guid,
    abilityName: kb.name ?? `#${kb.guid}`,
    icon: iconSlug(kb.abilityIcon),
    sourceName,
    amount: typeof lethal?.amount === 'number' ? lethal.amount : undefined,
    overkill: entry.overkill ?? (typeof lethal?.overkill === 'number' ? lethal.overkill : undefined),
  };
}

/**
 * Map the death-table's embedded lethal `events` (the 1–3 hits WCL pins to the death) into the
 * pre-death damage sequence. Always present, so it's the list-tier baseline for `recentDamage` —
 * the detail tier's wider DamageTaken window enriches it, but some deaths (e.g. a DoT/delayed
 * death with no enemy hit in the final seconds) have an empty window and rely on this.
 */
function lethalDamage(
  entry: WclDeathEntry,
  fightStart: number,
  deathTs: number,
  actorName: (id: number) => string | undefined,
): DamageTakenEntry[] {
  type EmbeddedEvent = WclEvent & {
    ability?: { name?: string; guid?: number; abilityIcon?: string };
  };
  const soleSource = entry.damage?.sources?.length === 1 ? entry.damage.sources[0]!.name : undefined;
  return (entry.events ?? [])
    .map((raw) => {
      const e = raw as EmbeddedEvent;
      if (typeof e.amount !== 'number') return undefined;
      const id = e.ability?.guid ?? e.abilityGameID ?? 0;
      return {
        offsetMs: Math.max(0, e.timestamp - fightStart),
        msBeforeDeath: Math.max(0, deathTs - e.timestamp),
        abilityId: id,
        abilityName: e.ability?.name ?? `#${id}`,
        icon: iconSlug(e.ability?.abilityIcon),
        sourceName: (e.sourceID != null ? actorName(e.sourceID) : undefined) ?? soleSource,
        amount: e.amount,
        unmitigated: typeof e.unmitigatedAmount === 'number' ? e.unmitigatedAmount : undefined,
        absorbed: typeof e.absorbed === 'number' ? e.absorbed : undefined,
        overkill: typeof e.overkill === 'number' ? e.overkill : undefined,
      } as DamageTakenEntry;
    })
    .filter((x): x is DamageTakenEntry => x != null)
    .sort((a, b) => a.offsetMs - b.offsetMs);
}

function damageBreakdown(entry: WclDeathEntry): DamageSourceEntry[] {
  const abilities = entry.damage?.abilities ?? [];
  const soleSource = entry.damage?.sources?.length === 1 ? entry.damage.sources[0]!.name : undefined;
  return [...abilities]
    .sort((a, b) => b.total - a.total)
    .slice(0, TOP_SOURCES)
    .map((a) => ({
      abilityId: a.guid,
      abilityName: a.name,
      icon: iconSlug(a.icon),
      sourceName: soleSource,
      total: a.total,
    }));
}

/** Cheap, table-only signals: burst one-shot vs accumulated chip death. */
function cheapSignals(kb: KillingBlow | undefined, windowTotal: number): PreventabilitySignal[] {
  const out: PreventabilitySignal[] = [];
  if (!kb) return out;
  const amount = kb.amount ?? 0;
  const overkill = kb.overkill ?? 0;
  if (amount > 0 && overkill >= amount * MASSIVE_OVERKILL_RATIO) {
    out.push({
      code: 'massive_overkill',
      severity: 'info',
      label: 'Massive overkill',
      detail: `${kb.abilityName} hit for ${fmt(amount)} with ${fmt(overkill)} overkill — likely unavoidable burst.`,
    });
  } else if (amount > 0 && windowTotal > 0 && amount < windowTotal * CHIP_KILLINGBLOW_FRACTION) {
    out.push({
      code: 'chip_death',
      severity: 'warn',
      label: 'Accumulated damage',
      detail: `No single dominant hit — the killing blow was only ${fmt(amount)} of ${fmt(windowTotal)} taken.`,
    });
  }
  return out;
}

/** Provisional rollup from cheap signals only (refined once the detail tier runs). */
function provisionalRollup(signals: PreventabilitySignal[]): Preventability {
  if (signals.some((s) => s.code === 'massive_overkill')) return 'unlikely';
  if (signals.some((s) => s.code === 'chip_death')) return 'partly';
  return 'unknown';
}

function fmt(n: number): string {
  if (n >= 1_000_000) return `${(n / 1_000_000).toFixed(1)}M`;
  if (n >= 1_000) return `${Math.round(n / 1_000)}k`;
  return `${Math.round(n)}`;
}

// ---------------------------------------------------------------------------
// List tier
// ---------------------------------------------------------------------------

/** Build the encounter death list from per-fight WCL Deaths-table entries. */
export function buildDeathList(args: {
  encounter: EncounterGroup;
  actors: Actor[];
  entriesByFight: Map<number, WclDeathEntry[]>;
  roleMap?: Map<number, Role>;
}): EncounterDeaths {
  const actorMap = new Map(args.actors.map((a) => [a.id, a]));
  const actorName = (id: number) => actorMap.get(id)?.name;
  const pullNumberById = new Map(args.encounter.pulls.map((f, i) => [f.id, i + 1]));

  const deaths: DeathReport[] = [];
  for (const fight of args.encounter.pulls) {
    const entries = args.entriesByFight.get(fight.id) ?? [];
    for (const e of entries) {
      const offsetMs = Math.max(0, e.timestamp - fight.startTime);
      const kb = resolveKillingBlow(e);
      const breakdown = damageBreakdown(e);
      const signals = cheapSignals(kb, e.damage?.total ?? 0);
      const actor = actorMap.get(e.id);
      deaths.push({
        key: deathKey(fight.id, e.id, offsetMs),
        pullId: fight.id,
        pullNumber: pullNumberById.get(fight.id) ?? 0,
        actorId: e.id,
        name: e.name ?? actor?.name ?? `#${e.id}`,
        class: actor?.subType ?? e.type,
        role: args.roleMap?.get(e.id),
        offsetMs,
        phase: phaseAt(fight.phaseTransitions, fight.startTime, e.timestamp),
        killingBlow: kb,
        damageBreakdown: breakdown,
        // Baseline pre-death sequence from the table's embedded lethal events (always present);
        // the detail tier enriches this with the wider DamageTaken window.
        recentDamage: lethalDamage(e, fight.startTime, e.timestamp, actorName),
        defenses: [],
        signals,
        preventability: provisionalRollup(signals),
        detailed: false,
      });
    }
  }

  deaths.sort((a, b) => a.pullNumber - b.pullNumber || a.offsetMs - b.offsetMs);
  return {
    encounterID: args.encounter.encounterID,
    encounterName: args.encounter.name,
    deaths,
    totalDeaths: deaths.length,
  };
}

// ---------------------------------------------------------------------------
// Detail tier
// ---------------------------------------------------------------------------

/** Replay aura events up to `deathTs` → the set of buffs active at death. */
function activeBuffsAt(buffEvents: WclEvent[], deathTs: number): Map<number, { sourceID?: number; startTs: number }> {
  const active = new Map<number, { sourceID?: number; startTs: number }>();
  for (const e of [...buffEvents].sort((a, b) => a.timestamp - b.timestamp)) {
    if (e.timestamp > deathTs) break;
    const id = e.abilityGameID;
    if (id == null) continue;
    switch (e.type) {
      case 'applybuff':
      case 'refreshbuff':
      case 'applybuffstack':
        active.set(id, { sourceID: e.sourceID, startTs: e.timestamp });
        break;
      case 'removebuff':
        active.delete(id);
        break;
      // removebuffstack: a stack dropped but the buff persists — leave active.
    }
  }
  return active;
}

/**
 * Enrich one `DeathReport` with the pre-death damage sequence, active/available survival tools,
 * and the full preventability rollup. Inputs are prepared by the server (events already scoped
 * to this death's window; casts already filtered).
 */
export function buildDeathDetail(args: {
  death: DeathReport;
  fightStart: number;
  deathTs: number; // report-relative ms
  damageEvents: WclEvent[]; // DamageTaken on the victim in the pre-death window
  buffEvents: WclEvent[]; // Buffs on the victim from fight start to death
  victimCasts: CooldownUse[]; // the victim's own tracked casts this pull
  externalsOnVictim: CooldownUse[]; // external casts targeting the victim this pull
  kit: AbilityDef[]; // taxonomy entries for the victim's class (defensive-kind only)
  resolveAbility: (id: number) => AbilityDef | { name?: string; icon?: string } | undefined;
  actorName: (id: number) => string | undefined;
}): DeathReport {
  const { death, fightStart, deathTs } = args;
  const deathOffset = death.offsetMs;

  // --- Pre-death damage sequence ---
  // The wider DamageTaken window (richer); falls back to the list-tier baseline (the table's
  // embedded lethal events) when the window is empty — e.g. a DoT/delayed death with no enemy
  // hit in the final seconds.
  let windowed: DamageTakenEntry[] = args.damageEvents
    .filter((e) => typeof e.amount === 'number' && e.abilityGameID != null)
    .map((e) => {
      const meta = e.abilityGameID != null ? args.resolveAbility(e.abilityGameID) : undefined;
      const offsetMs = Math.max(0, e.timestamp - fightStart);
      return {
        offsetMs,
        msBeforeDeath: Math.max(0, deathTs - e.timestamp),
        abilityId: e.abilityGameID!,
        abilityName: meta?.name ?? `#${e.abilityGameID}`,
        icon: iconSlug(meta?.icon),
        sourceName: e.sourceID != null ? args.actorName(e.sourceID) : undefined,
        amount: e.amount as number,
        unmitigated: typeof e.unmitigatedAmount === 'number' ? e.unmitigatedAmount : undefined,
        absorbed: typeof e.absorbed === 'number' ? e.absorbed : undefined,
        overkill: typeof e.overkill === 'number' ? e.overkill : undefined,
      };
    });
  // AoE/DoT can flood the window with tiny ticks; keep the biggest hits, then re-sort by time.
  if (windowed.length > MAX_RECENT_DAMAGE) {
    windowed = [...windowed].sort((a, b) => b.amount - a.amount).slice(0, MAX_RECENT_DAMAGE);
  }
  windowed.sort((a, b) => a.offsetMs - b.offsetMs);
  const recentDamage = windowed.length ? windowed : death.recentDamage;

  // --- Active survival tools (from auras) ---
  const active = activeBuffsAt(args.buffEvents, deathTs);
  const defenses: DefenseUse[] = [];
  const seen = new Set<number>();
  for (const [id, info] of active) {
    const def = args.kit.find((k) => k.id === id);
    if (!def) continue; // only taxonomy-known defensive buffs are relevant
    const kind = DEFENSE_KIND[def.category];
    if (!kind) continue;
    seen.add(id);
    const isExternal = kind === 'external' && info.sourceID != null && info.sourceID !== death.actorId;
    defenses.push({
      abilityId: id,
      name: def.name,
      icon: def.icon,
      kind,
      state: 'active',
      fromActorName: isExternal ? args.actorName(info.sourceID!) : undefined,
      remainingMs:
        def.durationSec != null ? Math.max(0, info.startTs + def.durationSec * 1000 - deathTs) : undefined,
    });
  }

  // Externals received via targeted casts (a second signal beyond auras).
  for (const c of args.externalsOnVictim) {
    if (seen.has(c.abilityId)) continue;
    const end = c.durationMs != null ? c.offsetMs + c.durationMs : c.offsetMs;
    if (c.offsetMs <= deathOffset && deathOffset <= end) {
      seen.add(c.abilityId);
      defenses.push({
        abilityId: c.abilityId,
        name: c.abilityName,
        icon: c.icon,
        kind: 'external',
        state: 'active',
        fromActorName: c.actorId !== death.actorId ? args.actorName(c.actorId) : undefined,
        remainingMs: c.durationMs != null ? Math.max(0, end - deathOffset) : undefined,
      });
    }
  }

  // --- Available-but-unused personal tools ---
  // Personal/immunity kit the victim could have pressed: off cooldown (or never used) and not
  // active. Restricted to the victim's own class — `args.kit` is class-agnostic (so externals
  // cast by other classes still resolve above), but "you had X available" must be the victim's.
  const personalKit = args.kit.filter(
    (k) =>
      (k.category === 'defensive_personal' || k.category === 'immunity') && k.class === death.class,
  );
  const castsById = new Map<number, number[]>();
  for (const c of args.victimCasts) {
    const list = castsById.get(c.abilityId);
    if (list) list.push(c.offsetMs);
    else castsById.set(c.abilityId, [c.offsetMs]);
  }
  for (const def of personalKit) {
    if (active.has(def.id)) continue; // currently active → handled above
    if (def.cooldownSec == null) continue; // cannot reason without a cooldown → stays "unknown"
    const casts = (castsById.get(def.id) ?? []).filter((o) => o <= deathOffset).sort((a, b) => a - b);
    const lastUse = casts.length ? casts[casts.length - 1]! : undefined;
    const offCd = lastUse == null || deathOffset - lastUse >= def.cooldownSec * 1000;
    if (offCd) {
      defenses.push({
        abilityId: def.id,
        name: def.name,
        icon: def.icon,
        kind: DEFENSE_KIND[def.category]!,
        state: 'available_unused',
        sinceLastUseMs: lastUse != null ? deathOffset - lastUse : undefined,
      });
    }
  }

  // --- Signals (full) ---
  // Keep the cheap signals (overkill/chip) and add the survival-audit ones.
  const signals: PreventabilitySignal[] = death.signals.filter(
    (s) => s.code === 'massive_overkill' || s.code === 'chip_death',
  );
  const availablePersonal = defenses.filter(
    (d) => d.state === 'available_unused' && d.kind === 'personal',
  );
  const availableImmunity = defenses.filter(
    (d) => d.state === 'available_unused' && d.kind === 'immunity',
  );
  const activePersonal = defenses.filter(
    (d) => d.state === 'active' && (d.kind === 'personal' || d.kind === 'immunity'),
  );
  const externalActive = defenses.some((d) => d.kind === 'external' && d.state === 'active');

  for (const d of availablePersonal) {
    signals.push({
      code: 'personal_defensive_unused',
      severity: 'warn',
      label: `${d.name} was available`,
      detail: d.sinceLastUseMs != null
        ? `Off cooldown — last used ${Math.round(d.sinceLastUseMs / 1000)}s before death.`
        : `Off cooldown — not used this pull.`,
    });
  }
  for (const d of availableImmunity) {
    signals.push({
      code: 'immunity_available',
      severity: 'warn',
      label: `${d.name} (immunity) was available`,
      detail: `An immunity was off cooldown and unused.`,
    });
  }
  if (activePersonal.length > 0) {
    signals.push({
      code: 'defensive_active_still_died',
      severity: 'info',
      label: `Defensive was active`,
      detail: `${activePersonal.map((d) => d.name).join(', ')} active at death — the damage exceeded it.`,
    });
  }
  if (!externalActive) {
    signals.push({
      code: 'no_external',
      severity: 'info',
      label: 'No external received',
      detail: `No external defensive (e.g. Pain Suppression / Sacrifice) was on the victim at death.`,
    });
  }

  // We can only assess personal-tool preventability if the victim's class has tracked personal
  // defensives. With none, stay honest: report `unknown` rather than a false verdict (SPEC §5).
  const kitEmpty = personalKit.length === 0;
  if (kitEmpty) {
    signals.push({
      code: 'limited_taxonomy',
      severity: 'info',
      label: `Limited taxonomy coverage`,
      detail: `No tracked personal defensives for ${death.class ?? 'this class'} — preventability can't be assessed.`,
    });
  }

  const preventability = rollup({
    kitEmpty,
    hasAvailablePersonal: availablePersonal.length > 0 || availableImmunity.length > 0,
    massiveOverkill: signals.some((s) => s.code === 'massive_overkill'),
    chip: signals.some((s) => s.code === 'chip_death'),
    noExternal: !externalActive,
  });

  return { ...death, recentDamage, defenses, signals, preventability, detailed: true };
}

function rollup(f: {
  kitEmpty: boolean;
  hasAvailablePersonal: boolean;
  massiveOverkill: boolean;
  chip: boolean;
  noExternal: boolean;
}): Preventability {
  if (f.kitEmpty) return 'unknown'; // can't assess the victim's personal tools
  if (f.hasAvailablePersonal) return 'likely'; // had a personal tool off cooldown
  if (f.massiveOverkill) return 'unlikely'; // one-shot with no available personal tool
  if (f.chip || f.noExternal) return 'partly'; // shared responsibility (healing/externals/pacing)
  return 'unlikely';
}

/** The defense kinds derived from taxonomy categories (for the server to pre-filter the kit). */
export function isDefenseCategory(category: AbilityDef['category']): boolean {
  return category in DEFENSE_KIND;
}
