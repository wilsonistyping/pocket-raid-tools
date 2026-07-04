/** Format milliseconds as m:ss (fight-relative time). */
export function mmss(ms: number): string {
  const total = Math.round(ms / 1000);
  const m = Math.floor(total / 60);
  const s = total % 60;
  return `${m}:${s.toString().padStart(2, '0')}`;
}

/** Signed m:ss around an anchor, e.g. -30_000 -> "-0:30", 70_000 -> "1:10" (phase-aligned axis). */
export function relMmss(ms: number): string {
  return ms < 0 ? `-${mmss(-ms)}` : mmss(ms);
}

/** Boss % folded to 2 significant figures, e.g. 92.08 -> "92", 7.46 -> "7.5" (dense phone labels). */
export function pct2sf(p: number): string {
  return `${Number(p.toPrecision(2))}`;
}

/** Compact damage/number formatting, e.g. 2_959_571 -> "3.0M", 249_018 -> "249k" (M3.1 marks). */
export function fmtAmount(n: number): string {
  if (n >= 1_000_000) return `${(n / 1_000_000).toFixed(1)}M`;
  if (n >= 1_000) return `${Math.round(n / 1_000)}k`;
  return `${Math.round(n)}`;
}

/** Wall-clock time of an epoch-ms instant, e.g. "5:52 PM" (the overview's per-pull timestamp). */
export function wallClock(epochMs: number): string {
  return new Date(epochMs).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' });
}

/**
 * Compact relative age of an epoch-ms instant, e.g. "just now", "3h ago", "2d ago" (recents list).
 * Falls back to a short date past a week so an old report reads as a date, not "57d ago".
 */
export function relativeTime(epochMs: number, now: number = Date.now()): string {
  const sec = Math.max(0, Math.round((now - epochMs) / 1000));
  if (sec < 45) return 'just now';
  const min = Math.round(sec / 60);
  if (min < 60) return `${min}m ago`;
  const hr = Math.round(min / 60);
  if (hr < 24) return `${hr}h ago`;
  const day = Math.round(hr / 24);
  if (day <= 7) return `${day}d ago`;
  return new Date(epochMs).toLocaleDateString([], { month: 'short', day: 'numeric' });
}

/**
 * Pull the bare report code out of whatever the user pasted — a full Warcraft Logs URL
 * (any subdomain, with or without #fight/?type fragments or a trailing slash) or just the
 * code itself. e.g. "https://www.warcraftlogs.com/reports/7vhndJXHDPxrqYLV#fight=3" -> "7vhndJXHDPxrqYLV".
 */
export function parseReportCode(input: string): string {
  const s = input.trim();
  const wcl = s.match(/reports\/([A-Za-z0-9]+)/)?.[1];
  if (wcl) return wcl;
  // One of our own deep links (comments.md #52), e.g. "https://host/QLY48Jq3tHmPXg1G".
  return s.match(/^https?:\/\/[^/]+\/([A-Za-z0-9]+)\/?$/)?.[1] ?? s;
}

/**
 * Report code from an app deep-link path (comments.md #52), e.g. "/QLY48Jq3tHmPXg1G" ->
 * "QLY48Jq3tHmPXg1G". Null for "/" and anything that doesn't look like a WCL code.
 */
export function parseReportPath(pathname: string): string | null {
  return pathname.match(/^\/([A-Za-z0-9]{10,})\/?$/)?.[1] ?? null;
}

/**
 * App deep-link path → report code + optional player summary actor (M4.0), e.g.
 * "/QLY48Jq3tHmPXg1G/player/21" -> { code, actorId: 21 }. Null when the path is neither a bare
 * report nor a player page.
 */
export function parseAppPath(pathname: string): { code: string; actorId?: number } | null {
  const code = parseReportPath(pathname);
  if (code) return { code };
  const m = pathname.match(/^\/([A-Za-z0-9]{10,})\/player\/(\d+)\/?$/);
  return m ? { code: m[1]!, actorId: Number(m[2]) } : null;
}
