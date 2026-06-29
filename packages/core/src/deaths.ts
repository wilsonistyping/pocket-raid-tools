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
import { phaseLabel } from './phases.js';

/** How far back the pre-death damage strip looks. */
export const PRE_DEATH_WINDOW_MS = 10_000;
/**
 * How many pre-death hits the strip surfaces — the *most recent* by time (comments.md #23). A
 * passive rot/DoT (e.g. Shattered Sky) is often the literal killing blow while the real cause is
 * the hit just before it; showing the last-N chronologically keeps that lethal hit visible
 * instead of burying it under a flood of identical DoT ticks (which keeping the biggest hits did).
 */
const RECENT_DAMAGE_COUNT = 5;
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
  raid_dr: 'raid_cd',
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
  encounterID: number | undefined,
  phaseTransitions: Array<{ id: number; startTime: number }> | undefined,
  fightStart: number,
  deathTs: number,
): string | undefined {
  if (!phaseTransitions?.length) return undefined;
  let label: string | undefined;
  for (const pt of [...phaseTransitions].sort((a, b) => a.startTime - b.startTime)) {
    if (pt.startTime <= deathTs) label = phaseLabel(encounterID, pt.id);
    else break;
  }
  // A fight always starts in P1 even if the first transition is later.
  return label ?? (deathTs >= fightStart ? phaseLabel(encounterID, 1) : undefined);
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
      detail: `${kb.abilityName} hit for ${fmt(amount)} with ${fmt(overkill)} overkill.`,
    });
  } else if (amount > 0 && windowTotal > 0 && amount < windowTotal * CHIP_KILLINGBLOW_FRACTION) {
    out.push({
      code: 'chip_death',
      severity: 'warn',
      label: 'Accumulated damage',
      detail: `Killing blow was only ${fmt(amount)} of ${fmt(windowTotal)} taken.`,
    });
  }
  return out;
}

function fmt(n: number): string {
  if (n >= 1_000_000) return `${(n / 1_000_000).toFixed(1)}M`;
  if (n >= 1_000) return `${Math.round(n / 1_000)}k`;
  return `${Math.round(n)}`;
}

// ---------------------------------------------------------------------------
// Survival audit (shared by both tiers)
// ---------------------------------------------------------------------------

/**
 * Compute the survival audit (defenses + signals + preventability) for one death.
 *
 * Crucially this works from the **cast stream + taxonomy alone**, so the *list tier* produces a
 * real, filterable preventability — no buffs query needed. The reasoning is sound without auras
 * because a personal defensive that is *off cooldown* is necessarily *not currently active* (a
 * defensive's buff duration ≤ its cooldown). The detail tier passes `active` (from auras) only to
 * *display* currently-active tools and add the `defensive_active_still_died` note; it never changes
 * the available-but-unused verdict.
 */
function survivalAudit(opts: {
  death: DeathReport;
  deathTs: number;
  victimCasts: CooldownUse[];
  externalsOnVictim: CooldownUse[];
  kit: AbilityDef[];
  cheap: PreventabilitySignal[];
  active?: Map<number, { sourceID?: number; startTs: number }>;
  actorName?: (id: number) => string | undefined;
  /** Encounter name, for matching curated no-fault mechanics (e.g. Dissonance on L'ura). */
  encounterName?: string;
}): { defenses: DefenseUse[]; signals: PreventabilitySignal[]; preventability: Preventability } {
  const { death, deathTs } = opts;
  const deathOffset = death.offsetMs;
  const active = opts.active ?? new Map<number, { sourceID?: number; startTs: number }>();
  const actorName = opts.actorName ?? (() => undefined);

  const defenses: DefenseUse[] = [];
  const seen = new Set<number>();

  // Currently-active tools from auras (detail tier only).
  for (const [id, info] of active) {
    const def = opts.kit.find((k) => k.id === id);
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
      fromActorName: isExternal ? actorName(info.sourceID!) : undefined,
      remainingMs: def.durationSec != null ? Math.max(0, info.startTs + def.durationSec * 1000 - deathTs) : undefined,
    });
  }

  // Externals received via targeted casts active at death (works in both tiers).
  for (const c of opts.externalsOnVictim) {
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
        fromActorName: c.actorId !== death.actorId ? actorName(c.actorId) : undefined,
        remainingMs: c.durationMs != null ? Math.max(0, end - deathOffset) : undefined,
      });
    }
  }

  // Available-but-unused personal/immunity kit (victim's own class), off cooldown and not active.
  const personalKit = opts.kit.filter(
    (k) => (k.category === 'defensive_personal' || k.category === 'immunity') && k.class === death.class,
  );
  const castsById = new Map<number, number[]>();
  for (const c of opts.victimCasts) {
    const list = castsById.get(c.abilityId);
    if (list) list.push(c.offsetMs);
    else castsById.set(c.abilityId, [c.offsetMs]);
  }
  for (const def of personalKit) {
    if (active.has(def.id)) continue;
    if (def.cooldownSec == null) continue; // no cooldown known → can't reason → stays "unknown"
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

  // Signals = the cheap (table) signals + the survival-audit ones.
  const signals: PreventabilitySignal[] = [...opts.cheap];
  const availablePersonal = defenses.filter((d) => d.state === 'available_unused' && d.kind === 'personal');
  const availableImmunity = defenses.filter((d) => d.state === 'available_unused' && d.kind === 'immunity');
  const activePersonal = defenses.filter((d) => d.state === 'active' && (d.kind === 'personal' || d.kind === 'immunity'));
  const externalActive = defenses.some((d) => d.kind === 'external' && d.state === 'active');

  for (const d of availablePersonal) {
    signals.push({
      code: 'personal_defensive_unused',
      severity: 'warn',
      label: `${d.name} was available`,
      detail:
        d.sinceLastUseMs != null
          ? `Last used ${Math.round(d.sinceLastUseMs / 1000)}s before death.`
          : `Not used this pull.`,
    });
  }
  for (const d of availableImmunity) {
    signals.push({
      code: 'immunity_available',
      severity: 'warn',
      label: `${d.name} (immunity) was available`,
      detail:
        d.sinceLastUseMs != null
          ? `Last used ${Math.round(d.sinceLastUseMs / 1000)}s before death.`
          : `Not used this pull.`,
    });
  }
  if (activePersonal.length > 0) {
    signals.push({
      code: 'defensive_active_still_died',
      severity: 'info',
      label: `Defensive was active`,
      detail: `${activePersonal.map((d) => d.name).join(', ')} active at death; the hit still exceeded it.`,
    });
  }
  if (!externalActive) {
    signals.push({
      code: 'no_external',
      severity: 'info',
      label: 'No external received',
      detail: `No Pain Suppression, Sacrifice, or similar was active.`,
    });
  }

  // Honest about coverage: with no tracked personal defensives for the class, don't pass a verdict.
  const kitEmpty = personalKit.length === 0;
  if (kitEmpty) {
    signals.push({
      code: 'limited_taxonomy',
      severity: 'info',
      label: `Limited taxonomy coverage`,
      detail: `No tracked personal defensives for ${death.class ?? 'this class'} yet.`,
    });
  }

  const preventability = rollup({
    kitEmpty,
    hasAvailablePersonal: availablePersonal.length > 0 || availableImmunity.length > 0,
    massiveOverkill: signals.some((s) => s.code === 'massive_overkill'),
    chip: signals.some((s) => s.code === 'chip_death'),
    noExternal: !externalActive,
  });

  // No-fault override: some mechanics are unsurvivable by design (a raid-wide wipe someone else
  // triggered), so the verdict is its own `no_fault` category — never lumped with `unlikely`. The
  // tool-availability signals are dropped here: "X was available" would wrongly imply the victim
  // could have saved themselves, so the only "Why" is the curated note.
  const nf = noFaultNote(opts.encounterName, death.killingBlow);
  if (nf) {
    return {
      defenses,
      signals: [{ code: 'no_fault', severity: 'info', label: 'No-fault death', detail: nf }],
      preventability: 'no_fault',
    };
  }

  return { defenses, signals, preventability };
}

/**
 * Curated no-fault mechanics: a death to this ability on this encounter is inherently unsurvivable
 * (a raid-wide wipe someone else triggered), so the verdict is its own `no_fault` category
 * regardless of tools held. Matched by name against the encounter + killing blow (a
 * community-sourced fact, never model memory).
 *
 * L'ura is fought as the "Midnight Falls" encounter, and her wipe mechanics are attributed either
 * to the boss unit ("L'ura") or to "Environment" (e.g. ~3/4 of Naaru's Lament deaths). Matching the
 * source alone would miss the Environment-sourced ones, so the boss matcher also accepts the
 * encounter name — the killing-blow ability regex keeps the match specific to L'ura's mechanics.
 */
const LURA = /l['`’]?ura|midnight falls/i;
const NO_FAULT_MECHANICS: Array<{ boss: RegExp; ability: RegExp; note: string }> = [
  {
    boss: LURA,
    ability: /dissonance/i,
    note: "Dissonance on L'ura is unavoidable; counted as a no-fault death.",
  },
  {
    boss: LURA,
    ability: /terminate/i,
    note: "Terminate on L'ura follows a raid-wide wipe from someone else failing a mechanic; who it kills first is luck, not the victim's fault. Counted as a no-fault death.",
  },
  {
    boss: LURA,
    ability: /naaru['`’]?s lament/i,
    note: "Naaru's Lament on L'ura follows a raid-wide wipe from someone else failing a mechanic; who it kills first is luck, not the victim's fault. Counted as a no-fault death.",
  },
];

function noFaultNote(encounterName: string | undefined, kb: KillingBlow | undefined): string | undefined {
  if (!kb?.abilityName) return undefined;
  // The boss may be the WCL encounter name *or* the killing-blow source — an add/entity within a
  // larger pull (e.g. L'ura inside the "Midnight Falls" encounter). Match against either.
  const context = `${encounterName ?? ''} ${kb.sourceName ?? ''}`;
  return NO_FAULT_MECHANICS.find((m) => m.boss.test(context) && m.ability.test(kb.abilityName))?.note;
}

function rollup(f: {
  kitEmpty: boolean;
  hasAvailablePersonal: boolean;
  massiveOverkill: boolean;
  chip: boolean;
  noExternal: boolean;
}): Preventability {
  if (f.kitEmpty) return 'unknown'; // can't assess the victim's personal tools
  // A "massive overkill" hit dealt ≥2× the player's remaining HP, so even a personal defensive
  // (≤50% DR) wouldn't have saved them — having one available makes it only *partly* on the player.
  if (f.massiveOverkill) return f.hasAvailablePersonal ? 'partly' : 'unlikely';
  if (f.hasAvailablePersonal) return 'likely'; // had a personal tool off cooldown on a survivable hit
  if (f.chip || f.noExternal) return 'partly'; // shared responsibility (healing/externals/pacing)
  return 'unlikely';
}

// ---------------------------------------------------------------------------
// List tier
// ---------------------------------------------------------------------------

/**
 * Build the encounter death list from per-fight WCL Deaths-table entries plus the (cached) cast
 * stream. Computes the real, filterable preventability from casts + taxonomy; the detail tier later
 * refines active-defense display and the pre-death damage window.
 */
export function buildDeathList(args: {
  encounter: EncounterGroup;
  actors: Actor[];
  entriesByFight: Map<number, WclDeathEntry[]>;
  /** All tracked casts per pull (for available-unused + external reasoning). */
  castsByFight: Map<number, CooldownUse[]>;
  /** Full defense kit (class-agnostic); survivalAudit filters personal tools to the victim's class. */
  kit: AbilityDef[];
  roleMap?: Map<number, Role>;
}): EncounterDeaths {
  const actorMap = new Map(args.actors.map((a) => [a.id, a]));
  const actorName = (id: number) => actorMap.get(id)?.name;
  const pullNumberById = new Map(args.encounter.pulls.map((f, i) => [f.id, i + 1]));

  const deaths: DeathReport[] = [];
  for (const fight of args.encounter.pulls) {
    const entries = args.entriesByFight.get(fight.id) ?? [];
    const casts = args.castsByFight.get(fight.id) ?? [];
    for (const e of entries) {
      const offsetMs = Math.max(0, e.timestamp - fight.startTime);
      const kb = resolveKillingBlow(e);
      const base: DeathReport = {
        key: deathKey(fight.id, e.id, offsetMs),
        pullId: fight.id,
        pullNumber: pullNumberById.get(fight.id) ?? 0,
        actorId: e.id,
        name: e.name ?? actorMap.get(e.id)?.name ?? `#${e.id}`,
        class: actorMap.get(e.id)?.subType ?? e.type,
        spec: actorMap.get(e.id)?.spec,
        role: args.roleMap?.get(e.id),
        offsetMs,
        phase: phaseAt(
          args.encounter.encounterID,
          fight.phaseTransitions,
          fight.startTime,
          e.timestamp,
        ),
        killingBlow: kb,
        damageBreakdown: damageBreakdown(e),
        // Baseline pre-death sequence from the table's embedded lethal events (always present);
        // the detail tier enriches this with the wider DamageTaken window.
        recentDamage: lethalDamage(e, fight.startTime, e.timestamp, actorName),
        defenses: [],
        signals: [],
        preventability: 'unknown',
        detailed: false,
      };
      const audit = survivalAudit({
        death: base,
        deathTs: e.timestamp,
        victimCasts: casts.filter((c) => c.actorId === e.id),
        externalsOnVictim: casts.filter(
          (c) => c.category === 'defensive_external' && c.targetId === e.id && c.actorId !== e.id,
        ),
        kit: args.kit,
        cheap: cheapSignals(kb, e.damage?.total ?? 0),
        actorName,
        encounterName: args.encounter.name,
      });
      deaths.push({ ...base, signals: audit.signals, preventability: audit.preventability });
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
 * Enrich one `DeathReport` with the pre-death damage sequence and the buff-refined survival audit.
 * The available-but-unused verdict already came from the list tier (casts + taxonomy); here the
 * aura window adds currently-active tools, the `defensive_active_still_died` note, and the wider
 * damage window. Inputs are prepared by the server (events scoped to this death; casts filtered).
 */
export function buildDeathDetail(args: {
  death: DeathReport;
  fightStart: number;
  deathTs: number; // report-relative ms
  damageEvents: WclEvent[]; // DamageTaken on the victim in the pre-death window
  buffEvents: WclEvent[]; // Buffs on the victim from fight start to death
  victimCasts: CooldownUse[]; // the victim's own tracked casts this pull
  externalsOnVictim: CooldownUse[]; // external casts targeting the victim this pull
  kit: AbilityDef[]; // full defense kit (class-agnostic)
  resolveAbility: (id: number) => AbilityDef | { name?: string; icon?: string } | undefined;
  actorName: (id: number) => string | undefined;
  encounterName: string; // for matching curated no-fault mechanics
}): DeathReport {
  const { death, fightStart, deathTs } = args;

  // --- Pre-death damage sequence ---
  // The wider DamageTaken window (richer); falls back to the list-tier baseline (the table's
  // embedded lethal events) when the window is empty — e.g. a DoT/delayed death with no enemy
  // hit in the final seconds.
  let windowed: DamageTakenEntry[] = args.damageEvents
    .filter((e) => typeof e.amount === 'number' && e.abilityGameID != null)
    .map((e) => {
      const meta = e.abilityGameID != null ? args.resolveAbility(e.abilityGameID) : undefined;
      return {
        offsetMs: Math.max(0, e.timestamp - fightStart),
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
  // Keep the *most recent* hits by time, not the biggest (comments.md #23): a rot/DoT killing
  // blow shouldn't bury the lethal hit that came just before it under a flood of identical ticks.
  windowed.sort((a, b) => a.offsetMs - b.offsetMs);
  if (windowed.length > RECENT_DAMAGE_COUNT) windowed = windowed.slice(-RECENT_DAMAGE_COUNT);
  const recentDamage = windowed.length ? windowed : death.recentDamage;

  const audit = survivalAudit({
    death,
    deathTs,
    victimCasts: args.victimCasts,
    externalsOnVictim: args.externalsOnVictim,
    kit: args.kit,
    cheap: death.signals.filter((s) => s.code === 'massive_overkill' || s.code === 'chip_death'),
    active: activeBuffsAt(args.buffEvents, deathTs),
    actorName: args.actorName,
    encounterName: args.encounterName,
  });

  return {
    ...death,
    recentDamage,
    defenses: audit.defenses,
    signals: audit.signals,
    preventability: audit.preventability,
    detailed: true,
  };
}

/** The defense kinds derived from taxonomy categories (for the server to pre-filter the kit). */
export function isDefenseCategory(category: AbilityDef['category']): boolean {
  return category in DEFENSE_KIND;
}
