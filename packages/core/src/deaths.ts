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
  DeathReport,
  EncounterDeaths,
} from './types.js';
import type { DeathRecord } from './normalize.js';
import { phaseLabel } from './phases.js';

import { createSurvivalAudit, observedBuilds, PRE_DEATH_WINDOW_MS, survivalAudit } from './survival.js';
export { isDefenseCategory, observedBuilds, PRE_DEATH_WINDOW_MS } from './survival.js';

/**
 * How many pre-death hits the strip surfaces — the *most recent* by time (comments.md #23). A
 * passive rot/DoT (e.g. Shattered Sky) is often the literal killing blow while the real cause is
 * the hit just before it; showing the last-N chronologically keeps that lethal hit visible
 * instead of burying it under a flood of identical DoT ticks (which keeping the biggest hits did).
 */
const RECENT_DAMAGE_COUNT = 5;
/** Max ability rows in the death-window damage breakdown. */
const TOP_SOURCES = 6;
/** A subset of the live WCL Deaths-table entry (verified against the API; `data` is opaque JSON). */
export interface WclDeathEntry {
  name: string;
  id: number; // report actor id
  guid?: number;
  type?: string; // class token, e.g. "Druid"
  icon?: string; // pull-scoped Class-Spec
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
  events?: EmbeddedEvent[]; // lethal sequence (typically 1–3 hits)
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

type EmbeddedEvent = WclEvent & {
  source?: { id?: number; name?: string };
  ability?: { name?: string; guid?: number; abilityIcon?: string };
};

type SpellLookup = (id: number) => { name?: string; icon?: string } | undefined;

type Impact = Pick<DamageTakenEntry, 'offsetMs' | 'amount' | 'overkill'>;

function compareImpacts(a: Impact, b: Impact) {
  return a.offsetMs - b.offsetMs || (a.overkill ?? 0) - (b.overkill ?? 0);
}

/**
 * A death save can intercept the original blow without overkill. Only a unique damaging hit at
 * the logged trigger time qualifies: fully absorbed duplicates at the same instant are common.
 * Callers first narrow to the marker's victim, life, spell and source.
 */
function impactEvidence<T extends Impact>(
  hits: T[], trigger?: number,
): { hit: T | undefined; tied: boolean } {
  if (trigger != null) {
    const matches = hits.filter((h) => h.offsetMs === trigger && h.amount > 0);
    return { hit: matches[0], tied: matches.length > 1 };
  }
  let last: T | undefined;
  let tied = false;
  for (const hit of hits) {
    if ((hit.overkill ?? 0) <= 0) continue;
    const rank = last ? compareImpacts(hit, last) : 1;
    if (rank > 0) {
      last = hit;
      tied = false;
    } else if (rank === 0) {
      tied = true;
    }
  }
  return { hit: last, tied };
}

export function fatalImpact<T extends Impact>(
  hits: T[], trigger?: number,
): T | undefined {
  const { hit, tied } = impactEvidence(hits, trigger);
  return tied ? undefined : hit;
}

function blowCandidates(hits: DamageTakenEntry[], kb: KillingBlow) {
  return hits.filter((h) => h.abilityId === kb.abilityId &&
    (kb.sourceId == null || h.sourceId == null || h.sourceId === kb.sourceId) &&
    (kb.sourceInstance == null || h.sourceInstance == null || h.sourceInstance === kb.sourceInstance));
}

function fatalHit(hits: DamageTakenEntry[], kb: KillingBlow, recap?: DamageTakenEntry[]) {
  const trigger = kb.deathSave ? kb.offsetMs : undefined;
  const scoped = impactEvidence(blowCandidates(hits, kb), trigger);
  if (!recap) return scoped;
  const embedded = impactEvidence(blowCandidates(recap, kb), trigger);
  if (!scoped.hit) return embedded;
  if (!embedded.hit) return scoped;

  // Only a tie at the winning rank matters. A death save fixes the rank at its trigger.
  const rank = trigger == null ? compareImpacts(scoped.hit, embedded.hit) : 0;
  if (rank !== 0) return rank > 0 ? scoped : embedded;
  return {
    hit: scoped.hit,
    tied: scoped.tied || embedded.tied || conflictingHits(scoped.hit, embedded.hit),
  };
}

/** Instant kills have a timestamp but no damage payload. A death save names the original impact. */
function instantKillTime(
  events: EmbeddedEvent[], fightStart: number,
  death: Pick<DeathReport, 'actorId' | 'pullId' | 'offsetMs' | 'previousDeathMs'>, kb: KillingBlow,
) {
  if (kb.deathSave) return undefined;
  const matches = events.filter((e) => e.type === 'instakill' && e.targetID === death.actorId &&
    (e.fight == null || e.fight === death.pullId) &&
    (e.ability?.guid ?? e.abilityGameID) === kb.abilityId &&
    (kb.sourceId == null || (e.sourceID ?? e.source?.id) === kb.sourceId) &&
    (kb.sourceInstance == null || e.sourceInstance === kb.sourceInstance) &&
    e.timestamp > fightStart + (death.previousDeathMs ?? -1) &&
    e.timestamp <= fightStart + death.offsetMs &&
    e.timestamp >= fightStart + death.offsetMs - PRE_DEATH_WINDOW_MS);
  return matches.length === 1 ? matches[0]!.timestamp - fightStart : undefined;
}

/** Missing fields in a shorter recap are fine. Contradictory values cannot identify one hit. */
function conflictingHits(a: DamageTakenEntry, b: DamageTakenEntry) {
  return (['sourceId', 'sourceInstance', 'amount', 'absorbed', 'unmitigated', 'overkill'] as const)
    .some((key) => a[key] != null && b[key] != null && a[key] !== b[key]);
}

function withoutHit(kb: KillingBlow): KillingBlow {
  const { amount, absorbed, unmitigated, overkill, offsetMs, ...blow } = kb;
  return kb.deathSave ? { ...blow, offsetMs } : blow;
}

function withHit(kb: KillingBlow, hit: DamageTakenEntry, keepMarkerSource = false): KillingBlow {
  return {
    ...kb,
    sourceId: keepMarkerSource ? kb.sourceId : hit.sourceId ?? kb.sourceId,
    sourceName: keepMarkerSource ? kb.sourceName : hit.sourceName ?? kb.sourceName,
    sourceInstance: keepMarkerSource ? kb.sourceInstance : hit.sourceInstance ?? kb.sourceInstance,
    offsetMs: hit.offsetMs,
    amount: hit.amount,
    absorbed: hit.absorbed,
    unmitigated: hit.unmitigated,
    overkill: hit.overkill,
  };
}

/** A trigger at or before this player's previous death belongs to an earlier life. */
export function deathSaveInLife(marker: DeathRecord | undefined, previousDeathMs: number | undefined) {
  const trigger = marker?.deathSaveOffsetMs;
  return trigger != null && trigger > (previousDeathMs ?? -1) ? trigger : undefined;
}

function resolveKillingBlow(
  entry: WclDeathEntry,
  fightStart: number,
  hits: DamageTakenEntry[],
  marker: DeathRecord | undefined,
  previousDeathMs: number | undefined,
  actorName: (id: number) => string | undefined,
  resolve?: SpellLookup,
): KillingBlow | undefined {
  const id = marker?.abilityId ?? entry.killingBlow?.guid;
  if (id == null) return undefined;
  const kb = entry.killingBlow?.guid === id ? entry.killingBlow : undefined;
  const live = resolve?.(id);
  const sourceId = marker?.killerId;
  const saved = deathSaveInLife(marker, previousDeathMs);
  const soleSource = entry.damage?.sources?.length === 1 ? entry.damage.sources[0]!.name : undefined;
  const blow: KillingBlow = {
    abilityId: id,
    abilityName: live?.name ?? kb?.name ?? `#${id}`,
    icon: iconSlug(live?.icon ?? kb?.abilityIcon),
    sourceInstance: marker?.killerInstance,
    offsetMs: saved,
    deathSave: saved != null
      ? (marker?.deathSaveAbilityId != null && resolve?.(marker.deathSaveAbilityId)?.name) || 'Death save'
      : undefined,
    sourceId,
    sourceName: sourceId != null ? actorName(sourceId) : soleSource,
  };
  const instant = instantKillTime(entry.events ?? [], fightStart, {
    actorId: entry.id, pullId: entry.fight, offsetMs: entry.timestamp - fightStart, previousDeathMs,
  }, blow);
  if (instant != null) return { ...blow, offsetMs: instant };
  const { hit, tied } = fatalHit(hits, blow);
  // Only the marker may narrow the source before detail checks for competing hits.
  return hit && !tied ? withHit(blow, hit, true) : blow;
}

/** Both streams can contain non-damage events and damage to other units. */
function damageHits(
  events: EmbeddedEvent[],
  fightStart: number,
  death: Pick<DeathReport, 'actorId' | 'pullId' | 'offsetMs'>,
  actorName: (id: number) => string | undefined,
  resolve?: SpellLookup,
): DamageTakenEntry[] {
  const hits: DamageTakenEntry[] = [];
  for (const e of events) {
    const id = e.ability?.guid ?? e.abilityGameID;
    const offsetMs = e.timestamp - fightStart;
    const msBeforeDeath = death.offsetMs - offsetMs;
    if (id == null || e.type !== 'damage' || typeof e.amount !== 'number' ||
        (e.amount === 0 && !e.absorbed && !e.overkill) ||
        (e.targetID != null && e.targetID !== death.actorId) ||
        (e.fight != null && e.fight !== death.pullId) ||
        offsetMs < 0 || msBeforeDeath < 0 || msBeforeDeath > PRE_DEATH_WINDOW_MS) continue;
    const meta = resolve?.(id);
    const sourceId = e.sourceID ?? e.source?.id;
    hits.push({
      offsetMs, msBeforeDeath, abilityId: id,
      abilityName: meta?.name ?? e.ability?.name ?? `#${id}`,
      icon: iconSlug(meta?.icon ?? e.ability?.abilityIcon),
      sourceId,
      sourceInstance: typeof e.sourceInstance === 'number' ? e.sourceInstance : undefined,
      sourceName: (sourceId != null ? actorName(sourceId) : undefined) ?? e.source?.name,
      amount: e.amount,
      unmitigated: e.unmitigatedAmount,
      absorbed: e.absorbed,
      overkill: e.overkill,
    });
  }
  // A stable display order for tied overkills does not select either one as lethal.
  return hits.sort((a, b) => compareImpacts(a, b) || (a.overkill ? (
    a.abilityId - b.abilityId || (a.sourceId ?? 0) - (b.sourceId ?? 0) ||
    (a.sourceInstance ?? 0) - (b.sourceInstance ?? 0) || a.amount - b.amount ||
    (a.absorbed ?? -1) - (b.absorbed ?? -1) || (a.unmitigated ?? -1) - (b.unmitigated ?? -1)
  ) : 0));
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
    note: "Dissonance is an unavoidable raid mechanic.",
  },
  {
    boss: LURA,
    ability: /terminate/i,
    note: "Terminate follows a raid-wide wipe.",
  },
  {
    boss: LURA,
    ability: /naaru['`’]?s lament/i,
    note: "Naaru's Lament follows a raid-wide wipe.",
  },
];

function noFaultNote(encounterName: string | undefined, kb: KillingBlow | undefined): string | undefined {
  if (!kb?.abilityName) return undefined;
  // The boss may be the WCL encounter name *or* the killing-blow source — an add/entity within a
  // larger pull (e.g. L'ura inside the "Midnight Falls" encounter). Match against either.
  const context = `${encounterName ?? ''} ${kb.sourceName ?? ''}`;
  return NO_FAULT_MECHANICS.find((m) => m.boss.test(context) && m.ability.test(kb.abilityName))?.note;
}

interface DeathListArgs {
  encounter: EncounterGroup;
  actors: Actor[];
  entriesByFight: Map<number, WclDeathEntry[]>;
  markersByFight?: Map<number, DeathRecord[]>;
  combatants?: WclEvent[];
  onlyPullId?: number;
  resolveAbility?: SpellLookup;
  /** All tracked casts per pull (for available-unused + external reasoning). */
  castsByFight: Map<number, CooldownUse[]>;
  /** Full taxonomy, including class and spec overrides. */
  kit: AbilityDef[];
  roleMap?: Map<number, Role>;
}

/** The list uses the same cast, death and combatant streams as the raid timelines. */
export function buildDeathList(args: DeathListArgs): EncounterDeaths {
  return buildDeathListWithEvidence(args).list;
}

/** Detail can recover a fatal hit missing from the list, so keep the full encounter lookup. */
export function buildDeathListWithEvidence(args: DeathListArgs) {
  const actorMap = new Map(args.actors.map((a) => [a.id, a]));
  const actorName = (id: number) => actorMap.get(id)?.name;
  const pullNumberById = new Map(args.encounter.pulls.map((f, i) => [f.id, i + 1]));

  const observedOn = observedBuilds(args.combatants ?? [], args.castsByFight, pullNumberById);
  const auditDeath = createSurvivalAudit(args.kit);
  const deaths: DeathReport[] = [];
  for (const fight of args.encounter.pulls) {
    if (args.onlyPullId != null && fight.id !== args.onlyPullId) continue;
    const markers = new Map((args.markersByFight?.get(fight.id) ?? [])
      .map((m) => [deathKey(fight.id, m.actorId, m.offsetMs), m]));
    const entries = new Map((args.entriesByFight.get(fight.id) ?? [])
      .filter((e) => e.fight === fight.id && e.timestamp >= fight.startTime && e.timestamp <= fight.endTime)
      .map((e) => [deathKey(fight.id, e.id, e.timestamp - fight.startTime), e]));
    // Keep skulls navigable even if a capped Deaths table omits a player.
    for (const [key, marker] of markers) {
      const actor = actorMap.get(marker.actorId);
      if (entries.has(key) || actor?.type !== 'Player') continue;
      entries.set(key, {
        id: marker.actorId, name: actor.name, fight: fight.id,
        timestamp: fight.startTime + marker.offsetMs,
      });
    }
    const casts = args.castsByFight.get(fight.id) ?? [];
    const previous = new Map<number, number>();
    for (const [key, e] of [...entries].sort((a, b) => a[1].timestamp - b[1].timestamp)) {
      const actor = actorMap.get(e.id);
      if (actor && actor.type !== 'Player') continue;
      const offsetMs = e.timestamp - fight.startTime;
      const previousDeathMs = previous.get(e.id);
      previous.set(e.id, offsetMs);
      const recentDamage = damageHits(e.events ?? [], fight.startTime,
        { actorId: e.id, pullId: fight.id, offsetMs }, actorName, args.resolveAbility)
        .filter((h) => h.offsetMs > (previousDeathMs ?? -1));
      const marker = markers.get(key);
      const kb = resolveKillingBlow(e, fight.startTime, recentDamage, marker, previousDeathMs, actorName, args.resolveAbility);
      const noFault = noFaultNote(args.encounter.name, kb);
      const cls = actor?.subType ?? e.type;
      const icon = e.icon?.replace(/\s+/g, '');
      const spec = cls && icon?.startsWith(`${cls}-`) ? icon.slice(cls.length + 1) : undefined;
      const base: DeathReport = {
        key,
        pullId: fight.id,
        pullNumber: pullNumberById.get(fight.id) ?? 0,
        actorId: e.id,
        name: e.name ?? actorMap.get(e.id)?.name ?? `#${e.id}`,
        class: cls,
        spec: spec || actor?.spec,
        previousDeathMs,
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
        recentDamage: kb?.deathSave ? recentDamage.filter((h) => h.offsetMs <= kb.offsetMs!) : recentDamage,
        defenses: [],
        signals: noFault ? [{ code: 'no_fault', severity: 'info', label: 'No-fault', detail: noFault }] : [],
        preventability: noFault ? 'no_fault' : 'unknown',
        detailed: false,
      };
      const audit = auditDeath({
        death: base,
        heroSpec: actor?.heroSpec,
        observedOn,
        victimCasts: casts.filter((c) => c.actorId === e.id),
        externalsOnVictim: casts.filter(
          (c) => c.category === 'defensive_external' && c.targetId === e.id,
        ),
        actorName,
      });
      deaths.push({ ...base, ...audit });
    }
  }

  deaths.sort((a, b) => a.pullNumber - b.pullNumber || a.offsetMs - b.offsetMs);
  const list: EncounterDeaths = {
    encounterID: args.encounter.encounterID,
    encounterName: args.encounter.name,
    latestPullId: args.encounter.pulls.at(-1)?.id,
    deaths,
    totalDeaths: deaths.length,
  };
  return { list, observedOn };
}

// ---------------------------------------------------------------------------
// Detail tier
// ---------------------------------------------------------------------------

/** Enrich a death with the last five hits and the defenses present at impact. */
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
  heroSpec?: string;
  encounterName: string;
  /**
   * Same-build presses on other pulls. The list withholds them while the fatal hit is unknown,
   * so a detail that recovers the hit needs the lookup itself.
   */
  observedOn?: ReturnType<typeof observedBuilds>;
}): DeathReport {
  const { death, fightStart } = args;

  const windowed = damageHits(args.damageEvents, fightStart, death, args.actorName, args.resolveAbility)
    .filter((h) => h.offsetMs > (death.previousDeathMs ?? -1));
  // Neither stream is guaranteed complete. Missing evidence permits fallback, ambiguity does not.
  const kb = death.killingBlow;
  const instant = kb && !kb.deathSave && kb.amount == null
    ? kb.offsetMs ?? instantKillTime(args.damageEvents, fightStart, death, kb) : undefined;
  const hits = windowed.length ? windowed : [...death.recentDamage];
  let killingBlow = kb;
  let fatal: DamageTakenEntry | undefined;
  if (kb && instant != null) {
    killingBlow = { ...kb, offsetMs: instant };
  } else if (kb) {
    const { hit, tied } = fatalHit(windowed, kb, death.recentDamage);
    if (tied) {
      killingBlow = withoutHit(kb);
    } else if (hit) {
      killingBlow = withHit(kb, hit);
      if (windowed.includes(hit)) fatal = hit;
      else if (windowed.length) hits.push(hit);
    }
  }
  const before = killingBlow?.deathSave ? hits.filter((h) => h.offsetMs <= killingBlow.offsetMs!) : hits;
  const recentDamage = before.sort((a, b) => a.offsetMs - b.offsetMs).slice(-RECENT_DAMAGE_COUNT);
  if (fatal && !recentDamage.includes(fatal)) recentDamage[0] = fatal;

  const impact = killingBlow?.offsetMs;
  const hit = impact == null || killingBlow?.amount == null ? undefined : args.damageEvents.find((e) =>
    e.type === 'damage' && e.timestamp === fightStart + impact && e.targetID === death.actorId &&
    (e.fight == null || e.fight === death.pullId) && e.abilityGameID === killingBlow?.abilityId &&
    (killingBlow?.sourceId == null || killingBlow.sourceId === e.sourceID) &&
    (killingBlow?.sourceInstance == null || killingBlow.sourceInstance === e.sourceInstance) &&
    e.overkill === killingBlow?.overkill && e.amount === killingBlow?.amount);
  const audit = survivalAudit({
    death: { ...death, killingBlow },
    victimCasts: args.victimCasts,
    externalsOnVictim: args.externalsOnVictim,
    kit: args.kit,
    heroSpec: args.heroSpec,
    observedOn: args.observedOn ?? ((_, id) => death.defenses.find((d) => d.abilityId === id)?.observedPull),
    auras: { fightStart, events: args.buffEvents, snapshot: typeof hit?.buffs === 'string' ? hit.buffs : undefined },
    actorName: args.actorName,
  });

  return {
    ...death,
    killingBlow,
    recentDamage,
    ...audit,
    detailed: true,
  };
}
