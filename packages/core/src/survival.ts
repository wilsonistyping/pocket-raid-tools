import type {
  AbilityDef, CooldownUse, DeathReport, DefenseKind, DefenseUse, PreventabilitySignal, WclEvent,
} from './types.js';
import type { WclTalentSelection } from './talents.js';
import { eligibleKit, type KitAbility } from './kit.js';

export const PRE_DEATH_WINDOW_MS = 10_000;

const DEFENSE_KIND: Partial<Record<AbilityDef['category'], DefenseKind>> = {
  defensive_personal: 'personal', immunity: 'immunity', defensive_external: 'external', raid_dr: 'raid_cd',
};

// Forbearance (25771) affects the recipient for 30s. WCL can clear it 1ms before the
// killing blow, so use the cast only to withhold a Divine Shield readiness suggestion.
// https://www.wowhead.com/spell=25771/forbearance
const FORBEARANCE_EXTERNALS = new Set([1022, 204018, 633]); // Protection, Spellwarding, Lay on Hands
const FORBEARANCE_MS = 30_000;

// Aura IDs from paired WCL casts and victim buff streams. These are effects, never extra presses.
const BUFF_FOR_CAST = new Map([
  [97462, 97463], // Rallying Cry
  [115203, 120954], // Fortifying Brew
  [198589, 212800], // Blur
  [51052, 145629], // Anti-Magic Zone
]);

export function isDefenseCategory(category: AbilityDef['category']): boolean {
  return category in DEFENSE_KIND;
}

/**
 * A talent entry is not a spell id, and a selected talent may replace another button. Use a
 * successful press by this actor on an identical spec + talent build as evidence of ownership.
 * Missing combatant info never licenses borrowing a spell from a different pull.
 */
export function observedBuilds(
  combatants: WclEvent[], casts: Map<number, CooldownUse[]>, pullNumbers: Map<number, number>,
) {
  const builds = new Map<string, string>();
  const observations = new Map<string, Map<number, Set<number>>>();
  for (const e of combatants) {
    if (e.type !== 'combatantinfo' || e.sourceID == null || e.fight == null ||
        typeof e.specID !== 'number' || !Array.isArray(e.talentTree) || !e.talentTree.length) continue;
    const choices = e.talentTree as WclTalentSelection[];
    if (choices.some((c) => !c || !Number.isInteger(c.nodeID) || !Number.isInteger(c.id) || !Number.isInteger(c.rank))) continue;
    const build = choices.map((c) => `${c.nodeID}/${c.id}/${c.rank}`).sort().join(',');
    builds.set(`${e.fight}:${e.sourceID}`, `${e.sourceID}:${e.specID}:${build}`);
  }
  for (const [fight, uses] of casts) {
    const number = pullNumbers.get(fight);
    if (number == null) continue;
    for (const c of uses) {
      const key = builds.get(`${fight}:${c.actorId}`);
      if (!key) continue;
      let spells = observations.get(key);
      if (!spells) observations.set(key, spells = new Map());
      let pulls = spells.get(c.abilityId);
      if (!pulls) spells.set(c.abilityId, pulls = new Set());
      pulls.add(number);
    }
  }
  return (death: DeathReport, id: number): number | undefined => {
    const build = builds.get(`${death.pullId}:${death.actorId}`);
    if (!build) return undefined;
    const pulls = observations.get(build)?.get(id);
    if (pulls) for (const n of pulls) if (n !== death.pullNumber) return n;
    return undefined;
  };
}

interface AuditArgs {
  death: DeathReport;
  kit: readonly AbilityDef[];
  victimCasts: CooldownUse[];
  externalsOnVictim: CooldownUse[];
  actorName: (id: number) => string | undefined;
  heroSpec?: string;
  observedOn?: ReturnType<typeof observedBuilds>;
  auras?: { fightStart: number; events: WclEvent[]; snapshot?: string };
}

// Life Cocoon can be self-cast and Obsidian Scales can come from an ally. Only the
// source on this cast or aura establishes who helped. Environment (-1) is anonymous.
function defenseOrigin(
  kind: DefenseKind, rawSource: number | undefined, victimId: number, actorName: AuditArgs['actorName'],
) {
  const fromActorId = rawSource != null && rawSource > 0 ? rawSource : undefined;
  const self = fromActorId === victimId;
  if (kind === 'personal' || kind === 'immunity' || kind === 'external') {
    if (fromActorId == null) kind = 'unknown';
    else if (!self) kind = 'external';
    else if (kind === 'external') kind = 'personal';
  }
  return { kind, fromActorId, fromActorName: fromActorId != null && !self ? actorName(fromActorId) : undefined };
}

function activeDefenses({ death, kit, auras, actorName }: AuditArgs) {
  const active = new Map<number, Set<number>>();
  const defenses: DefenseUse[] = [];
  if (!auras) return { active, defenses };
  const ts = auras.fightStart + (death.killingBlow?.offsetMs ?? death.offsetMs);
  const since = auras.fightStart + (death.previousDeathMs ?? -1);
  const byId = new Map<number, AbilityDef>();
  for (const def of kit) {
    if (!isDefenseCategory(def.category)) continue;
    byId.set(def.id, def);
    for (const id of def.aliases ?? []) byId.set(id, def);
    const buff = BUFF_FOR_CAST.get(def.id);
    if (buff != null) byId.set(buff, def);
  }
  const snapshot = new Set<number>();
  for (const token of auras.snapshot?.split('.') ?? []) {
    const def = byId.get(Number(token));
    if (def) snapshot.add(def.id);
  }
  const live = new Map<string, WclEvent>();
  // A removal and reapplication at the same timestamp leave the new aura up.
  const ordered = [...auras.events].sort((a, b) => a.timestamp - b.timestamp ||
    Number(b.type === 'removebuff') - Number(a.type === 'removebuff'));
  for (const e of ordered) {
    if (e.timestamp > ts) break;
    if (e.timestamp <= since || e.targetID !== death.actorId ||
        (e.fight != null && e.fight !== death.pullId) || e.abilityGameID == null) continue;
    const def = byId.get(e.abilityGameID);
    if (!def) continue;
    const key = `${e.abilityGameID}:${e.sourceID}`;
    if (['applybuff', 'refreshbuff', 'applybuffstack'].includes(e.type)) {
      live.set(key, e);
    } else if (e.type === 'removebuff') {
      // WCL may clear auras 1 ms before impact. Only the hit snapshot confirms cleanup.
      if (ts - e.timestamp <= 1 && snapshot.has(def.id)) live.set(key, e);
      else live.delete(key);
    }
  }
  // Aliases and refreshes describe the same defense, but different casters are distinct.
  for (const id of snapshot) active.set(id, new Set());
  for (const e of live.values()) {
    const id = byId.get(e.abilityGameID!)!.id;
    let sources = active.get(id);
    if (!sources) active.set(id, sources = new Set());
    if (e.sourceID != null && e.sourceID > 0) sources.add(e.sourceID);
  }
  for (const [id, sources] of [...active].sort(([a], [b]) => a - b)) {
    const def = byId.get(id)!;
    for (const source of sources.size ? [...sources].sort((a, b) => a - b) : [undefined]) {
      defenses.push({
        abilityId: id, name: def.name, icon: def.icon, state: 'active',
        ...defenseOrigin(DEFENSE_KIND[def.category]!, source, death.actorId, actorName),
      });
    }
  }
  return { active, defenses };
}

/** Only eligibility is shared. The kit includes names and icons from this report. */
export function createSurvivalAudit(kit: readonly AbilityDef[]) {
  const defs = new Map(kit.map((d) => [d.id, d]));
  const bySpec = new Map<string, readonly KitAbility[]>();
  return (opts: Omit<AuditArgs, 'kit'>) => {
    const { death, heroSpec } = opts;
    const selection = { className: death.class ?? '', specName: death.spec ?? '', heroSpec };
    const key = JSON.stringify(selection);
    let eligible = bySpec.get(key);
    if (!eligible) {
      eligible = eligibleKit(kit, selection);
      bySpec.set(key, eligible);
    }
    return audit({ ...opts, kit }, defs, eligible);
  };
}

export function survivalAudit(opts: AuditArgs) {
  return createSurvivalAudit(opts.kit)(opts);
}

// Only two known, distinct sources prove a press is separate from the active aura.
function coveredByAura(sources: ReadonlySet<number>, actorId: number) {
  return sources.size === 0 || actorId <= 0 || sources.has(actorId);
}

/** Casts establish use. Neither a nominal duration nor a base cooldown establishes aura state. */
function audit(
  opts: AuditArgs, defs: ReadonlyMap<number, AbilityDef>, eligible: readonly KitAbility[],
): Pick<DeathReport, 'defenses' | 'signals'> {
  const { death, victimCasts, externalsOnVictim, actorName } = opts;
  const impact = death.killingBlow?.offsetMs ?? death.offsetMs;
  const { active, defenses } = activeDefenses(opts);
  const spec = death.spec ?? '';
  const lastUse = new Map<number, number>();
  for (const c of victimCasts) {
    if (c.actorId !== death.actorId || c.pullId !== death.pullId || c.offsetMs > impact) continue;
    lastUse.set(c.abilityId, Math.max(lastUse.get(c.abilityId) ?? 0, c.offsetMs));
  }
  for (const a of eligible) {
    const def = defs.get(a.abilityId)!;
    const kind = DEFENSE_KIND[a.category];
    if (kind !== 'personal' && kind !== 'immunity') continue;
    if (def.heroSpec && def.heroSpec !== opts.heroSpec) continue;
    const used = lastUse.get(def.id);
    const sources = active.get(def.id);
    if (sources && (coveredByAura(sources, death.actorId) || used == null || impact - used > PRE_DEATH_WINDOW_MS)) continue;
    const sinceLastUseMs = used != null ? impact - used : undefined;
    const cooldownMs = def.cooldownSec && def.cooldownSec > 0 ? def.cooldownSec * 1000 : undefined;
    const observedPull = used == null ? opts.observedOn?.(death, def.id) : undefined;
    const recentForbearanceCast = def.id === 642 && externalsOnVictim.some((c) =>
      c.pullId === death.pullId && c.targetId === death.actorId && FORBEARANCE_EXTERNALS.has(c.abilityId) &&
      c.offsetMs > (death.previousDeathMs ?? -1) && c.offsetMs <= impact && impact - c.offsetMs < FORBEARANCE_MS);
    // An instant kill gives us timing, but no evidence a defensive could have helped.
    // A Healthstone press doesn't establish inventory, even for a Warlock.
    const possible = !sources && !recentForbearanceCast && death.preventability !== 'no_fault' &&
      !!spec && death.killingBlow?.offsetMs != null &&
      (death.killingBlow.amount != null || death.killingBlow.deathSave != null) &&
      def.category !== 'consumable' && def.id !== 452930 && cooldownMs != null &&
      (sinceLastUseMs != null ? sinceLastUseMs >= cooldownMs : observedPull != null);
    // A press in a previous life still informs cooldown math, but isn't a defense used this life.
    if (!possible && (sinceLastUseMs == null || used! <= (death.previousDeathMs ?? -1) ||
        (cooldownMs == null && sinceLastUseMs > PRE_DEATH_WINDOW_MS))) continue;
    defenses.push({
      abilityId: def.id, name: def.name, icon: def.icon, kind,
      state: possible ? 'possible' : 'cast', sinceLastUseMs, cooldownMs, observedPull,
    });
  }
  for (const c of externalsOnVictim) {
    if (c.category !== 'defensive_external' || c.targetId !== death.actorId || c.pullId !== death.pullId ||
        c.offsetMs <= (death.previousDeathMs ?? -1) || c.offsetMs > impact ||
        impact - c.offsetMs > PRE_DEATH_WINDOW_MS) continue;
    const sources = active.get(c.abilityId);
    if (sources && coveredByAura(sources, c.actorId)) continue;
    defenses.push({
      abilityId: c.abilityId, name: c.abilityName, icon: c.icon, state: 'cast',
      ...defenseOrigin('external', c.actorId, death.actorId, actorName),
      sinceLastUseMs: impact - c.offsetMs,
    });
  }
  const signals: PreventabilitySignal[] = death.signals.filter((s) => s.code === 'no_fault');
  for (const d of defenses) {
    if (d.state === 'possible') {
      signals.push({
        code: 'possible_defensive', severity: 'info', label: `${d.name} may have been ready`,
        detail: d.observedPull != null
          ? `Used on pull ${d.observedPull} with the same talents. No cast before this hit.`
          : `Used ${Math.floor(d.sinceLastUseMs! / 1000)}s before impact. Base cooldown ${d.cooldownMs! / 1000}s.`,
      });
    } else if (d.state === 'active') {
      signals.push({ code: 'defensive_active', severity: 'info', label: `${d.name} was active`, detail: d.fromActorName });
    }
  }
  if (death.preventability !== 'no_fault' && !defenses.some((d) => d.state === 'possible')) {
    signals.push({ code: 'readiness_unknown', severity: 'info', label: 'Defensive readiness unknown' });
  }
  return { defenses, signals };
}
