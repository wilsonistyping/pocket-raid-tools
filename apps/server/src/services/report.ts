import { createHash } from 'node:crypto';
import { groupFightsByEncounter, detectHeroSpec, resolvePlayerDetails } from '@raid/core';
import type { ReportMeta, Fight, Actor, AffixRef, DungeonPull, RawTalent, RawPlayerDetailsEntry } from '@raid/core';
import { wclRequest } from '../wcl/client.js';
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
        data?: { playerDetails?: { tanks?: RawPlayerDetail[]; healers?: RawPlayerDetail[]; dps?: RawPlayerDetail[] } };
      } | null;
    } | null;
  };
}
interface RawPlayerDetail extends RawPlayerDetailsEntry {
  /** Selected talent loadout (present on logs with combatant info) — read for hero-spec detection. */
  combatantInfo?: { talents?: RawTalent[] };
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
  version?: string,
): Promise<Map<number, PlayerScope>> {
  const map = new Map<number, PlayerScope>();
  try {
    const res = await wclRequest<PlayerDetailsResult>(PLAYER_DETAILS_QUERY, { code, fightIDs }, { refresh, version });
    // A role-swapper comes back once per role bucket; merge their rows before reading the spec.
    const players = resolvePlayerDetails(res.reportData.report?.playerDetails?.data?.playerDetails);
    for (const [id, { spec, entries }] of players) {
      const withTalents = entries.find((e) => e.combatantInfo?.talents?.length) ?? entries[0]!;
      const heroSpec = detectHeroSpec(withTalents.combatantInfo?.talents, classFromIcon(withTalents.icon));
      if (spec || heroSpec) map.set(id, { spec, heroSpec });
    }
  } catch {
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

export interface ReportMetaOptions {
  fresh?: boolean;
  /** Reuse metadata written within the last minute; otherwise re-fetch and replace it. */
  revalidate?: boolean;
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
  const snapshot = await getReportSnapshot(code, opts);
  return opts.hydratePlayerScope === false ? snapshot.meta : snapshot.hydrate();
}

/** Keep the original fight IDs (including trash) so scope can run alongside encounter events. */
export async function getReportSnapshot(code: string, opts: Pick<ReportMetaOptions, 'fresh' | 'revalidate'> = {}) {
  const refresh = opts.fresh ?? false;
  const revalidate = !refresh && (opts.revalidate ?? false);
  const data = await wclRequest<ReportQueryResult>(REPORT_QUERY, { code }, {
    refresh,
    ...(revalidate ? { ttlMs: REPORT_REVALIDATE_MS } : {}),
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

  const affixIds = new Set(fights.flatMap((f) => f.keystoneAffixes ?? []));
  const affixes = await getAffixRefs(affixIds);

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
  async function hydrate(): Promise<ReportMeta> {
    const scopes = await getPlayerScopeMap(code, fights.map((f) => f.id), refresh, meta.snapshot);
    return {
      ...meta,
      actors: actors.map((a) => {
        const scope = scopes.get(a.id);
        return scope ? { ...a, spec: scope.spec ?? a.spec, heroSpec: scope.heroSpec } : a;
      }),
    };
  }
  return { meta, hydrate };
}
