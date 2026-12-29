import {
  buildEncounterCooldownTimeline,
  deathRecord,
  bossAbilitiesFor,
  deriveBossAbilities,
  DEFAULT_MAX_CAST_RATE,
  SEED_ABILITIES,
  type EnemyCastRow,
  normalizeBossCasts,
  segmentEnemyNames,
} from '@raid/core';
import type {
  WclEvent,
  Role,
  AbilityDef,
  BossAbilityDef,
  ReportMeta,
  EncounterCooldownTimeline,
  EncounterCooldownPreview,
  EncounterCooldownResponse,
  EncounterGroup,
  CooldownUse,
  DeathRecord,
} from '@raid/core';
import { wclRequest } from '../wcl/client.js';
import {
  REVIEW_EVENTS_QUERY,
  EVENTS_QUERY,
  EVENTS_BY_ACTOR_QUERY,
  ENEMY_CASTS_QUERY,
} from '../wcl/queries.js';
import { loadAbilityMap, type CacheVersion } from '../cache/db.js';
import { getDungeonDisplayIds, normalizeName } from './mdt.js';
import { getPlayers, getEncounterSnapshot } from './report.js';
import { currentRequestGate } from '../wcl/requestContext.js';
import { analysisVersion, findRaidTimeline, getRaidEvents, type RaidStreams } from './raidEvents.js';
import { validDeath, validEvent, validSpellRow } from './eventPages.js';

export { validEvent };

export interface EventsQueryResult {
  reportData: {
    report: {
      events: {
        data: WclEvent[];
        nextPageTimestamp: number | null;
      };
    } | null;
  };
}

/**
 * Why an events page cannot be trusted, or undefined when it can. A good page carries an events
 * list and a cursor that is null (the end) or past the one it was asked for. Anything else, such as
 * `report: null`, a dropped field or a cursor that stands still, is a WCL fault: cached, it would
 * replay a short or empty stream on every later read.
 */
export function eventsPageProblem(
  res: EventsQueryResult | undefined,
  cursor: number,
  checkRows = true,
  validRow: (event: WclEvent) => boolean = validEvent,
  lastPage = false,
): string | undefined {
  const events = res?.reportData?.report?.events;
  if (!events || !Array.isArray(events.data) || events.nextPageTimestamp === undefined) {
    return 'Warcraft Logs returned an incomplete events page';
  }
  if (checkRows && !events.data.every(validRow)) return 'Warcraft Logs returned an invalid event';
  const next = events.nextPageTimestamp;
  if (next === null) return undefined;
  if (!Number.isFinite(next) || next <= cursor) return 'Warcraft Logs events paging stopped advancing';
  if (lastPage) return `Warcraft Logs returned more than ${MAX_EVENT_PAGES} event pages`;
}

const MAX_EVENT_PAGES = 200;
type EventProjection = (event: WclEvent) => WclEvent;
type DropPage = (query: string, vars: Record<string, unknown>) => boolean;

/**
 * Follow one events stream across pages. `vars` builds each page's variables in their cache-key
 * order. `strict` (raid reads) rejects a bad page before it is cached and fails a stream longer than
 * the page cap, so a WCL fault fails this read and a plain retry refetches only the bad page,
 * instead of every later read drawing a cut-off timeline. Dungeon death details validate only the
 * page envelope and cursor ('pageOnly'). Other dungeon and Compare reads remain lenient. `validRow`
 * is the row check a strict read applies. `drop` runs after each page. Once it answers true, the
 * caller has to read the stream again, so nothing read so far is kept.
 */
export async function followEventPages(
  query: string,
  vars: (cursor: number) => Record<string, unknown>,
  start: number,
  fresh: boolean,
  strict: boolean | 'pageOnly',
  validRow: (event: WclEvent) => boolean = validEvent,
  version?: CacheVersion,
  project?: EventProjection,
  drop?: DropPage,
): Promise<WclEvent[]> {
  const all: WclEvent[] = [];
  let cursor = start;
  for (let page = 0; page < MAX_EVENT_PAGES; page++) {
    const at = cursor;
    const data = await wclRequest<EventsQueryResult>(
      query,
      vars(at),
      strict
        ? {
            refresh: fresh, version,
            validate: (res) => eventsPageProblem(res, at, strict === true, validRow, page === MAX_EVENT_PAGES - 1),
          }
        : { refresh: fresh },
    );
    const events = data.reportData.report?.events;
    if (!events) return all;
    // Keep validation, the raw cache and other readers of the same in-flight page untouched.
    if (drop?.(query, vars(at))) {
      all.length = 0;
    } else if (project) {
      for (const event of events.data) all.push(project(event));
    } else {
      all.push(...events.data);
    }
    if (events.nextPageTimestamp == null) return all;
    cursor = events.nextPageTimestamp;
  }
  return all;
}

/**
 * Pull all events of one dataType across a set of fights, following pagination. `fresh` uses
 * refresh semantics (bypass the cached read, write the result back) so a fresh view REPAIRS the
 * cache for everyone instead of re-spending the same WCL points on every subsequent request.
 */
export async function fetchEvents(
  code: string,
  fightIDs: number[],
  start: number,
  end: number,
  dataType: 'Casts' | 'Deaths' | 'DamageTaken' | 'Interrupts' | 'CombatantInfo',
  filter: string | null,
  fresh: boolean,
  opts: {
    /**
     * Scope to one actor server-side (M+ Compare rows). Omitted = every friendly, which is the
     * existing behaviour: the query and variables stay byte-identical, so cached responses for
     * every report keep hitting. Passing it switches to EVENTS_BY_ACTOR_QUERY (a separate cache
     * family) so scoping cannot orphan the unscoped cache. For Deaths this scopes to the DYING
     * actor; see EVENTS_BY_ACTOR_QUERY.
     */
    sourceID?: number;
    /**
     * See {@link followEventPages}. Raid reads pass true. A strict Deaths page also needs each
     * marker's pull and victim, or the timeline would silently drop that death.
     */
    strict?: boolean;
    version?: CacheVersion;
    project?: EventProjection;
    /** See {@link followEventPages}. */
    drop?: DropPage;
  } = {},
): Promise<WclEvent[]> {
  const { sourceID, strict = false } = opts;
  // Reuse the resource-bearing events query for per-hit HP. On these All events, filter by
  // actual damage as well as the victim/source scope. Fully absorbed hits stay, misses drop.
  const damage = sourceID == null && dataType === 'DamageTaken';
  const query = damage ? REVIEW_EVENTS_QUERY : sourceID != null ? EVENTS_BY_ACTOR_QUERY : EVENTS_QUERY;
  return followEventPages(
    query,
    (cursor) => ({
      code,
      start: cursor,
      end,
      fightIDs,
      ...(damage ? {} : { dataType }),
      filter: damage ? `type = 'damage'${filter ? ` and (${filter})` : ''}` : filter,
      ...(sourceID == null ? {} : { sourceID }),
    }),
    start,
    fresh,
    strict,
    strict && (dataType === 'Casts' || dataType === 'DamageTaken') ? validSpellRow(fightIDs, dataType)
      : dataType === 'Deaths' ? validDeath : validEvent,
    opts.version,
    opts.project,
    opts.drop,
  );
}

/** Pull enemy (boss/add) cast events across a set of fights, following pagination. */
export async function fetchEnemyCasts(
  code: string,
  fightIDs: number[],
  start: number,
  end: number,
  filter: string | null,
  fresh: boolean,
  /** See {@link followEventPages}. The raid Boss row passes true. */
  strict = false,
  version?: CacheVersion,
): Promise<WclEvent[]> {
  return followEventPages(
    ENEMY_CASTS_QUERY,
    (cursor) => ({ code, start: cursor, end, fightIDs, filter }),
    start,
    fresh,
    strict,
    strict ? validSpellRow(fightIDs, 'Casts') : validEvent,
    version,
  );
}

/**
 * Resolve a boss spellID to its tracked-mechanic def, preferring WCL `masterData` name/icon
 * (current per-patch) over the lorrgs-sourced seed cosmetics — the same currency rule as player
 * abilities (spec §7). Returns undefined for enemy casts that aren't on the encounter's whitelist.
 */
function makeBossAbilityResolver(
  meta: ReportMeta,
  bossAbilities: BossAbilityDef[],
): (id: number) => BossAbilityDef | undefined {
  const seed = new Map(bossAbilities.map((b) => [b.spellId, b]));
  const wclAbility = new Map(meta.abilities.map((a) => [a.gameID, a]));
  return (id: number) => {
    const def = seed.get(id);
    if (!def) return undefined;
    const live = wclAbility.get(id);
    if (!live) return def;
    return { ...def, name: live.name ?? def.name, icon: live.icon ?? def.icon };
  };
}

/** Player spell ids, so a player ability WCL attributes to `Environment` never enters a derived row. */
const PLAYER_SPELL_IDS: ReadonlySet<number> = new Set(SEED_ABILITIES.map((a) => a.id));

/** The same guard by name, for the effect ids WCL logs instead of the taxonomy's cast id. */
const PLAYER_SPELL_NAMES: ReadonlySet<string> = new Set(
  SEED_ABILITIES.map((a) => a.name.toLowerCase()),
);

/**
 * Derive a Boss row from the encounter's OWN enemy casts, for an encounter nobody has curated
 * (`docs/SPEC-BOSS-ROW-AUTO.md`). Calibrated at recall 1.000 against the archived tier (spec §5.1).
 *
 * Takes events already in hand rather than fetching: the caller issues one unfiltered enemy-cast
 * query and both derives from it and renders it, so derivation costs no extra round trip.
 *
 * `sourceInstance` is the load-bearing field. Cast totals aggregate across every instance of an NPC,
 * so without it a mechanic 20 adds each cast once is indistinguishable from a tick effect one boss
 * cast 20 times.
 */
function deriveBossRow(
  events: WclEvent[],
  pulls: EncounterGroup['pulls'],
  meta: ReportMeta,
): BossAbilityDef[] {
  const wclAbility = new Map(meta.abilities.map((a) => [a.gameID, a]));
  const actorName = new Map(meta.actors.map((a) => [a.id, a.name]));
  const agg = new Map<number, { casts: number; instances: Set<string>; sources: Set<string> }>();
  for (const e of events) {
    // 'cast' only: counting 'begincast' as well would double every cast that has a cast bar and
    // halve the apparent rate of exactly the slow, telegraphed mechanics worth keeping.
    if (e.type !== 'cast') continue;
    const id = e.abilityGameID;
    if (id == null || e.sourceID == null) continue;
    let a = agg.get(id);
    if (!a) {
      a = { casts: 0, instances: new Set(), sources: new Set() };
      agg.set(id, a);
    }
    a.casts++;
    a.sources.add(actorName.get(e.sourceID) ?? '');
    // A single-instance NPC omits sourceInstance entirely, so it collapses to one key.
    a.instances.add(`${e.sourceID}:${e.sourceInstance ?? 0}`);
  }
  const rows: EnemyCastRow[] = [];
  for (const [spellId, a] of agg) {
    const live = wclAbility.get(spellId);
    rows.push({
      spellId,
      name: live?.name ?? `Spell ${spellId}`,
      icon: live?.icon ?? undefined,
      casts: a.casts,
      // One name only when the spell has one source, which is all the `Environment` guard needs; a
      // multi-source row is by definition not an unowned player effect.
      sourceName: a.sources.size === 1 ? [...a.sources][0]! : '',
      sourceInstances: a.instances.size,
    });
  }
  // Rate is per minute of SAMPLED time, so sum the pulls actually fetched rather than wall-clock
  // span: an encounter's pulls are separated by downtime that never produced a cast.
  const sampledDurationMs = pulls.reduce((n, f) => n + (f.endTime - f.startTime), 0);
  return deriveBossAbilities(rows, {
    maxCastRate: DEFAULT_MAX_CAST_RATE,
    sampledDurationMs,
    playerSpellIds: PLAYER_SPELL_IDS,
    playerSpellNames: PLAYER_SPELL_NAMES,
  });
}

/**
 * Same-source-same-spell dedupe window for dungeon enemy rows: collapses channel/volley
 * spam into one mechanic mark without hiding genuine recasts (dungeon mechanics recur on
 * multi-second cooldowns).
 */
const ENEMY_DEDUPE_MS = 2500;

/**
 * Same-name dedupe window for the raid Boss row, collapsing the sibling ids one mechanic logs
 * under. Measured on QxhvCpGFWrPL64Rg: at 1s it removes 27% of the marks across the tier, and
 * widening it to 2.5s only reaches 31%, so a short window already has the duplicates and the rest
 * would be real recasts. Blink Nova, whose two ids are 7s apart, survives at any of those.
 */
const BOSS_SIBLING_DEDUPE_MS = 1000;

/**
 * The raid Boss row exactly as the cooldown timeline draws it. The Damage taken view reads the same
 * object, so the two views can never disagree about which mechanics a boss cast or when.
 */
export interface RaidBossRow {
  /** Undefined when the encounter has no seed and the report yields no derivable mechanic. */
  source?: 'curated' | 'derived';
  /** One entry per tracked spell id, with masterData's current name and icon. */
  abilities: BossAbilityDef[];
  /** Every pull of the encounter, `[]` when nothing was cast. */
  usesByPull: Map<number, CooldownUse[]>;
}

/**
 * The enemy-cast filter for a raid encounter. A curated encounter scopes by its seed ids; an
 * uncurated one fetches unfiltered and derives (SPEC-BOSS-ROW-AUTO §7: per encounter, so a partial
 * seed is never silently topped up with rows a human left out).
 */
function raidBossFilter(seed: BossAbilityDef[]): string | null {
  return seed.length ? `ability.id in (${seed.map((b) => b.spellId).join(', ')})` : null;
}

/**
 * Build the row from enemy casts already in hand. Derivation reads the same events it renders, so
 * an uncurated encounter costs one unfiltered query rather than a probe and a re-fetch.
 */
function buildRaidBossRow(
  events: WclEvent[],
  pulls: EncounterGroup['pulls'],
  meta: ReportMeta,
  seed: BossAbilityDef[],
): RaidBossRow {
  const derived = seed.length === 0;
  const tracked = derived ? deriveBossRow(events, pulls, meta) : seed;
  const resolve = makeBossAbilityResolver(meta, tracked);
  const byFight = groupByFight(events);
  const usesByPull = new Map<number, CooldownUse[]>();
  for (const fight of pulls) {
    usesByPull.set(
      fight.id,
      tracked.length
        ? normalizeBossCasts(byFight.get(fight.id) ?? [], {
            pullId: fight.id,
            pullStart: fight.startTime,
            resolve,
            siblingDedupeMs: BOSS_SIBLING_DEDUPE_MS,
          })
        : [],
    );
  }
  return {
    source: tracked.length ? (derived ? 'derived' : 'curated') : undefined,
    abilities: tracked.map((b) => resolve(b.spellId)!),
    usesByPull,
  };
}

/** Join the cooldown read or replay its validated ranges, including a split or growing report.
 * A standalone analysis request with no timeline keeps its narrower, independent queries. */
export function getAnalysisStreams(
  meta: ReportMeta, encounter: EncounterGroup, fresh: boolean, abilities?: Map<number, AbilityDef>,
) {
  if (encounter.kind !== 'raid' || meta.snapshot == null || meta.segments == null) return null;
  const timeline = findRaidTimeline(meta.code, encounter, fresh);
  if (!timeline) return null;
  return getRaidEvents(meta, encounter, trackedCastFilter(abilities ?? loadAbilityMap()),
    raidBossFilter(bossAbilitiesFor(encounter.encounterID)), fresh, { timeline });
}

export async function getRaidBossRow(
  code: string,
  encounter: EncounterGroup,
  meta: ReportMeta,
  fresh: boolean,
  // An explicit null is a known miss. Only callers without a lookup need one here.
  streams = getAnalysisStreams(meta, encounter, fresh),
): Promise<RaidBossRow> {
  const seed = bossAbilitiesFor(encounter.encounterID);
  const { pulls } = encounter;
  const events = streams ? (await streams)[2] : await fetchEnemyCasts(
    code, pulls.map((f) => f.id), Math.min(...pulls.map((f) => f.startTime)),
    Math.max(...pulls.map((f) => f.endTime)), raidBossFilter(seed), fresh, true, analysisVersion(meta, encounter),
  );
  return buildRaidBossRow(events, pulls, meta, seed);
}

/**
 * Only which mechanics the row tracks. A curated encounter answers from the seed and masterData
 * with no WCL request; an uncurated one needs the casts to derive from, on the same cached (and
 * coalesced) query as {@link getRaidBossRow}.
 */
export async function getRaidBossAbilities(
  code: string,
  encounter: EncounterGroup,
  meta: ReportMeta,
  fresh: boolean,
): Promise<Pick<RaidBossRow, 'source' | 'abilities'>> {
  const seed = bossAbilitiesFor(encounter.encounterID);
  const row = seed.length
    ? buildRaidBossRow([], [], meta, seed)
    : await getRaidBossRow(code, encounter, meta, fresh);
  return { source: row.source, abilities: row.abilities };
}

/**
 * Resolve an enemy spellID for a dungeon run's boss/lieutenant row. No curated whitelist
 * exists for dungeons (SPEC-MPLUS: data-driven v1), so any ability WCL itself names is
 * eligible; melee and unnamed internals are dropped. Source scoping happens separately
 * (filterExpression by gameID + `allowedSources` by report actor id in core).
 */
function makeDungeonEnemyResolver(meta: ReportMeta): (id: number) => BossAbilityDef | undefined {
  const wclAbility = new Map(meta.abilities.map((a) => [a.gameID, a]));
  return (id: number) => {
    if (id <= 1) return undefined; // 0 = none, 1 = melee
    const live = wclAbility.get(id);
    if (!live?.name || live.name === 'Melee') return undefined;
    return { spellId: id, name: live.name, icon: live.icon };
  };
}

/**
 * The in-game NPC ids (`gameID`) behind a dungeon encounter's segment rows: every segment's
 * namesake mob (boss or lieutenant), across all runs. These feed the enemy-cast
 * filterExpression, which matches on gameID, not report actor id (verified live).
 */
function collectSegmentEnemyGameIds(encounter: EncounterGroup, actors: ReportMeta['actors']): number[] {
  const names = new Set(
    encounter.pulls.flatMap((f) => (f.dungeonPulls ?? []).flatMap((dp) => segmentEnemyNames(dp.name))),
  );
  const ids = new Set<number>();
  for (const a of actors) {
    if (a.type !== 'NPC' && a.type !== 'Boss') continue;
    if (a.gameID != null && names.has(a.name)) ids.add(a.gameID);
  }
  return [...ids];
}

/** Map actorId -> role from WCL playerDetails for a set of fights. */
export async function getRoleMap(
  code: string,
  fightIDs: number[],
  fresh: boolean,
  raid = false,
  version?: string,
): Promise<Map<number, Role>> {
  const map = new Map<number, Role>();
  try {
    // A role-swapper comes back once per role bucket; keep the role they played most.
    const players = await getPlayers(code, fightIDs, fresh, raid, version);
    for (const [id, { role }] of players) map.set(id, role);
  } catch {
    // roles are best-effort; timeline still renders without them
  }
  return map;
}

/**
 * Build an ability resolver that prefers WCL `masterData` names/icons (current per-patch) over
 * the seed cosmetics, falling back to the taxonomy entry. Shared by the cooldown and death
 * services so both render current icons without per-slug guesswork (spec §7).
 */
export function makeAbilityResolver(
  meta: ReportMeta,
  abilityMap: Map<number, AbilityDef>,
): (id: number) => AbilityDef | undefined {
  const wclAbility = new Map(meta.abilities.map((a) => [a.gameID, a]));
  // Alias id -> the canonical def it folds into (e.g. every health-potion variant -> one "Health
  // Potion"), built once so a cast of any variant resolves to the single shared marker/icon.
  const aliasIndex = new Map<number, AbilityDef>();
  for (const def of abilityMap.values()) {
    for (const alias of def.aliases ?? []) aliasIndex.set(alias, def);
  }
  return (id: number) => {
    const def = abilityMap.get(id) ?? aliasIndex.get(id);
    if (!def) return undefined;
    // Folded entries and consumables keep their canonical id + generic NAME (one stable identity for
    // grouping/filtering), but each cast carries the ACTUAL variant's icon so the timeline shows what
    // was really used (Light's Potential vs Potion of Recklessness). The curated seed icon is only the
    // filter's representative; markers prefer the live per-variant icon.
    if (def.aliases?.length || def.category === 'consumable') {
      const live = wclAbility.get(id);
      return live?.icon ? { ...def, icon: live.icon } : def;
    }
    const live = wclAbility.get(id);
    if (!live) return def;
    return { ...def, name: live.name ?? def.name, icon: live.icon ?? def.icon };
  };
}

/** A single filter and id order keep raid cooldowns and death audits on the same cached pages. */
export function trackedCastFilter(abilityMap: Map<number, AbilityDef>): string | null {
  const aliases = [...abilityMap.values()].flatMap((d) => d.aliases ?? []);
  const ids = [...abilityMap.keys(), ...aliases];
  return ids.length ? `ability.id in (${ids.join(', ')})` : null;
}

export function groupByFight(events: WclEvent[]): Map<number, WclEvent[]> {
  const byFight = new Map<number, WclEvent[]>();
  for (const e of events) {
    if (e.fight == null) continue;
    const list = byFight.get(e.fight);
    if (list) list.push(e);
    else byFight.set(e.fight, [e]);
  }
  return byFight;
}

interface PreviewOptions {
  priorityPullId?: number;
  onPreview?: (preview: EncounterCooldownPreview) => void;
}

export interface BuildCooldownsOptions extends PreviewOptions {
  /** In flight while the event streams load. Compare uses the supplied metadata as-is. */
  hydratedReport?: Promise<ReportMeta>;
  roles?: Promise<Map<number, Role>>;
  /**
   * Exactly which fights to build. The encounter path passes every pull of the encounter (its
   * existing behaviour); an M+ Compare row passes a single fight. These ids are part of the events
   * cache key, so their ORDER matters: pass them chronologically, as `encounter.pulls` already is.
   */
  fightIDs: number[];
  /**
   * Scope casts and deaths to one player (Compare rows). Omitted = every player, which keeps the
   * query and variables byte-identical to today so cached responses keep hitting.
   */
  sourceActorId?: number;
  /** Fetch the boss/lieutenant reference row. Default true (today's behaviour). */
  includeEnemies?: boolean;
  /** Fetch death markers. Default true. */
  includeDeaths?: boolean;
  /** Resolve roles via playerDetails. Default true. Compare rows don't need it (single spec). */
  includeRoles?: boolean;
  fresh?: boolean;
}

/**
 * Build a cooldown timeline for a set of fights within one encounter.
 *
 * Every option defaults to what `getEncounterCooldowns` did before this was extracted, so the built
 * raid and single-run keystone views are unchanged (see
 * `test/mplusCompare/cooldowns-characterization.test.ts`, which pins the exact upstream queries and
 * output). Compare narrows it to one fight, one actor, no enemies and no roles
 * (`docs/SPEC-MPLUS-COMPARE.md` §5).
 *
 * The caller supplies `meta` so it can choose whether to hydrate player scope: a Compare row does
 * not need it and skipping it avoids a playerDetails fetch over every fight in the report.
 */
export async function buildCooldowns(
  code: string,
  meta: ReportMeta,
  encounter: EncounterGroup,
  opts: BuildCooldownsOptions,
): Promise<EncounterCooldownTimeline> {
  const { fightIDs, sourceActorId } = opts;
  const fresh = opts.fresh ?? false;
  const includeEnemies = opts.includeEnemies ?? true;
  const includeDeaths = opts.includeDeaths ?? true;
  const includeRoles = opts.includeRoles ?? true;
  const encounterID = encounter.encounterID;

  // Every requested fight must belong to this encounter. Silently ignoring a stray id would build
  // a different set of fights than the caller asked for while still sending the id upstream, so the
  // response would be cached under a key that misdescribes it.
  const known = new Set(encounter.pulls.map((f) => f.id));
  const unknown = fightIDs.filter((id) => !known.has(id));
  if (!fightIDs.length || unknown.length) {
    throw new Error(
      `Fights [${unknown.join(', ')}] are not in encounter ${encounterID} of report ${code}`,
    );
  }

  // Narrow the encounter to the requested fights. When they are all of them (the encounter path)
  // this is the identical object, so the built views see no change at all.
  const wanted = new Set(fightIDs);
  const pulls = encounter.pulls.filter((f) => wanted.has(f.id));
  const scoped: EncounterGroup =
    pulls.length === encounter.pulls.length ? encounter : { ...encounter, pulls };

  const abilityMap = loadAbilityMap();
  const filter = trackedCastFilter(abilityMap);

  const resolve = makeAbilityResolver(meta, abilityMap);

  // Enemy rows differ by kind. Raid: the shared Boss row (curated seed, else derived), so the
  // Damage taken view draws the very same marks. Dungeon: no whitelist; filter by the segments'
  // namesake boss/lieutenant NPCs instead (gameID space; SPEC-MPLUS §3) and let masterData name any
  // ability they cast; no such NPC -> no extra query.
  const isDungeon = scoped.kind === 'dungeon';
  const enemyGameIds =
    isDungeon && includeEnemies ? collectSegmentEnemyGameIds(scoped, meta.actors) : [];

  const seedAbilities = isDungeon || !includeEnemies ? [] : bossAbilitiesFor(encounterID);
  const deriveRow = !isDungeon && includeEnemies && seedAbilities.length === 0;
  const bossFilter = isDungeon
    ? enemyGameIds.length ? `source.id in (${enemyGameIds.join(', ')})` : null
    : raidBossFilter(seedAbilities);

  const start = Math.min(...pulls.map((f) => f.startTime));
  const end = Math.max(...pulls.map((f) => f.endTime));

  function assemble(
    [casts, deaths, enemies]: RaidStreams, roleMap: Map<number, Role>, hydrated: ReportMeta, partial: boolean,
  ) {
    const affixMap = new Map((hydrated.affixes ?? []).map((a) => [a.id, a]));
    // Derivation uses the whole encounter's cast rates. Never infer a mechanic from two pulls.
    const bossRow = !isDungeon && includeEnemies && !(deriveRow && partial)
      ? buildRaidBossRow(enemies, pulls, meta, seedAbilities)
      : undefined;
    // Keep the entire roster, pull numbers and time axis even before every pull has events.
    const timeline = buildEncounterCooldownTimeline(scoped, hydrated.actors, groupByFight(casts), resolve, {
      roleMap,
      deathsByPull: groupDeaths(scoped, deaths),
      bossEventsByPull: isDungeon ? groupByFight(enemies) : undefined,
      bossResolve: enemyGameIds.length ? makeDungeonEnemyResolver(meta) : undefined,
      affixResolve: (id) => affixMap.get(id),
      enemyDedupeMs: ENEMY_DEDUPE_MS,
      bossSiblingDedupeMs: BOSS_SIBLING_DEDUPE_MS,
    });
    if (bossRow) {
      for (const pull of timeline.pulls) pull.bossUses = bossRow.usesByPull.get(pull.pullId) ?? [];
      if (bossRow.source) timeline.bossRowSource = bossRow.source;
    }
    return timeline;
  }

  // Only the full raid view shares completed pulls. A preview observes the same read and
  // waits for both player scopes without holding up the remaining event requests.
  const fullRaid = !isDungeon && meta.snapshot != null && meta.segments != null &&
    sourceActorId == null && includeDeaths && includeEnemies &&
    pulls.length === encounter.pulls.length;
  const preview = opts.onPreview;
  const events = fullRaid
    ? getRaidEvents(meta, scoped, filter, bossFilter, fresh, {
        priorityPullId: opts.priorityPullId,
        onPreview: preview && (async (readyPullIds, streams) => {
          const [roles, report] = await players;
          preview({ ...assemble(streams, roles, report, true), readyPullIds });
        }),
      })
    : Promise.all([
        fetchEvents(code, fightIDs, start, end, 'Casts', filter, fresh, { sourceID: sourceActorId, strict: !isDungeon }),
        includeDeaths
          ? fetchEvents(code, fightIDs, start, end, 'Deaths', null, fresh, { sourceID: sourceActorId, strict: !isDungeon })
          : [],
        bossFilter || deriveRow ? fetchEnemyCasts(code, fightIDs, start, end, bossFilter, fresh, !isDungeon) : [],
      ] as const);
  const players = Promise.all([
    includeRoles ? opts.roles ?? getRoleMap(code, fightIDs, fresh, !isDungeon, meta.snapshot) : new Map<number, Role>(),
    opts.hydratedReport ?? meta,
  ]);
  const [streams, [roleMap, hydrated]] = await Promise.all([events, players]);
  const timeline = assemble(streams, roleMap, hydrated, false);

  // MDT display-id join for the segment rosters (dungeon only): fills portrait art for mobs
  // WCL left without a curated icon. Best-effort — undefined leaves the payload unchanged.
  const displayIds = isDungeon && includeEnemies ? await getDungeonDisplayIds(scoped.name) : undefined;

  if (displayIds) {
    for (const pull of timeline.pulls) {
      for (const seg of pull.segments ?? []) {
        for (const enemy of seg.enemies ?? []) {
          const d = displayIds.byId[enemy.gameID] ?? displayIds.byName[normalizeName(enemy.name)];
          if (d != null) enemy.displayId = d;
        }
      }
    }
  }
  if (sourceActorId == null) return timeline;

  // Scoping the FETCH is not enough to scope the RESULT. buildEncounterCooldownTimeline builds a
  // row for every player in the fight's `friendlyPlayers` (normalize.ts:365), so a Compare row
  // would come back as five players: one populated and four empty, breaking the board's "one
  // player per row" contract while every "the selected player is present" assertion still passed.
  //
  // Filtered here at the boundary rather than by narrowing `friendlyPlayers` upstream: this holds
  // even if an unexpected event or death for another actor slips through and would otherwise
  // recreate a row.
  return {
    ...timeline,
    pulls: timeline.pulls.map((pull) => ({
      ...pull,
      players: pull.players.filter((p) => p.actorId === sourceActorId),
    })),
  };
}

/**
 * Build the M1 payload: every tracked cooldown use, per player, across every pull of an
 * encounter, plus roles, phases, and deaths. Raid updates reuse the verified event pages of
 * finished pulls. A forced refresh rebuilds coverage from the entire encounter.
 *
 * Report-wide specs and encounter-specific roles are distinct. Start them in the same turn
 * so identical scopes share one WCL request, even during a forced refresh.
 */
export async function getEncounterCooldowns(
  code: string,
  encounterID: number,
  opts: PreviewOptions & { fresh?: boolean; difficulty?: number; includeReport?: boolean } = {},
): Promise<EncounterCooldownResponse> {
  // For an in-progress (live) report, `fresh` bypasses cached reads so newly-uploaded pulls show.
  const fresh = opts.fresh ?? false;
  const { meta, encounter, roles, hydratedReport } = await getEncounterSnapshot(code, encounterID, {
    ...opts, includeAffixes: 'hydrate',
  });
  // Without upload counters we can only recover exact pages, never infer completed pull coverage.
  // Keep the sequential, cancellable report read for those requests.
  if (meta.snapshot == null || meta.segments == null) await hydratedReport;
  currentRequestGate()?.throwIfStopped();
  const timeline = await buildCooldowns(code, meta, encounter, {
    fightIDs: encounter.pulls.map((f) => f.id),
    fresh,
    hydratedReport,
    roles,
    priorityPullId: opts.priorityPullId,
    onPreview: opts.onPreview,
  });
  currentRequestGate()?.throwIfStopped();
  return opts.includeReport ? { ...timeline, report: await hydratedReport } : timeline;
}

/** {@link getRaidBossRow}'s marks per pull, for callers that need only those. */
export async function getBossUsesByPull(
  code: string,
  encounter: EncounterGroup,
  meta: ReportMeta,
  fresh: boolean,
): Promise<Map<number, CooldownUse[]>> {
  return (await getRaidBossRow(code, encounter, meta, fresh)).usesByPull;
}

/**
 * Death offsets per pull, from the (cached) Deaths events stream — the timeline's death markers.
 * Analysis can supply the same streams used by the boss row or the defensive audit.
 */
export async function getDeathsByPull(
  code: string,
  encounter: EncounterGroup,
  fresh: boolean,
  /**
   * `sourceActorId` scopes the fetch to one player. For Deaths, WCL's `sourceID` argument selects
   * the DYING actor even though the event's own `sourceID` is -1 and the victim is in `targetID`
   * (verified: scripts/phase0b-deaths-and-spec.ts). Omitted = every death, as before.
   */
  opts: { sourceActorId?: number; streams?: Promise<RaidStreams> | null; version?: CacheVersion } = {},
): Promise<Map<number, DeathRecord[]>> {
  if (opts.streams && opts.sourceActorId == null) return groupDeaths(encounter, (await opts.streams)[1]);
  const fightIDs = encounter.pulls.map((f) => f.id);
  const start = Math.min(...encounter.pulls.map((f) => f.startTime));
  const end = Math.max(...encounter.pulls.map((f) => f.endTime));
  const deathEvents = await fetchEvents(code, fightIDs, start, end, 'Deaths', null, fresh, {
    sourceID: opts.sourceActorId, strict: encounter.kind === 'raid', version: opts.version,
  });
  return groupDeaths(encounter, deathEvents);
}

function groupDeaths(encounter: EncounterGroup, deathEvents: WclEvent[]): Map<number, DeathRecord[]> {
  const fightStart = new Map(encounter.pulls.map((f) => [f.id, f.startTime]));
  const deathsByPull = new Map<number, DeathRecord[]>();
  for (const e of deathEvents) {
    if (e.fight == null || e.targetID == null) continue;
    const st = fightStart.get(e.fight);
    if (st == null) continue;
    const rec = deathRecord(e, st);
    if (!rec) continue;
    const list = deathsByPull.get(e.fight);
    if (list) list.push(rec);
    else deathsByPull.set(e.fight, [rec]);
  }
  return deathsByPull;
}
