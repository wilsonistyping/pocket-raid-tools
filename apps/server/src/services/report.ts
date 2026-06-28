import { groupFightsByEncounter } from '@raid/core';
import type { ReportMeta, Fight, Actor } from '@raid/core';
import { wclRequest } from '../wcl/client.js';
import { REPORT_QUERY } from '../wcl/queries.js';

interface ReportQueryResult {
  reportData: {
    report: {
      code: string;
      title: string;
      startTime: number;
      endTime: number;
      masterData: { actors: Actor[] };
      fights: Fight[];
    } | null;
  };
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
    encounters: groupFightsByEncounter(report.fights ?? []),
  };
}
