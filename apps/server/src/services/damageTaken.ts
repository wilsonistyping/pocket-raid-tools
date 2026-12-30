import { setImmediate } from 'node:timers/promises';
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
  Fight,
  ReportMeta,
  DamageMechanic,
  DamageTakenMark,
  EncounterDamageTimeline,
} from '@raid/core';
import { cacheKey, cachedAgeMs, wclRequest } from '../wcl/client.js';
import { DAMAGE_ABILITIES_QUERY, REVIEW_EVENTS_QUERY } from '../wcl/queries.js';
import { currentRequestGate, runInRequest } from '../wcl/requestContext.js';
import { getEncounterMeta, getReportSnapshot } from './report.js';
import { analysisVersion } from './raidEvents.js';
import type { RaidBossRow } from './cooldowns.js';
import { mapLimit } from './deaths.js';
import { damagePageVars, fetchEvents, getAnalysisStreams, getRoleMap, getRaidBossRow, getRaidBossAbilities, getDeathsByPull, groupByFight } from './cooldowns.js';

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

/** One or two pages. A full page held 4,900 to 8,100 hits in recorded reports. */
const GROUP_HITS = 8_500;
/** Upstream slots one heavy mechanic may use. Asking for more would queue it ahead of other viewers. */
const GROUPS_AT_ONCE = 4;

const rangeOf = (pulls: Fight[]) => ({
  fightIDs: pulls.map((f) => f.id),
  start: Math.min(...pulls.map((f) => f.startTime)),
  end: Math.max(...pulls.map((f) => f.endTime)),
});

/** Fill groups from the first pull, so a new pull changes only the last one. The rest keep their cache keys. */
export function groupPullsByCombat(pulls: Fight[], limit: number): Fight[][] {
  const groups: Fight[][] = [];
  let ms = 0;
  for (const pull of pulls) {
    const duration = pull.endTime - pull.startTime;
    if (!groups.length || ms + duration > limit) {
      groups.push([]);
      ms = 0;
    }
    groups.at(-1)!.push(pull);
    ms += duration;
  }
  return groups;
}

/**
 * Split the pulls of a heavy mechanic into groups of about one page, so they can be read in parallel.
 * The combat time each may hold is a power of two, so it rarely changes as a report grows.
 */
export function groupPullsByHits(pulls: Fight[], hits: number): Fight[][] {
  if (hits <= GROUP_HITS) return [pulls];
  const combatMs = pulls.reduce((ms, f) => ms + f.endTime - f.startTime, 0);
  return groupPullsByCombat(pulls, 2 ** Math.round(Math.log2((combatMs * GROUP_HITS) / hits)));
}

async function readRaidHits(
  meta: ReportMeta, encounter: EncounterGroup, groups: Fight[][], filter: string, fresh: boolean,
): Promise<WclEvent[]> {
  const { code } = meta;
  const events = await mapLimit(groups, GROUPS_AT_ONCE, async (group) => {
    // Stored groups parse without ever waiting on the network. Let other requests in between them.
    await setImmediate();
    const { fightIDs, start, end } = rangeOf(group);
    return fetchEvents(code, fightIDs, start, end, 'DamageTaken', filter, fresh, {
      strict: true, version: analysisVersion(meta, { ...encounter, pulls: group }), project: timelineHit,
    });
  });
  return events.flat();
}

interface HitRead {
  events: Promise<WclEvent[]>;
  viewers: number;
  stop: AbortController;
}
const hitReads = new Map<string, HitRead>();

/**
 * Hits of the selected mechanics in a raid encounter: every pull, or only the group that holds `forPull`.
 * `pulls` names what was read. Viewers of a live report all ask when a pull lands, so they share one read
 * rather than each parsing the stored groups. Don't change the events.
 *
 * The read belongs to all of them: one viewer leaving can't stop it, and the last one leaving does.
 */
async function loadRaidHits(
  meta: ReportMeta, encounter: EncounterGroup, filter: string, hits: number, fresh: boolean, forPull?: number,
): Promise<{ events: WclEvent[]; pulls: Fight[] }> {
  // Mechanics cached before pulls were grouped are stored as one range. Keep reading those.
  const all = rangeOf(encounter.pulls);
  const stored = cachedAgeMs(REVIEW_EVENTS_QUERY, damagePageVars(meta.code, all.fightIDs, all.start, all.end, filter)) != null;
  const groups = (stored ? [encounter.pulls] : groupPullsByHits(encounter.pulls, hits))
    .filter((group) => forPull == null || group.some((f) => f.id === forPull));
  const pulls = groups.flat();
  const key = cacheKey('damage-hits', [meta.code, meta.snapshot, groups, filter, fresh]);
  let read = hitReads.get(key);
  if (!read) {
    const stop = new AbortController();
    const events = runInRequest(stop.signal, () => readRaidHits(meta, encounter, groups, filter, fresh))
      .finally(() => { if (hitReads.get(key)?.stop === stop) hitReads.delete(key); });
    // A viewer who has already left never awaits it.
    events.catch(() => {});
    read = { events, viewers: 0, stop };
    hitReads.set(key, read);
  }
  read.viewers++;
  try {
    return { events: await (currentRequestGate()?.raceAwait(read.events) ?? read.events), pulls };
  } finally {
    // Everyone left before it finished. Whoever asks next starts over from the stored groups.
    if (--read.viewers === 0 && hitReads.get(key) === read) {
      hitReads.delete(key);
      read.stop.abort();
    }
  }
}

/**
 * Boss discovery is a raid concept: it may issue an unfiltered enemy-cast query. A dungeon group has
 * no Boss row, so it answers empty without any request (as it did before the raid Boss row existed).
 */
const NO_BOSS: RaidBossRow = { abilities: [], usesByPull: new Map() };
const bossAbilitiesOf = (code: string, encounter: EncounterGroup, meta: ReportMeta, fresh: boolean) =>
  encounter.kind === 'raid' ? getRaidBossAbilities(code, encounter, meta, fresh) : Promise.resolve(NO_BOSS);

/**
 * Combat time one ability table covers. Warcraft Logs took 2 seconds for four tables of 20 minutes read
 * together, and 4 to 6 seconds for one of a whole night. A long night fits in one round of four.
 */
const TABLE_COMBAT_MS = 25 * 60_000;

/** The totals of each mechanic across tables that cover different pulls. */
function sumTables(tables: WclDamageByAbility[][]): WclDamageByAbility[] {
  const sums = new Map<number, WclDamageByAbility>();
  for (const { guid, name, abilityIcon, total, hitCount = 0, tickCount = 0 } of tables.flat()) {
    const sum = sums.get(guid);
    if (!sum) {
      sums.set(guid, { guid, name, abilityIcon, total, hitCount, tickCount });
      continue;
    }
    sum.total += total;
    sum.hitCount! += hitCount;
    sum.tickCount! += tickCount;
  }
  return [...sums.values()];
}

/** The encounter-wide damage ability table, read in groups of pulls and summed. */
async function loadDamageTable(meta: ReportMeta, encounter: EncounterGroup, fresh: boolean): Promise<WclDamageByAbility[]> {
  const { pulls } = encounter;
  // Keep reading a table cached before pulls were grouped. Dungeon runs were never grouped.
  const whole = encounter.kind !== 'raid' || cachedAgeMs(DAMAGE_ABILITIES_QUERY, tableVars(meta.code, pulls)) != null;
  const groups = whole ? [pulls] : groupPullsByCombat(pulls, TABLE_COMBAT_MS);
  const tables = await mapLimit(groups, GROUPS_AT_ONCE, (group) => readDamageTable(meta, { ...encounter, pulls: group }, fresh));
  return tables.length === 1 ? tables[0]! : sumTables(tables);
}

const tableVars = (code: string, pulls: Fight[]) => {
  const { fightIDs, start, end } = rangeOf(pulls);
  return { code, start, end, fightIDs, filter: DAMAGE_SCOPE };
};

async function readDamageTable(meta: ReportMeta, encounter: EncounterGroup, fresh: boolean): Promise<WclDamageByAbility[]> {
  const res = await wclRequest<DamageTableResult>(
    DAMAGE_ABILITIES_QUERY,
    tableVars(meta.code, encounter.pulls),
    {
      refresh: fresh, version: analysisVersion(meta, encounter),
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
    loadDamageTable(meta, encounter, fresh), meta,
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
 *
 * `forPull` reads only the hits that one pull needs. When that leaves other pulls unread, the answer
 * names the pulls that are complete in `readyPullIds` and carries no victim counts.
 */
export async function getDamageTimeline(
  code: string,
  encounterID: number,
  abilityIds: number[],
  opts: { fresh?: boolean; difficulty?: number; forPull?: number } = {},
): Promise<EncounterDamageTimeline> {
  const fresh = opts.fresh ?? false;
  const { meta, encounter, roles } = await getEncounterMeta(code, encounterID, { ...opts, includeAffixes: false });

  const { fightIDs, start, end } = rangeOf(encounter.pulls);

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
  const table = loadDamageTable(meta, encounter, fresh);
  const mechanicsRequest = loadMechanics(table, meta, boss);
  // Which ids exist comes from the table alone, so the hits query starts on its response rather than
  // waiting for the independent boss query.
  const damageRequest = table.then(async (entries) => {
    const requested = new Set(abilityIds);
    const ids = buildDamageMechanics({ entries, resolve: masterResolve }).map((m) => m.abilityId)
      .filter((id) => requested.has(id)).sort((a, b) => a - b);
    if (!ids.length) return { events: [], pulls: encounter.pulls };
    const filter = `${DAMAGE_SCOPE} and ability.id in (${ids.join(', ')})`;
    if (encounter.kind !== 'raid') {
      return { events: await fetchEvents(code, fightIDs, start, end, 'DamageTaken', filter, fresh), pulls: encounter.pulls };
    }
    const hits = entries.filter((a) => ids.includes(a.guid)).reduce((n, a) => n + (a.hitCount ?? 0) + (a.tickCount ?? 0), 0);
    return loadRaidHits(meta, encounter, filter, hits, fresh, opts.forPull);
  });
  const [mechanics, { usesByPull: bossUsesByPull }, deathsByPull, roleMap, hits] = await Promise.all([
    mechanicsRequest,
    boss,
    getDeathsByPull(code, encounter, fresh, { streams, version }),
    roles ?? getRoleMap(code, fightIDs, fresh, encounter.kind === 'raid', meta.snapshot),
    damageRequest,
  ]);

  // Marks resolve name/icon from masterData, falling back to the mechanic list (guaranteed to carry
  // them from the table) so a mark never renders nameless even if masterData lacks the id.
  const mechById = new Map(mechanics.map((m) => [m.abilityId, { name: m.name, icon: m.icon }]));
  const resolve = (id: number) => mechById.get(id) ?? masterResolve(id);

  const eventsByPull = groupByFight(hits.events);
  const marksByPull = new Map<number, DamageTakenMark[]>();
  const victims = new Map<number, Set<number>>();
  for (const fight of hits.pulls) {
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
  const complete = hits.pulls.length === encounter.pulls.length;
  if (complete) for (const m of mechanics) m.victimCount = victims.get(m.abilityId)?.size;

  const timeline = buildEncounterDamageTimeline({
    encounter,
    actors: meta.actors,
    mechanics,
    marksByPull,
    bossUsesByPull,
    deathsByPull,
    roleMap,
  });
  return complete ? timeline : { ...timeline, readyPullIds: hits.pulls.map((f) => f.id) };
}
