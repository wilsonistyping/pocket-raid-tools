import {
  buildDamageMechanics,
  findEncounterGroup,
  normalizeDamageTaken,
  buildEncounterDamageTimeline,
} from '@raid/core';
import type {
  WclEvent,
  WclDamageByAbility,
  EncounterGroup,
  ReportMeta,
  DamageMechanic,
  DamageTakenMark,
  EncounterDamageTimeline,
} from '@raid/core';
import { leftBuildSlot, reenterBuildSlot } from '../buildSlot.js';
import { cachedAgeMs, wclRequest } from '../wcl/client.js';
import { DAMAGE_ABILITIES_QUERY } from '../wcl/queries.js';
import { getEncounterMeta, getReportSnapshot } from './report.js';
import { analysisVersion } from './raidEvents.js';
import type { CacheVersion } from '../cache/db.js';
import type { RaidBossRow } from './cooldowns.js';
import { fetchEvents, getAnalysisStreams, getRoleMap, getRaidBossRow, getRaidBossAbilities, getDeathsByPull, groupByFight } from './cooldowns.js';

interface DamageTableResult {
  reportData: {
    report: { table: { data?: { entries?: WclDamageByAbility[] } } | null } | null;
  };
}

const tableEntries = (res: DamageTableResult | undefined) => res?.reportData?.report?.table?.data?.entries;

/** Name/icon resolver from WCL masterData (current per patch), overriding the table's cosmetics. */
function makeDamageResolver(meta: ReportMeta): (id: number) => { name?: string; icon?: string } | undefined {
  const wclAbility = new Map(meta.abilities.map((a) => [a.gameID, a]));
  return (id) => {
    const live = wclAbility.get(id);
    return live ? { name: live.name, icon: live.icon } : undefined;
  };
}

// The default subject is friendly: scope the literal event direction in the filter. Enemy-only
// would drop e.g. Radiance and Deadly Venom, which WCL assigns to the Environment.
const DAMAGE_SCOPE = "target.type = 'player' and (source.disposition = 'enemy' or source.name = 'Environment')";

// Keep only the fields groupByFight and normalizeDamageTaken read. The resource query also
// brings back class resources, position and stats for each hit, often across dozens of pages.
function timelineHit(e: WclEvent): WclEvent {
  return {
    timestamp: e.timestamp, type: e.type, fight: e.fight,
    sourceID: e.sourceID, sourceInstance: e.sourceInstance, targetID: e.targetID,
    abilityGameID: e.abilityGameID, tick: e.tick,
    amount: e.amount, unmitigatedAmount: e.unmitigatedAmount, absorbed: e.absorbed, overkill: e.overkill,
    resourceActor: e.resourceActor, maxHitPoints: e.maxHitPoints,
  };
}

/**
 * Boss discovery is a raid concept: it may issue an unfiltered enemy-cast query. A dungeon group has
 * no Boss row, so it answers empty without any request (as it did before the raid Boss row existed).
 */
const NO_BOSS: RaidBossRow = { abilities: [], usesByPull: new Map() };
const bossAbilitiesOf = (code: string, encounter: EncounterGroup, meta: ReportMeta, fresh: boolean) =>
  encounter.kind === 'raid' ? getRaidBossAbilities(code, encounter, meta, fresh) : Promise.resolve(NO_BOSS);

/** The encounter-wide damage ability table for the pulls, cached and validated. */
async function loadDamageTable(
  code: string, encounter: EncounterGroup, fresh: boolean, version?: CacheVersion,
): Promise<WclDamageByAbility[]> {
  const fightIDs = encounter.pulls.map((f) => f.id);
  const start = Math.min(...encounter.pulls.map((f) => f.startTime));
  const end = Math.max(...encounter.pulls.map((f) => f.endTime));
  const res = await wclRequest<DamageTableResult>(
    DAMAGE_ABILITIES_QUERY,
    { code, start, end, fightIDs, filter: DAMAGE_SCOPE },
    {
      refresh: fresh, version,
      validate: (r) => {
        const entries = tableEntries(r);
        if (!Array.isArray(entries)) return 'Missing damage ability table';
        if (encounter.kind === 'raid' && !entries.every((a) => Number.isSafeInteger(a?.guid) && Number.isFinite(a.total))) {
          return 'Invalid damage ability table';
        }
      },
    },
  );
  return tableEntries(res)!;
}

/** The boss row only flags marquee defaults; it never changes which mechanics the table lists. */
async function loadMechanics(
  table: Promise<WclDamageByAbility[]>,
  meta: ReportMeta,
  bossRow: Promise<Pick<RaidBossRow, 'abilities'>>,
): Promise<DamageMechanic[]> {
  const [entries, { abilities }] = await Promise.all([table, bossRow]);
  return buildDamageMechanics({ entries, resolve: makeDamageResolver(meta), marqueeNames: abilities.map((b) => b.name) });
}

/** M3.1 Tier 1: the ranked damage-mechanic list for the picker. */
export async function getDamageMechanics(
  code: string,
  encounterID: number,
  opts: { fresh?: boolean; difficulty?: number } = {},
): Promise<{ encounterID: number; encounterName: string; mechanics: DamageMechanic[] }> {
  const fresh = opts.fresh ?? false;
  // Only the timeline needs player roles and specs. Keep report validation for the picker.
  const { meta } = await getReportSnapshot(code, { ...opts, includeAffixes: false });
  const encounter = findEncounterGroup(meta.encounters, encounterID, opts.difficulty);
  if (!encounter) throw new Error(`Encounter ${encounterID} not found in report ${code}`);
  const mechanics = await loadMechanics(
    loadDamageTable(code, encounter, fresh, analysisVersion(meta, encounter)), meta,
    bossAbilitiesOf(code, encounter, meta, fresh),
  );
  return { encounterID, encounterName: encounter.name, mechanics };
}

/**
 * M3.1 Tier 2: the per-pull, per-player damage marks for the requested mechanic ids, plus the mechanic
 * list (so the client paints the picker from one call). With no ids, returns the structure + empty
 * marks. The DamageTaken events are filtered to the requested ids under the Friendlies perspective
 * (verified — the boss is an NPC, so `Enemies` returns nothing; SPEC-M3 §3); DoT ticks are coalesced
 * in core. The boss-cast reference row + deaths reuse the cooldown view's cached streams.
 */
export async function getDamageTimeline(
  code: string,
  encounterID: number,
  abilityIds: number[],
  opts: { fresh?: boolean; difficulty?: number } = {},
): Promise<EncounterDamageTimeline> {
  const fresh = opts.fresh ?? false;
  const { meta, encounter, roles } = await getEncounterMeta(code, encounterID, { ...opts, includeAffixes: false });

  const fightIDs = encounter.pulls.map((f) => f.id);
  const start = Math.min(...encounter.pulls.map((f) => f.startTime));
  const end = Math.max(...encounter.pulls.map((f) => f.endTime));

  const playerIds = new Set(meta.actors.filter((a) => a.type === 'Player').map((a) => a.id));
  const isPlayer = (id: number) => playerIds.has(id);
  const nameById = new Map(meta.actors.map((a) => [a.id, a.name]));
  const actorName = (id: number) => nameById.get(id);
  const masterResolve = makeDamageResolver(meta);

  // Use the exact same cast resolution for defaults and the reference row, including when the
  // encounter has no curated seed. Stable order keeps equivalent selections on one cache key.
  const streams = getAnalysisStreams(meta, encounter, fresh);
  const boss = encounter.kind === 'raid' ? getRaidBossRow(code, encounter, meta, fresh, streams) : Promise.resolve(NO_BOSS);
  const version = analysisVersion(meta, encounter);
  const table = loadDamageTable(code, encounter, fresh, version);
  const mechanicsRequest = loadMechanics(table, meta, boss);
  // Which ids exist comes from the table alone, so the hits query starts on its response rather than
  // waiting for the independent boss query.
  const damageRequest = table.then(async (entries) => {
    const requested = new Set(abilityIds);
    const ids = buildDamageMechanics({ entries, resolve: masterResolve }).map((m) => m.abilityId)
      .filter((id) => requested.has(id)).sort((a, b) => a - b);
    if (!ids.length) return async () => [] as WclEvent[];
    const filter = `${DAMAGE_SCOPE} and ability.id in (${ids.join(', ')})`;
    const read = (refresh: boolean, drop?: typeof dropStored) =>
      fetchEvents(code, fightIDs, start, end, 'DamageTaken', filter, refresh, {
        strict: encounter.kind === 'raid', version, drop,
        project: encounter.kind === 'raid' ? timelineHit : undefined,
      });
    // The hits are by far the largest stream. While pages come from Warcraft Logs this build has no
    // slot, so it lets go of each stored page and reads them all back when its turn comes. A page
    // the cache could not store, such as on a full disk, is kept rather than paid for twice.
    const since = Date.now();
    let dropped = false;
    const dropStored = (query: string, vars: Record<string, unknown>) => {
      if (dropped || !leftBuildSlot()) return dropped;
      const age = cachedAgeMs(query, vars);
      return (dropped = age != null && (!fresh || age <= Date.now() - since));
    };
    const hits = await read(fresh, dropStored);
    return dropped ? () => read(false) : async () => hits;
  });
  const [mechanics, { usesByPull: bossUsesByPull }, deathsByPull, roleMap, readHits] = await Promise.all([
    mechanicsRequest,
    boss,
    getDeathsByPull(code, encounter, fresh, { streams, version }),
    roles ?? getRoleMap(code, fightIDs, fresh, encounter.kind === 'raid', meta.snapshot),
    damageRequest,
  ]);
  await reenterBuildSlot();
  const damageEvents = await readHits();

  // Marks resolve name/icon from masterData, falling back to the mechanic list (guaranteed to carry
  // them from the table) so a mark never renders nameless even if masterData lacks the id.
  const mechById = new Map(mechanics.map((m) => [m.abilityId, { name: m.name, icon: m.icon }]));
  const resolve = (id: number) => mechById.get(id) ?? masterResolve(id);

  const eventsByPull = groupByFight(damageEvents);
  const marksByPull = new Map<number, DamageTakenMark[]>();
  const victims = new Map<number, Set<number>>();
  for (const fight of encounter.pulls) {
    const marks = normalizeDamageTaken(eventsByPull.get(fight.id) ?? [], {
      pullId: fight.id,
      pullStart: fight.startTime,
      resolve,
      isPlayer,
      actorName,
      deaths: deathsByPull.get(fight.id) ?? [],
    });
    marksByPull.set(fight.id, marks);
    for (const mark of marks) {
      let actors = victims.get(mark.abilityId);
      if (!actors) victims.set(mark.abilityId, (actors = new Set()));
      actors.add(mark.actorId);
    }
  }
  // Ability tables list only the top five targets. Only the events can establish a full headcount.
  for (const m of mechanics) m.victimCount = victims.get(m.abilityId)?.size;

  return buildEncounterDamageTimeline({
    encounter,
    actors: meta.actors,
    mechanics,
    marksByPull,
    bossUsesByPull,
    deathsByPull,
    roleMap,
  });
}
