/** Format milliseconds as m:ss (fight-relative time). */
export function mmss(ms: number): string {
  const total = Math.round(ms / 1000);
  const m = Math.floor(total / 60);
  const s = total % 60;
  return `${m}:${s.toString().padStart(2, '0')}`;
}

/**
 * Pull the bare report code out of whatever the user pasted — a full Warcraft Logs URL
 * (any subdomain, with or without #fight/?type fragments or a trailing slash) or just the
 * code itself. e.g. "https://www.warcraftlogs.com/reports/7vhndJXHDPxrqYLV#fight=3" -> "7vhndJXHDPxrqYLV".
 */
export function parseReportCode(input: string): string {
  const s = input.trim();
  return s.match(/reports\/([A-Za-z0-9]+)/)?.[1] ?? s;
}
