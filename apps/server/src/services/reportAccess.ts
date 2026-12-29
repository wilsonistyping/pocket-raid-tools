import { setTimeout as delay } from 'node:timers/promises';
import { ClientError } from 'graphql-request';
import { cachedAgeMs, wclRequest } from '../wcl/client.js';
import { REPORT_ACCESS_QUERY, REPORT_QUERY } from '../wcl/queries.js';

/** How long one successful read of a report counts as proof that anyone may still read it. */
const REPORT_ACCESS_MS = 10 * 60 * 1000;
/** Past this, Warcraft Logs counts as unreachable, so an outage cannot stall every stored report. */
const ACCESS_WAIT_MS = 5_000;

/** Why Warcraft Logs refused a report. Undefined for any other failure, such as a spent quota. */
export function reportRefusal(err: unknown): 'private' | 'missing' | undefined {
  if (!(err instanceof ClientError)) return undefined;
  const message = err.response.errors?.map((e) => e.message).join(' ') ?? '';
  if (/permission|private/i.test(message)) return 'private';
  if (/does not exist|no report/i.test(message)) return 'missing';
}

/**
 * Reject when the owner has made a stored report private or deleted it.
 *
 * Stored responses never expire, so without this a report read while public would stay readable
 * here for as long as someone kept opening it. Nothing stored means nothing to protect: the read
 * that follows is its own check. If Warcraft Logs cannot answer, the stored copy is still served.
 */
export async function assertReportReadable(code: string): Promise<void> {
  const age = cachedAgeMs(REPORT_QUERY, { code });
  if (age == null || age <= REPORT_ACCESS_MS) return;
  const answer = await Promise.race([
    wclRequest<{ reportData: { report: { code: string } | null } }>(
      REPORT_ACCESS_QUERY, { code }, { ttlMs: REPORT_ACCESS_MS },
    ),
    delay(ACCESS_WAIT_MS, undefined, { ref: false }),
  ]).catch((err: unknown) => {
    if (reportRefusal(err)) throw err;
  });
  if (answer && !answer.reportData.report) throw new Error(`Report not found or not accessible: ${code}`);
}
