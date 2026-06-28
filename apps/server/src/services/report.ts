import { groupFightsByEncounter } from '@raid/core';
import type { ReportMeta, Fight, Actor } from '@raid/core';
import { wclRequest } from '../wcl/client.js';
import { REPORT_QUERY } from '../wcl/queries.js';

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

/** Fetch and normalize a report's metadata: actors + fights grouped into encounters. */
export async function getReportMeta(code: string, opts: { cache?: boolean } = {}): Promise<ReportMeta> {
  const data = await wclRequest<ReportQueryResult>(REPORT_QUERY, { code }, { cache: opts.cache ?? true });
  const report = data.reportData.report;
  if (!report) throw new Error(`Report not found or not accessible: ${code}`);

  return {
    code: report.code,
    title: report.title,
    startTime: report.startTime,
    endTime: report.endTime,
    actors: report.masterData.actors ?? [],
    abilities: (report.masterData.abilities ?? []).map((a) => ({
      gameID: a.gameID,
      name: a.name ?? undefined,
      icon: iconSlug(a.icon),
    })),
    encounters: groupFightsByEncounter(report.fights ?? []),
  };
}
