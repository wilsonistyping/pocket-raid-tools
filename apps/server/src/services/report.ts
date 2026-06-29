import { groupFightsByEncounter } from '@raid/core';
import type { ReportMeta, Fight, Actor } from '@raid/core';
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
}

/** Spec from a WCL "Class-Spec" icon string ("DeathKnight-Blood" -> "Blood"); spaces stripped. */
function specFromIcon(icon?: string): string | undefined {
  if (!icon) return undefined;
  const i = icon.indexOf('-');
  return i >= 0 ? icon.slice(i + 1).replace(/\s+/g, '') : undefined;
}

/**
 * Map actorId -> the player's single spec across the whole report (raid night). When a player ran
 * more than one spec we omit them, so the UI falls back to the class icon (comments.md #21).
 * Best-effort: spec is cosmetic, so any failure leaves players class-only.
 */
async function getSpecMap(code: string, fightIDs: number[], cache: boolean): Promise<Map<number, string>> {
  const map = new Map<number, string>();
  try {
    const res = await wclRequest<PlayerDetailsResult>(PLAYER_DETAILS_QUERY, { code, fightIDs }, { cache });
    const pd = res.reportData.report?.playerDetails?.data?.playerDetails;
    const all = [...(pd?.tanks ?? []), ...(pd?.healers ?? []), ...(pd?.dps ?? [])];
    for (const p of all) {
      const distinct = new Set(
        (p.specs ?? [])
          .map((s) => (typeof s === 'string' ? s : s?.spec))
          .filter((s): s is string => !!s)
          .map((s) => s.replace(/\s+/g, '')),
      );
      if (distinct.size > 1) continue; // multi-spec across the night -> class fallback
      const spec = distinct.size === 1 ? [...distinct][0] : specFromIcon(p.icon);
      if (spec) map.set(p.id, spec);
    }
  } catch {
    // spec is best-effort; the UI falls back to class icons
  }
  return map;
}

/** Fetch and normalize a report's metadata: actors + fights grouped into encounters. */
export async function getReportMeta(code: string, opts: { cache?: boolean } = {}): Promise<ReportMeta> {
  const cache = opts.cache ?? true;
  const data = await wclRequest<ReportQueryResult>(REPORT_QUERY, { code }, { cache });
  const report = data.reportData.report;
  if (!report) throw new Error(`Report not found or not accessible: ${code}`);

  // Spec is keyed off the whole report (raid night) so a spec-swapper resolves to multi -> class.
  const specMap = await getSpecMap(code, (report.fights ?? []).map((f) => f.id), cache);
  const actors = (report.masterData.actors ?? []).map((a) =>
    specMap.has(a.id) ? { ...a, spec: specMap.get(a.id) } : a,
  );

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
