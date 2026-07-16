import { groupFightsByEncounter, detectHeroSpec } from '@raid/core';
import type { ReportMeta, Fight, Actor, AffixRef, DungeonPull, RawTalent } from '@raid/core';
import { isCached, wclRequest } from '../wcl/client.js';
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
      zone?: { id: number; name: string } | null;
      guild?: { id: number; name: string; server?: { slug?: string; region?: { slug?: string } | null } | null } | null;
      masterData: { actors: Actor[]; abilities?: RawAbility[] };
      fights: RawFight[];
    } | null;
  };
}

interface AffixesQueryResult {
  gameData: { affixes?: Array<{ id: number; name?: string | null; icon?: string | null }> | null };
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
 * Affix names/icons for the given ids, joined from WCL gameData (cached indefinitely;
 * patch-static). Best-effort: a fetch failure just omits the join and the client falls
 * back to "Affix N" labels rather than failing the report load.
 */
async function getAffixRefs(ids: Set<number>): Promise<AffixRef[] | undefined> {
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

interface PlayerDetailsResult {
  reportData: {
    report: {
      playerDetails: {
        data?: { playerDetails?: { tanks?: RawPlayerDetail[]; healers?: RawPlayerDetail[]; dps?: RawPlayerDetail[] } };
      } | null;
    } | null;
  };
}
interface RawPlayerDetail {
  id: number;
  /** WCL "Class-Spec" string, e.g. "DeathKnight-Blood" (or just the class when spec is unknown). */
  icon?: string;
  /** Specs the player ran across the queried fights; length > 1 means they swapped. */
  specs?: Array<string | { spec?: string }>;
  /** Selected talent loadout (present on logs with combatant info) — read for hero-spec detection. */
  combatantInfo?: { talents?: RawTalent[] };
}

/** Class token from a WCL "Class-Spec" icon string ("DeathKnight-Blood" -> "DeathKnight"). */
function classFromIcon(icon?: string): string | undefined {
  if (!icon) return undefined;
  const i = icon.indexOf('-');
  return (i >= 0 ? icon.slice(0, i) : icon).replace(/\s+/g, '') || undefined;
}

/** Spec from a WCL "Class-Spec" icon string ("DeathKnight-Blood" -> "Blood"); spaces stripped. */
function specFromIcon(icon?: string): string | undefined {
  if (!icon) return undefined;
  const i = icon.indexOf('-');
  return i >= 0 ? icon.slice(i + 1).replace(/\s+/g, '') : undefined;
}

/** A player's resolved scope: single spec (raid-night) + detected hero-talent tree. */
interface PlayerScope {
  spec?: string;
  heroSpec?: string;
}

/**
 * Map actorId -> the player's spec + hero spec across the whole report (raid night). Spec: when a
 * player ran more than one spec we omit it, so the UI falls back to the class icon (comments.md #21).
 * Hero spec: detected from `combatantInfo.talents` (absent on older logs -> undefined). Both are
 * best-effort — any failure leaves players class-only.
 */
async function getPlayerScopeMap(
  code: string,
  fightIDs: number[],
  refresh: boolean,
): Promise<Map<number, PlayerScope>> {
  const map = new Map<number, PlayerScope>();
  try {
    const res = await wclRequest<PlayerDetailsResult>(PLAYER_DETAILS_QUERY, { code, fightIDs }, { refresh });
    const pd = res.reportData.report?.playerDetails?.data?.playerDetails;
    const all = [...(pd?.tanks ?? []), ...(pd?.healers ?? []), ...(pd?.dps ?? [])];
    for (const p of all) {
      const distinct = new Set(
        (p.specs ?? [])
          .map((s) => (typeof s === 'string' ? s : s?.spec))
          .filter((s): s is string => !!s)
          .map((s) => s.replace(/\s+/g, '')),
      );
      const spec = distinct.size > 1 ? undefined : distinct.size === 1 ? [...distinct][0] : specFromIcon(p.icon);
      const heroSpec = detectHeroSpec(p.combatantInfo?.talents, classFromIcon(p.icon));
      if (spec || heroSpec) map.set(p.id, { spec, heroSpec });
    }
  } catch {
    // best-effort; the UI falls back to class icons / class-spec scoping
  }
  return map;
}

// Report data is only immutable once the log FINISHES uploading, but the cache treats every
// response as immutable — so a log opened mid-raid froze its fight list at that moment forever
// (only a manual ?fresh=1 healed it). Reports whose latest activity (endTime) is recent are
// treated as possibly-live: their cached metadata auto-refreshes, throttled per report code so
// a busy live view costs at most one extra meta query every couple of minutes. Event caches
// self-heal from there (their keys include the meta-derived fight ids/windows). The same
// throttle retries a cached `report: null` snapshot (a log opened before its first fight
// uploaded, which would otherwise 404 forever).
const LIVE_WINDOW_MS = 3 * 60 * 60 * 1000;
const REFRESH_THROTTLE_MS = 2 * 60 * 1000;
const lastMetaRefresh = new Map<string, number>();

export interface ReportMetaOptions {
  fresh?: boolean;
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
  let refresh = opts.fresh ?? false;
  const hydratePlayerScope = opts.hydratePlayerScope ?? true;
  const hadCache = !refresh && isCached(REPORT_QUERY, { code });
  let data = await wclRequest<ReportQueryResult>(REPORT_QUERY, { code }, { refresh });
  let report = data.reportData.report;

  const now = Date.now();
  const throttled = now - (lastMetaRefresh.get(code) ?? 0) < REFRESH_THROTTLE_MS;
  const staleLive = hadCache && !!report && now - report.endTime < LIVE_WINDOW_MS;
  const cachedNull = hadCache && !report;
  if (refresh) {
    lastMetaRefresh.set(code, now);
  } else if (!throttled && (staleLive || cachedNull)) {
    lastMetaRefresh.set(code, now);
    data = await wclRequest<ReportQueryResult>(REPORT_QUERY, { code }, { refresh: true });
    report = data.reportData.report;
    refresh = true; // the roster can have grown too — re-pull the playerDetails scope below
  }
  if (!report) throw new Error(`Report not found or not accessible: ${code}`);

  const fights = (report.fights ?? []).map(normalizeFight);

  // Spec is keyed off the whole report (raid night) so a spec-swapper resolves to multi -> class;
  // hero spec rides along from the same playerDetails fetch. Skipped entirely when the caller does
  // not need it, which avoids a playerDetails fetch over every fight (see ReportMetaOptions).
  const scopeMap = hydratePlayerScope
    ? await getPlayerScopeMap(code, fights.map((f) => f.id), refresh)
    : new Map<number, PlayerScope>();
  const actors = (report.masterData.actors ?? []).map((a) => {
    const scope = scopeMap.get(a.id);
    return scope ? { ...a, spec: scope.spec ?? a.spec, heroSpec: scope.heroSpec } : a;
  });

  const guild = report.guild
    ? {
        id: report.guild.id,
        name: report.guild.name,
        serverSlug: report.guild.server?.slug ?? undefined,
        serverRegion: report.guild.server?.region?.slug ?? undefined,
      }
    : undefined;

  const affixIds = new Set(fights.flatMap((f) => f.keystoneAffixes ?? []));
  const affixes = await getAffixRefs(affixIds);

  return {
    code: report.code,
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
  };
}
