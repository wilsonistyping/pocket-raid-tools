import type {
  Actor,
  AffixRef,
  Fight,
  KeystoneInfo,
  KeystoneResult,
  Role,
  EncounterGroup,
  SegmentMarker,
  WclEvent,
  AbilityDef,
  CooldownUse,
  PlayerPullTimeline,
  EncounterCooldownTimeline,
  DamageTakenMark,
  DamageMechanic,
  EncounterDamageTimeline,
} from './types.js';
import { CATEGORY_TO_LANE, MYTHIC_PLUS_DIFFICULTY } from './types.js';
import type { BossAbilityDef } from './bossAbilities.js';
import { phaseLabel } from './phases.js';
import { PRE_DEATH_WINDOW_MS } from './survival.js';

/** Resolve a spellID to its taxonomy entry (server backs this with SQLite + the seed). */
export type AbilityResolver = (abilityId: number) => AbilityDef | undefined;

/** Resolve a spellID to its tracked boss-ability entry (name/icon may be WCL-overridden upstream). */
export type BossAbilityResolver = (abilityId: number) => BossAbilityDef | undefined;

/** A normalized death within a pull. */
export interface DeathRecord {
  actorId: number;
  offsetMs: number;
  killerId?: number;
  killerInstance?: number;
  abilityId?: number;
  /** Trigger of a recorded death save, before the eventual death (e.g. Shroud of Purgatory). */
  deathSaveOffsetMs?: number;
  deathSaveAbilityId?: number;
}

export function deathRecord(event: WclEvent, start: number): DeathRecord | undefined {
  if (event.type !== 'death' || event.targetID == null) return undefined;
  const trigger = event.deathSaveTime;
  // The detail tier reads only the window before the death, so an earlier trigger has no hit to name.
  const delayed = typeof trigger === 'number' && trigger >= start && trigger <= event.timestamp &&
    event.timestamp - trigger <= PRE_DEATH_WINDOW_MS;
  return {
    actorId: event.targetID,
    offsetMs: Math.max(0, event.timestamp - start),
    killerId: typeof event.killerID === 'number' ? event.killerID : undefined,
    killerInstance: typeof event.killerInstance === 'number' ? event.killerInstance : undefined,
    abilityId: typeof event.killingAbilityGameID === 'number' ? event.killingAbilityGameID : undefined,
    deathSaveOffsetMs: delayed ? trigger - start : undefined,
    deathSaveAbilityId: delayed && typeof event.deathSaveAbilityGameID === 'number' ? event.deathSaveAbilityGameID : undefined,
  };
}

/** True when a fight is a Mythic+ keystone run (one long fight per run; SPEC-MPLUS §3). */
export function isKeystoneFight(fight: Pick<Fight, 'difficulty'>): boolean {
  return fight.difficulty === MYTHIC_PLUS_DIFFICULTY;
}

/**
 * Group a report's fights into encounters (encounterID > 0 are real bosses; 0 = trash).
 * WCL shares one encounterID across difficulties, so the key is `(encounterID, difficulty)`:
 * a Heroic kill and Mythic prog of the same boss are separate groups, never one pull list.
 * Keystone runs carry a synthetic per-dungeon encounterID (verified live), so runs of one
 * dungeon group exactly like pulls of one boss; the group is marked `kind: 'dungeon'`.
 */
export function groupFightsByEncounter(fights: Fight[]): EncounterGroup[] {
  const byKey = new Map<string, EncounterGroup>();
  for (const f of fights) {
    if (f.encounterID === 0) continue; // skip trash for the encounter view
    const key = `${f.encounterID}:${f.difficulty ?? ''}`;
    let group = byKey.get(key);
    if (!group) {
      group = {
        encounterID: f.encounterID,
        difficulty: f.difficulty ?? null,
        name: f.name,
        kind: isKeystoneFight(f) ? 'dungeon' : 'raid',
        pulls: [],
      };
      byKey.set(key, group);
    }
    group.pulls.push(f);
  }
  for (const g of byKey.values()) g.pulls.sort((a, b) => a.startTime - b.startTime);
  return [...byKey.values()];
}

/**
 * The encounter group for `(encounterID, difficulty)`. With no difficulty (a link from before
 * groups split by difficulty), the highest difficulty pulled wins: the progression one.
 */
export function findEncounterGroup<G extends Pick<EncounterGroup, 'encounterID' | 'difficulty'>>(
  groups: readonly G[],
  encounterID: number,
  difficulty?: number | null,
): G | undefined {
  const same = groups.filter((g) => g.encounterID === encounterID);
  if (difficulty != null) return same.find((g) => g.difficulty === difficulty);
  return same.reduce<G | undefined>((best, g) => (!best || (g.difficulty ?? 0) > (best.difficulty ?? 0) ? g : best), undefined);
}

/** m:ss for run/segment durations (runs exceed an hour never; keys cap ~45 min). */
function fmtMinSec(ms: number): string {
  const totalSec = Math.round(ms / 1000);
  const m = Math.floor(totalSec / 60);
  const s = totalSec % 60;
  return `${m}:${String(s).padStart(2, '0')}`;
}

/**
 * How a keystone run ended. `kill` means completed; `keystoneBonus >= 1` means the timer
 * was beaten. A completed-over-timer run is asserted-but-unobserved (SPEC-MPLUS §3), so the
 * kill-without-bonus case maps to 'over' defensively. Undefined for non-keystone fights.
 */
export function keystoneResult(
  fight: Pick<Fight, 'difficulty' | 'kill' | 'keystoneBonus'>,
): KeystoneResult | undefined {
  if (!isKeystoneFight(fight)) return undefined;
  if (!fight.kill) return 'depleted';
  return (fight.keystoneBonus ?? 0) >= 1 ? 'timed' : 'over';
}

/** Human label for a pull, e.g. "Pull 3 — Kill" or "Pull 7 — Wipe (42%)". */
export function pullLabel(fight: Fight, pullNumber: number): string {
  if (isKeystoneFight(fight)) return runLabel(fight, pullNumber);
  if (fight.kill) return `Pull ${pullNumber} — Kill`;
  const pct = fight.bossPercentage ?? fight.fightPercentage;
  return pct == null ? `Pull ${pullNumber} — Wipe` : `Pull ${pullNumber} — Wipe (${pct}%)`;
}

/** Human label for a keystone run, e.g. "Run 2 · +22 Timed (27:47)" or "Run 1 · +22 Depleted". */
export function runLabel(fight: Fight, runNumber: number): string {
  const key = fight.keystoneLevel != null ? `+${fight.keystoneLevel} ` : '';
  const result = keystoneResult(fight);
  const clear = fight.keystoneTime != null ? ` (${fmtMinSec(fight.keystoneTime)})` : '';
  const outcome = result === 'timed' ? 'Timed' : result === 'over' ? 'Over timer' : 'Depleted';
  return `Run ${runNumber} · ${key}${outcome}${clear}`;
}

/**
 * The phase number the raid reached in a fight — the last mid-fight transition's id, or 1 when
 * there were none. Mirrors the `pt.startTime > fight.startTime` filter used to build a pull's
 * `phases` (see `buildEncounterCooldownTimeline`), so the overview and the timeline agree on
 * which phase a pull got to. Works straight off raw `fight.phaseTransitions`, before the timeline
 * (which needs a per-encounter event fetch) is built.
 */
export function reachedPhaseId(fight: Pick<Fight, 'startTime' | 'phaseTransitions'>): number {
  const mid = (fight.phaseTransitions ?? []).filter((pt) => pt.startTime > fight.startTime);
  return mid.length ? Math.max(...mid.map((pt) => pt.id)) : 1;
}

/**
 * Normalize raw "cast" events for a single pull into tracked CooldownUse markers.
 *
 * We key off `type === "cast"` (the successful press). Cast-time spells also emit
 * "begincast"; we ignore those so each press shows once at completion. Unknown or
 * untracked abilities are dropped.
 */
export function normalizeCasts(
  events: WclEvent[],
  opts: { pullId: number; pullStart: number; resolve: AbilityResolver },
): CooldownUse[] {
  const out: CooldownUse[] = [];
  for (const e of events) {
    if (e.type !== 'cast') continue;
    if (e.sourceID == null || e.abilityGameID == null) continue;
    const def = opts.resolve(e.abilityGameID);
    if (!def) continue;
    out.push({
      pullId: opts.pullId,
      actorId: e.sourceID,
      abilityId: def.id,
      abilityName: def.name,
      category: def.category,
      lane: CATEGORY_TO_LANE[def.category],
      offsetMs: Math.max(0, e.timestamp - opts.pullStart),
      durationMs: def.durationSec != null ? def.durationSec * 1000 : undefined,
      icon: def.icon,
      // For a folded consumable, the resolver returns the canonical def but the actual variant's icon;
      // remember which variant id logged so the marker can show that variant's own tooltip.
      variantId: e.abilityGameID !== def.id ? e.abilityGameID : undefined,
      // Retain the target for externals (e.g. Pain Suppression on an ally) so M2 can
      // attribute who received a defensive; harmless for self-casts (target == source).
      targetId: e.targetID ?? undefined,
    });
  }
  out.sort((a, b) => a.offsetMs - b.offsetMs);
  return foldSelfApplications(out);
}

/**
 * A press that buffs an ally AND the caster logs one cast event per recipient, so the caster's row
 * gets two markers stacked at the same millisecond. Observed on Power Infusion (report
 * tHWrbwRdF68JxNLG: Fox -> Zhangku at 5.83s, Fox -> Fox at 5.84s); Twins of the Sun Priestess and
 * anything else that self-applies behaves the same way.
 *
 * Keep the ally-targeted marker and drop the self-targeted rider, so one press reads as one marker
 * that names who received it. Deliberately general rather than a Power Infusion special case: the
 * signature (same caster, same ability, same instant, one event on self and one on someone else) only
 * occurs for self-applying casts.
 */
const SELF_APPLICATION_WINDOW_MS = 250; // far below a GCD, so it can never span two real presses

function foldSelfApplications(uses: CooldownUse[]): CooldownUse[] {
  return uses.filter((u, i) => {
    if (u.targetId == null || u.targetId !== u.actorId) return true; // not a self-application
    // `uses` is sorted by offsetMs, so the siblings of this press are its immediate neighbours.
    for (let j = i - 1; j >= 0 && u.offsetMs - uses[j]!.offsetMs <= SELF_APPLICATION_WINDOW_MS; j--) {
      if (isAllyTargetedSibling(uses[j]!, u)) return false;
    }
    for (let j = i + 1; j < uses.length && uses[j]!.offsetMs - u.offsetMs <= SELF_APPLICATION_WINDOW_MS; j++) {
      if (isAllyTargetedSibling(uses[j]!, u)) return false;
    }
    return true;
  });
}

/** Same caster and ability as `self`, but landing on someone else: the press `self` rode along with. */
function isAllyTargetedSibling(other: CooldownUse, self: CooldownUse): boolean {
  return (
    other.actorId === self.actorId &&
    other.abilityId === self.abilityId &&
    other.targetId != null &&
    other.targetId !== self.actorId
  );
}

/**
 * Normalize the boss's cast events for a pull into the tracked-mechanic markers shown on the
 * "Boss" timeline row (comments.md #11). Same `type === "cast"` keying as player casts, but
 * resolved against the boss-ability whitelist; untracked enemy casts are dropped. The result
 * reuses CooldownUse with a nominal category/lane so the timeline renders it like any cast.
 *
 * Dungeon runs (SPEC-MPLUS) reuse this with two extras: `allowedSources` scopes the row to
 * the run's boss/lieutenant actors, and `dedupeMs` collapses same-source-same-spell repeats
 * within a short window so channel/volley spam reads as one mechanic mark.
 */
export function normalizeBossCasts(
  events: WclEvent[],
  opts: {
    pullId: number;
    pullStart: number;
    resolve: BossAbilityResolver;
    allowedSources?: Set<number>;
    dedupeMs?: number;
    /**
     * Collapse marks that share an ability NAME within this window, whatever their spell id or
     * source. One mechanic routinely logs under several sibling ids that fire on the same cast:
     * Sszorak's Ravage and Mutilate each log twice at an identical timestamp, and The Lost
     * Explorers' Mighty Thud logs four times inside 0.7s, so the row drew every telegraph two to
     * four times over. Dropping a sibling from the whitelist is not the fix, because some casts
     * only ever log under the id that would be dropped.
     *
     * Distinct from {@link dedupeMs}, which collapses one source repeating one spell id. The
     * window must stay short: The Lost Explorers' two Blink Nova ids are a genuine 7s apart.
     */
    siblingDedupeMs?: number;
  },
): CooldownUse[] {
  const out: CooldownUse[] = [];
  for (const e of events) {
    if (e.type !== 'cast') continue;
    if (e.sourceID == null || e.abilityGameID == null) continue;
    if (opts.allowedSources && !opts.allowedSources.has(e.sourceID)) continue;
    const def = opts.resolve(e.abilityGameID);
    if (!def) continue;
    out.push({
      pullId: opts.pullId,
      actorId: e.sourceID,
      abilityId: def.spellId,
      abilityName: def.name,
      category: 'other',
      lane: 'utility',
      offsetMs: Math.max(0, e.timestamp - opts.pullStart),
      durationMs: def.durationSec != null ? def.durationSec * 1000 : undefined,
      icon: def.icon,
    });
  }
  out.sort((a, b) => a.offsetMs - b.offsetMs);
  const deduped = collapse(out, opts.dedupeMs, (u) => `${u.actorId}:${u.abilityId}`);
  return collapse(deduped, opts.siblingDedupeMs, (u) => u.abilityName);
}

/** Keep the first mark per key per window. A null window is a no-op, not a zero-width window. */
function collapse(
  uses: CooldownUse[],
  windowMs: number | undefined,
  key: (u: CooldownUse) => string,
): CooldownUse[] {
  if (windowMs == null) return uses;
  const last = new Map<string, CooldownUse>();
  return uses.filter((u) => {
    const k = key(u);
    const prev = last.get(k);
    if (prev && u.offsetMs - prev.offsetMs < windowMs) {
      // Only raid siblings can share a key across actors, e.g. both Caustic Waves casters.
      if (u.actorId !== prev.actorId) {
        const casters = (prev.casterIds ??= [prev.actorId]);
        if (!casters.includes(u.actorId)) casters.push(u.actorId);
      }
      return false;
    }
    last.set(k, u);
    return true;
  });
}

/**
 * Map NPC/Boss actor name -> report actor ids. WCL masterData assigns one actor id per
 * distinct NPC (instances share it), so a dungeon segment's namesake mob resolves to a
 * small id list this way — the v1 "important lieutenant" signal (SPEC-MPLUS §1).
 */
export function npcActorIdsByName(actors: Actor[]): Map<string, number[]> {
  const map = new Map<string, number[]>();
  for (const a of actors) {
    if (a.type !== 'NPC' && a.type !== 'Boss') continue;
    const list = map.get(a.name);
    if (list) list.push(a.id);
    else map.set(a.name, [a.id]);
  }
  return map;
}

/**
 * Candidate NPC names for a segment: the name itself, plus its parts when WCL labels a
 * council-style segment with a compound ("Ick and Krick", "Ezzorak / Vaelgor" — both
 * observed live). Exact names stay first so simple segments resolve without splitting.
 */
export function segmentEnemyNames(segmentName: string): string[] {
  const parts = segmentName
    .split(/\s+and\s+|\s*\/\s*/)
    .map((s) => s.trim())
    .filter(Boolean);
  return parts.length > 1 ? [segmentName, ...parts] : [segmentName];
}

/** NPC/Boss gameID -> name, for resolving a pull's `enemyNPCs` roster to display names. */
export function npcNamesByGameId(actors: Actor[]): Map<number, string> {
  const map = new Map<number, string>();
  for (const a of actors) {
    if (a.type !== 'NPC' && a.type !== 'Boss') continue;
    if (a.gameID != null && !map.has(a.gameID)) map.set(a.gameID, a.name);
  }
  return map;
}

/** NPC/Boss gameID -> WCL curated icon slug (Actor.iconSlug); mobs without one are absent. */
export function npcIconsByGameId(actors: Actor[]): Map<number, string> {
  const map = new Map<number, string>();
  for (const a of actors) {
    if (a.type !== 'NPC' && a.type !== 'Boss') continue;
    if (a.gameID != null && a.iconSlug && !map.has(a.gameID)) map.set(a.gameID, a.iconSlug);
  }
  return map;
}

/** Pull-relative segment markers for a keystone run, from WCL `fight.dungeonPulls`. */
export function buildSegments(
  fight: Fight,
  npcByName: Map<string, number[]>,
  nameByGameId?: Map<number, string>,
  iconByGameId?: Map<number, string>,
): SegmentMarker[] {
  return (fight.dungeonPulls ?? []).map((dp) => {
    // Full roster (WCL order preserved): every creature in the pull with its head-count.
    const enemies = (dp.enemyNPCs ?? []).map((n) => ({
      gameID: n.gameID,
      name: nameByGameId?.get(n.gameID) ?? `NPC ${n.gameID}`,
      count:
        n.minimumInstanceID != null && n.maximumInstanceID != null
          ? Math.max(1, n.maximumInstanceID - n.minimumInstanceID + 1)
          : 1,
      ...(iconByGameId?.has(n.gameID) ? { icon: iconByGameId.get(n.gameID) } : {}),
    }));
    return {
      id: dp.id,
      name: dp.name,
      boss: dp.encounterID !== 0,
      encounterID: dp.encounterID,
      kill: dp.kill,
      startMs: Math.max(0, dp.startTime - fight.startTime),
      endMs: Math.max(0, dp.endTime - fight.startTime),
      enemyActorIds: [...new Set(segmentEnemyNames(dp.name).flatMap((n) => npcByName.get(n) ?? []))],
      ...(enemies.length ? { enemies } : {}),
    };
  });
}

interface PullRoster {
  friendlyPlayers: number[];
  deaths: DeathRecord[];
  actors: Map<number, Actor>;
  roleMap?: Map<number, Role>;
}

export function buildPlayerTimelines(args: PullRoster & { uses: CooldownUse[] }): PlayerPullTimeline[] {
  return buildPlayerRows(args, args.uses, (uses) => ({ uses }));
}

/** Keep empty friendly rows. Equal names retain roster, then event-only, then death-only order. */
function buildPlayerRows<T extends { actorId: number }, Fields extends object>(
  args: PullRoster,
  events: T[],
  project: (events: T[]) => Fields,
) {
  const roster = new Map<number, { events: T[]; deaths?: number[] }>();
  function rowFor(actorId: number) {
    let row = roster.get(actorId);
    if (!row) {
      row = { events: [] };
      roster.set(actorId, row);
    }
    return row;
  }
  for (const id of args.friendlyPlayers ?? []) rowFor(id);
  for (const event of events) rowFor(event.actorId).events.push(event);
  for (const death of args.deaths) (rowFor(death.actorId).deaths ??= []).push(death.offsetMs);

  const rows = [];
  for (const [actorId, row] of roster) {
    const actor = args.actors.get(actorId);
    if (actor && actor.type !== 'Player') continue; // skip pets/NPCs
    rows.push({
      actorId,
      name: actor?.name ?? `#${actorId}`,
      class: actor?.subType,
      spec: actor?.spec,
      heroSpec: actor?.heroSpec,
      role: args.roleMap?.get(actorId),
      ...project(row.events),
      deaths: row.deaths?.sort((a, b) => a - b),
    });
  }
  return rows.sort((a, b) => a.name.localeCompare(b.name));
}

function pullHeader(encounterID: number, fight: Fight, pullNumber: number) {
  return {
    pullId: fight.id,
    pullNumber,
    label: pullLabel(fight, pullNumber),
    kill: fight.kill,
    fightPercentage: fight.fightPercentage,
    bossPercentage: fight.bossPercentage ?? null,
    durationMs: fight.endTime - fight.startTime,
    phases: (fight.phaseTransitions ?? [])
      .filter((pt) => pt.startTime > fight.startTime)
      .map((pt) => ({
        id: pt.id,
        name: phaseLabel(encounterID, pt.id),
        offsetMs: pt.startTime - fight.startTime,
      })),
  };
}

/**
 * Assemble the full v1 payload from per-pull cast events, plus optional roles, phases
 * (from `fight.phaseTransitions`), and deaths.
 */
export function buildEncounterCooldownTimeline(
  encounter: EncounterGroup,
  actors: Actor[],
  eventsByPull: Map<number, WclEvent[]>,
  resolve: AbilityResolver,
  opts: {
    roleMap?: Map<number, Role>;
    deathsByPull?: Map<number, DeathRecord[]>;
    /** Boss cast events per pull + the boss-ability resolver — populate the "Boss" row (#11). */
    bossEventsByPull?: Map<number, WclEvent[]>;
    bossResolve?: BossAbilityResolver;
    /** Affix id -> name/icon, joined from WCL gameData (dungeon runs only). */
    affixResolve?: (id: number) => AffixRef | undefined;
    /** Same-source-same-spell dedupe window for enemy rows (dungeon runs only). */
    enemyDedupeMs?: number;
    /** Same-name dedupe window for the raid Boss row; see `normalizeBossCasts`. */
    bossSiblingDedupeMs?: number;
  } = {},
): EncounterCooldownTimeline {
  const actorMap = new Map(actors.map((a) => [a.id, a]));
  const npcByName = encounter.kind === 'dungeon' ? npcActorIdsByName(actors) : undefined;
  const nameByGameId = encounter.kind === 'dungeon' ? npcNamesByGameId(actors) : undefined;
  const iconByGameId = encounter.kind === 'dungeon' ? npcIconsByGameId(actors) : undefined;
  const pulls = encounter.pulls.map((fight, i) => {
    const raw = eventsByPull.get(fight.id) ?? [];
    const uses = normalizeCasts(raw, { pullId: fight.id, pullStart: fight.startTime, resolve });
    const segments = npcByName ? buildSegments(fight, npcByName, nameByGameId, iconByGameId) : undefined;
    // Dungeon enemy rows are scoped to the segments' boss/lieutenant actors; the raid boss
    // row is already scoped upstream by the whitelist filterExpression.
    const allowedSources = segments
      ? new Set(segments.flatMap((s) => s.enemyActorIds))
      : undefined;
    const bossUses =
      opts.bossResolve != null
        ? normalizeBossCasts(opts.bossEventsByPull?.get(fight.id) ?? [], {
            pullId: fight.id,
            pullStart: fight.startTime,
            resolve: opts.bossResolve,
            allowedSources,
            dedupeMs: segments ? opts.enemyDedupeMs : undefined,
            siblingDedupeMs: segments ? undefined : opts.bossSiblingDedupeMs,
          })
        : [];
    const keystone: KeystoneInfo | undefined =
      isKeystoneFight(fight) && fight.keystoneLevel != null
        ? {
            level: fight.keystoneLevel,
            affixes: (fight.keystoneAffixes ?? [])
              .map((id) => opts.affixResolve?.(id) ?? { id, name: `Affix ${id}` })
              .filter((a): a is AffixRef => !!a),
            result: keystoneResult(fight) ?? 'depleted',
            bonus: fight.keystoneBonus ?? undefined,
            timeMs: fight.keystoneTime ?? undefined,
          }
        : undefined;
    return {
      ...pullHeader(encounter.encounterID, fight, i + 1),
      players: buildPlayerTimelines({
        friendlyPlayers: fight.friendlyPlayers,
        uses,
        deaths: opts.deathsByPull?.get(fight.id) ?? [],
        actors: actorMap,
        roleMap: opts.roleMap,
      }),
      bossUses,
      segments,
      keystone,
    };
  });
  return {
    encounterID: encounter.encounterID,
    encounterName: encounter.name,
    pulls,
  };
}

/** Assemble damage marks with the cooldown timeline's boss casts, phases and deaths. */
export function buildEncounterDamageTimeline(args: {
  encounter: EncounterGroup;
  actors: Actor[];
  mechanics: DamageMechanic[];
  /** Normalized, coalesced marks per pull (empty when no mechanics were requested). */
  marksByPull: Map<number, DamageTakenMark[]>;
  bossUsesByPull?: Map<number, CooldownUse[]>;
  deathsByPull?: Map<number, DeathRecord[]>;
  roleMap?: Map<number, Role>;
}): EncounterDamageTimeline {
  const actors = new Map(args.actors.map((a) => [a.id, a]));
  const pulls = args.encounter.pulls.map((fight, i) => ({
    ...pullHeader(args.encounter.encounterID, fight, i + 1),
    players: buildPlayerRows({
      friendlyPlayers: fight.friendlyPlayers,
      deaths: args.deathsByPull?.get(fight.id) ?? [],
      actors,
      roleMap: args.roleMap,
    }, args.marksByPull.get(fight.id) ?? [], (marks) => ({ marks })),
    bossUses: args.bossUsesByPull?.get(fight.id) ?? [],
  }));
  return {
    encounterID: args.encounter.encounterID,
    encounterName: args.encounter.name,
    mechanics: args.mechanics,
    pulls,
  };
}
