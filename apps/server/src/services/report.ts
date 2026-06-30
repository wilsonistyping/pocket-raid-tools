import { groupFightsByEncounter, detectHeroSpec } from '@raid/core';
import type { ReportMeta, Fight, Actor, RawTalent } from '@raid/core';
import { wclRequest } from '../wcl/client.js';
import { PLAYER_DETAILS_QUERY, REPORT_QUERY } from '../wcl/queries.js';

interface RawAbility {
  gameID: number;
  name?: string | null;
  icon?: string | null;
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
      fights: Fight[];
    } | null;
  };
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

/** Fetch and normalize a report's metadata: actors + fights grouped into encounters. */
export async function getReportMeta(code: string, opts: { fresh?: boolean } = {}): Promise<ReportMeta> {
  const refresh = opts.fresh ?? false;
  const data = await wclRequest<ReportQueryResult>(REPORT_QUERY, { code }, { refresh });
  const report = data.reportData.report;
  if (!report) throw new Error(`Report not found or not accessible: ${code}`);

  // Spec is keyed off the whole report (raid night) so a spec-swapper resolves to multi -> class;
  // hero spec rides along from the same playerDetails fetch.
  const scopeMap = await getPlayerScopeMap(code, (report.fights ?? []).map((f) => f.id), refresh);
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
    encounters: groupFightsByEncounter(report.fights ?? []),
    guild,
    zoneName: report.zone?.name ?? undefined,
  };
}
