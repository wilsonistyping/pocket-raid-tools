import { createHash } from 'node:crypto';
import { groupFightsByEncounter, findEncounterGroup, detectHeroSpec, resolvePlayerDetails, isKeystoneFight } from '@raid/core';
import type { EncounterGroup, ReportMeta, Fight, Actor, AffixRef, DungeonPull, RawTalent, RawPlayerDetailsEntry, RawPlayerDetailsBuckets, Role } from '@raid/core';
import { wclRequest } from '../wcl/client.js';
import { currentRequestGate } from '../wcl/requestContext.js';
import { AFFIXES_QUERY, PLAYER_DETAILS_QUERY, REPORT_QUERY } from '../wcl/queries.js';

interface RawAbility {
  gameID: number;
  name?: string | null;
  icon?: string | null;
}

/** A fight as REPORT_QUERY returns it: core Fight plus the raw keystone/zone sub-objects. */
interface RawFight extends Omit<Fight, 'gameZoneName' | 'keystoneBonus' | 'keystoneTime' | 'dungeonPulls'> {
  keystoneBonus?: number | null;
  keystoneTime?: number | null;
  gameZone?: { name?: string | null } | null;
  dungeonPulls?: DungeonPull[] | null;
}

interface ReportQueryResult {
  reportData: {
    report: {
      code: string;
      title: string;
      startTime: number;
      endTime: number;
      revision?: number;
      segments?: number;
      zone?: { id: number; name: string } | null;
      guild?: { id: number; name: string; server?: { slug?: string; region?: { slug?: string } | null } | null } | null;
      masterData: { actors: Array<Actor & { icon?: string | null }>; abilities?: RawAbility[] };
      phases?: Array<{ encounterID: number; phases?: Array<{ id: number; name?: string | null }> | null }> | null;
      fights: RawFight[];
    } | null;
  };
}

interface AffixesQueryResult {
  gameData: { affixes?: Array<{ id: number; name?: string | null; icon?: string | null }> | null };
}

function optionalRows<T>(rows: T[] | null | undefined, valid: (row: T) => boolean = (row) => row != null) {
  return rows == null || (Array.isArray(rows) && rows.every(valid));
}

function optionalString(value: unknown): boolean {
  return value == null || typeof value === 'string';
}

function validFight(f: RawFight): boolean {
  return Number.isSafeInteger(f?.id) && Number.isSafeInteger(f.encounterID) && typeof f.name === 'string' &&
    Number.isFinite(f.startTime) && Number.isFinite(f.endTime) &&
    (f.difficulty == null || Number.isSafeInteger(f.difficulty)) &&
    (f.kill == null || typeof f.kill === 'boolean') &&
    (f.fightPercentage == null || Number.isFinite(f.fightPercentage)) &&
    (f.bossPercentage == null || Number.isFinite(f.bossPercentage)) &&
    optionalRows(f.friendlyPlayers, Number.isSafeInteger) &&
    optionalRows(f.phaseTransitions, (p) => Number.isSafeInteger(p?.id) && Number.isFinite(p.startTime));
}

/**
 * A live upload can have empty lists. A missing list or broken row cannot be normalized safely. A
 * fight without an encounter id would group as an unknown encounter, so the boss it belongs to
 * reads as absent; trash carries 0.
 */
function reportProblem(data: ReportQueryResult, code: string): string | undefined {
  const report = data?.reportData?.report;
  if (!report) return `Report not found or not accessible: ${code}`;
  const { fights, masterData, phases } = report;
  const complete = report.code === code && typeof report.title === 'string' &&
    Number.isFinite(report.startTime) && Number.isFinite(report.endTime) &&
    Array.isArray(fights) && fights.every(validFight) &&
    Array.isArray(masterData?.actors) && masterData.actors.every((a) =>
      Number.isSafeInteger(a?.id) && typeof a.name === 'string' && typeof a.type === 'string' &&
      a.type.trim() !== '' && optionalString(a.subType) && optionalString(a.icon)) &&
    optionalRows(masterData.abilities, (a) =>
      Number.isSafeInteger(a?.gameID) && optionalString(a.name) && optionalString(a.icon)) &&
    optionalRows(phases, (e) => Number.isSafeInteger(e?.encounterID) &&
      optionalRows(e.phases, (p) => Number.isSafeInteger(p?.id) && optionalString(p.name)));
  if (!complete) return 'Warcraft Logs returned an incomplete report';
}

/** Normalize a raw fight: flatten gameZone, null -> undefined on keystone fields. */
function normalizeFight(f: RawFight): Fight {
  const { gameZone, dungeonPulls, keystoneBonus, keystoneTime, ...rest } = f;
  return {
    ...rest,
    keystoneLevel: f.keystoneLevel ?? undefined,
    keystoneAffixes: f.keystoneAffixes ?? undefined,
    keystoneBonus: keystoneBonus ?? undefined,
    keystoneTime: keystoneTime ?? undefined,
    gameZoneName: gameZone?.name ?? undefined,
    dungeonPulls: dungeonPulls ?? undefined,
  };
}

/**
 * Affix names/icons for the report's keystone runs, joined from WCL gameData (cached indefinitely;
 * patch-static). Best-effort: a fetch failure just omits the join and the client falls
 * back to "Affix N" labels rather than failing the report load.
 */
async function getAffixRefs(fights: Fight[]): Promise<AffixRef[] | undefined> {
  const ids = new Set(fights.flatMap((f) => f.keystoneAffixes ?? []));
  if (ids.size === 0) return undefined;
  try {
    const res = await wclRequest<AffixesQueryResult>(AFFIXES_QUERY, {});
    const all = res.gameData.affixes ?? [];
    return all
      .filter((a) => ids.has(a.id) && a.name)
      .map((a) => ({ id: a.id, name: a.name!, icon: iconSlug(a.icon) }));
  } catch {
    return undefined;
  }
}

/** Drop the file extension from a WCL icon name to get a Wowhead CDN slug. */
function iconSlug(icon?: string | null): string | undefined {
  if (!icon) return undefined;
  return icon.replace(/\.(jpg|jpeg|png|gif)$/i, '');
}

/**
 * WCL's curated per-NPC icon -> Wowhead CDN slug. Notable enemies get
 * `custom-icon-<wowhead slug>.jpg` (verified live: the inner slug resolves on the same CDN as
 * spell icons); everything else carries a placeholder ("NPC", "Boss") or a player Class-Spec
 * string, none of which are art — dropped.
 */
function npcIconSlug(icon?: string | null): string | undefined {
  if (!icon?.startsWith('custom-icon-')) return undefined;
  return iconSlug(icon.slice('custom-icon-'.length));
}

interface PlayerDetailsResult {
  reportData: {
    report: {
      playerDetails: {
        data?: { playerDetails?: RawPlayerDetailsBuckets<RawPlayerDetail> };
      } | null;
    } | null;
  };
}
interface RawPlayerDetail extends RawPlayerDetailsEntry {
  /** Selected talent loadout (present on logs with combatant info) — read for hero-spec detection. */
  combatantInfo?: { talents?: RawTalent[] };
}

/** Keep the role bucket and usable fields even when one player's enrichment is broken. */
function usablePlayer(p: RawPlayerDetail): RawPlayerDetail {
  const icon = optionalString(p.icon);
  const specs = optionalRows(p.specs, (s) => typeof s === 'string' ||
    (s != null && typeof s === 'object' && optionalString(s.spec) && (s.count == null || Number.isFinite(s.count))));
  const talents = optionalRows(p.combatantInfo?.talents, (t) =>
    t != null && typeof t === 'object' && optionalString(t.name) && (t.id == null || Number.isSafeInteger(t.id)));
  if (icon && specs && talents) return p;
  return {
    id: p.id,
    icon: icon ? p.icon : undefined,
    specs: specs ? p.specs : undefined,
    combatantInfo: talents ? p.combatantInfo : undefined,
  };
}

const INCOMPLETE_ENRICHMENT = 'Warcraft Logs returned invalid player specialization data';

/** Report-wide specs and encounter roles use the same playerDetails payload and cache key. */
export async function getPlayers(code: string, fightIDs: number[], refresh: boolean, raid: boolean, version?: string) {
  // Validation runs on cache hits and upstream responses. Keep a local fallback only for
  // this read. Reject the raw response so a normal retry can still repair the shared key.
  let partial: RawPlayerDetailsBuckets<RawPlayerDetail> | undefined;
  function validate(data: PlayerDetailsResult) {
    partial = undefined;
    const players = data?.reportData?.report?.playerDetails?.data?.playerDetails;
    if (!players || typeof players !== 'object' || Array.isArray(players)) {
      return 'Warcraft Logs returned incomplete player details';
    }
    for (const bucket of ['tanks', 'healers', 'dps'] as const) {
      const rows = players[bucket];
      if (rows == null) continue;
      if (!Array.isArray(rows) || !rows.every((p) => Number.isSafeInteger(p?.id))) {
        return 'Warcraft Logs returned incomplete player details';
      }
      if (rows.some((p) => usablePlayer(p) !== p)) {
        partial ??= { ...players };
        partial[bucket] = rows.map(usablePlayer);
      }
    }
    if (partial) return INCOMPLETE_ENRICHMENT;
  }
  try {
    const res = await wclRequest<PlayerDetailsResult>(PLAYER_DETAILS_QUERY, { code, fightIDs }, {
      refresh, version,
      ...(raid ? { validate } : {}),
    });
    return resolvePlayerDetails(res.reportData.report?.playerDetails?.data?.playerDetails);
  } catch (error) {
    if (partial && error instanceof Error && error.message === INCOMPLETE_ENRICHMENT) {
      notFinal();
      return resolvePlayerDetails(partial);
    }
    throw error;
  }
}

/** Class token from a WCL "Class-Spec" icon string ("DeathKnight-Blood" -> "DeathKnight"). */
function classFromIcon(icon?: string): string | undefined {
  if (!icon) return undefined;
  const i = icon.indexOf('-');
  return (i >= 0 ? icon.slice(0, i) : icon).replace(/\s+/g, '') || undefined;
}

/** A player's resolved scope: single spec (raid-night) + detected hero-talent tree. */
interface PlayerScope {
  spec?: string;
  heroSpec?: string;
  role: Role;
}

/**
 * Map actorId -> the player's spec + hero spec across the whole report (raid night). Spec: when a
 * player ran more than one spec we omit it, so the UI falls back to the class icon (comments.md #21).
 * Hero spec: detected from `combatantInfo.talents` (absent on older logs -> undefined). Both are
 * best-effort. A failed hero lookup leaves the player's spec and role intact.
 */
async function getPlayerScopeMap(
  code: string,
  fightIDs: number[],
  refresh: boolean,
  raid: boolean,
  version?: string,
): Promise<Map<number, PlayerScope>> {
  const map = new Map<number, PlayerScope>();
  try {
    const players = await getPlayers(code, fightIDs, refresh, raid, version);
    for (const [id, { spec, entries, role }] of players) {
      const scope: PlayerScope = { spec, role };
      map.set(id, scope);
      try {
        const withTalents = entries.find((e) => e.combatantInfo?.talents?.length);
        if (withTalents) scope.heroSpec = detectHeroSpec(withTalents.combatantInfo?.talents, classFromIcon(withTalents.icon));
      } catch {
        // A failed hero lookup affects only this player's hero tree.
      }
    }
  } catch {
    notFinal();
    // best-effort; the UI falls back to class icons / class-spec scoping
  }
  return map;
}

// WCL exposes report.endTime as the timestamp of the last uploaded event, not an "upload finished"
// flag. A cached mid-raid snapshot therefore cannot be distinguished from a completed report just
// by inspecting its payload. UI report loads opt into this short TTL so an open live report can
// poll without freezing its fight list. Bulk consumers such as M+ Compare do not opt in, preserving
// immutable-cache economics for the many historical reports they scan.
export const REPORT_REVALIDATE_MS = 60_000;
// A phone that was locked or offline missed its polls, so its first check may not get a copy that
// predates them. Ordinary polls keep the longer age: each new snapshot costs every open section a read.
export const REPORT_CATCH_UP_MS = 20_000;

interface SnapshotOptions {
  fresh?: boolean;
  /** Resolve names and icons eagerly by default, during hydration, or never. Affix IDs stay on the fights. */
  includeAffixes?: boolean | 'hydrate';
}

export interface ReportMetaOptions extends SnapshotOptions {
  /** Reuse metadata written within the last minute; otherwise re-fetch and replace it. */
  revalidate?: boolean;
  /** Tighten `revalidate` to REPORT_CATCH_UP_MS. */
  catchUp?: boolean;
  /**
   * Resolve each player's spec/heroSpec via `playerDetails` (default true).
   *
   * Set false for callers that need only the report's structure (fights, `friendlyPlayers`,
   * `masterData`, keystone fields, `dungeonPulls`) and already know who they are looking for. That
   * skips a `playerDetails` fetch over EVERY fight in the report, which is not free: ~2 rate-limit
   * points per cold report, and the M+ Compare board would otherwise pay it once per ranked run for
   * data it never reads (the ranking already supplies class and spec). See
   * `docs/SPEC-MPLUS-COMPARE.md` §5.
   *
   * Actors then carry only what `masterData` gives (class via `subType`), with `spec`/`heroSpec`
   * left as-is rather than resolved. Default true so every existing caller is unchanged.
   */
  hydratePlayerScope?: boolean;
}

/** Fetch and normalize a report's metadata: actors + fights grouped into encounters. */
export async function getReportMeta(code: string, opts: ReportMetaOptions = {}): Promise<ReportMeta> {
  // Compare reads only structure. Overview defers player scope too, but still needs a valid raid report.
  const snapshot = await getReportSnapshot(code, opts, opts.hydratePlayerScope !== false);
  return opts.hydratePlayerScope === false ? snapshot.meta : snapshot.hydrate();
}

type EncounterOptions = SnapshotOptions & { difficulty?: number };

/** Keep the original fight IDs (including trash) so scope can run alongside encounter events. */
export async function getReportSnapshot(
  code: string, opts: SnapshotOptions & Pick<ReportMetaOptions, 'revalidate' | 'catchUp'> = {}, validateReport = true,
) {
  const refresh = opts.fresh ?? false;
  const revalidate = !refresh && (opts.revalidate ?? false);
  const data = await wclRequest<ReportQueryResult>(REPORT_QUERY, { code }, {
    refresh,
    ...(revalidate ? { ttlMs: opts.catchUp ? REPORT_CATCH_UP_MS : REPORT_REVALIDATE_MS } : {}),
    validate: validateReport ? (r) => reportProblem(r, code) : undefined,
  });
  const report = data.reportData.report;
  if (!report) throw new Error(`Report not found or not accessible: ${code}`);

  const fights = (report.fights ?? []).map(normalizeFight);

  const actors = (report.masterData.actors ?? []).map(({ icon, ...a }): Actor => {
    const slug = npcIconSlug(icon);
    return slug ? { ...a, iconSlug: slug } : a;
  });

  const guild = report.guild
    ? {
        id: report.guild.id,
        name: report.guild.name,
        serverSlug: report.guild.server?.slug ?? undefined,
        serverRegion: report.guild.server?.region?.slug ?? undefined,
      }
    : undefined;

  // A slow catalog retry must not delay registration of a shareable raid timeline.
  const deferAffixes = opts.includeAffixes === 'hydrate' && report.revision != null && report.segments != null;
  const affixes = opts.includeAffixes === false || deferAffixes ? undefined : await getAffixRefs(fights);

  const phaseNames: NonNullable<ReportMeta['phaseNames']> = {};
  for (const enc of report.phases ?? []) {
    const names: Record<number, string> = {};
    for (const p of enc.phases ?? []) if (p.name) names[p.id] = p.name;
    phaseNames[enc.encounterID] = names;
  }

  const meta: ReportMeta = {
    code: report.code,
    revision: report.revision,
    segments: report.segments,
    snapshot: report.revision == null ? undefined : createHash('sha256')
      .update(JSON.stringify([report.revision, report.segments, report.endTime, fights]))
      .digest('hex'),
    title: report.title,
    startTime: report.startTime,
    endTime: report.endTime,
    actors,
    abilities: (report.masterData.abilities ?? []).map((a) => ({
      gameID: a.gameID,
      name: a.name ?? undefined,
      icon: iconSlug(a.icon),
    })),
    encounters: groupFightsByEncounter(fights),
    guild,
    zoneName: report.zone?.name ?? undefined,
    affixes,
    phaseNames,
  };

  const fightIDs = fights.map((f) => f.id);
  const raid = fights.some((f) => f.encounterID > 0 && !isKeystoneFight(f));
  let scope: Promise<Map<number, PlayerScope>> | undefined;
  function players() {
    return scope ??= getPlayerScopeMap(code, fightIDs, refresh, raid, meta.snapshot);
  }
  async function hydrate(): Promise<ReportMeta> {
    const [resolvedAffixes, scopes] = deferAffixes
      ? await Promise.all([getAffixRefs(fights), players()])
      : [affixes, await players()];
    return {
      ...meta,
      affixes: resolvedAffixes,
      actors: actors.map((a) => {
        const scope = scopes.get(a.id);
        return scope?.spec || scope?.heroSpec ? { ...a, spec: scope.spec ?? a.spec, heroSpec: scope.heroSpec } : a;
      }),
    };
  }
  return { meta, hydrate, players, fightIDs };
}

/** The encounter, noting on the request which snapshot its answer will be final for. */
export function encounterOf(meta: ReportMeta, encounterID: number, difficulty?: number): EncounterGroup {
  const encounter = findEncounterGroup(meta.encounters, encounterID, difficulty);
  if (!encounter) throw new Error(`Encounter ${encounterID} not found in report ${meta.code}`);
  const gate = currentRequestGate();
  // An unfinished pull gains events without the report changing.
  if (gate) gate.finalFor = encounter.pulls.every((p) => p.inProgress === false) ? meta.snapshot : undefined;
  return encounter;
}

/** Something optional failed to load, and the next read may have it. */
export function notFinal(): void {
  const gate = currentRequestGate();
  if (gate) gate.finalFor = undefined;
}

/** Share player details only when both lists cover the same fights in the same order. */
export async function getEncounterSnapshot(
  code: string, encounterID: number, opts: EncounterOptions,
) {
  const { meta, hydrate, players, fightIDs } = await getReportSnapshot(code, opts);
  const encounter = encounterOf(meta, encounterID, opts.difficulty);
  const sameScope = encounter.kind === 'raid' && fightIDs.length === encounter.pulls.length &&
    fightIDs.every((id, i) => id === encounter.pulls[i]!.id);
  const roles = sameScope ? players().then((map) => new Map([...map].map(([id, p]) => [id, p.role]))) : undefined;
  return { meta, encounter, roles, hydratedReport: hydrate() };
}

export async function getEncounterMeta(code: string, encounterID: number, opts: EncounterOptions) {
  const { encounter, roles, hydratedReport } = await getEncounterSnapshot(code, encounterID, opts);
  return { meta: await hydratedReport, encounter, roles: await roles };
}
