/** The stores use a nonempty diagnostic to hold failed reads until an explicit retry. */
export function analysisDiagnostic(error: unknown): string {
  return (error instanceof Error ? error.message : String(error)) || 'Unknown error';
}

/** Only the server's exact death lookup can rule out a cached row. */
export function isMissingDeath(error: string): boolean {
  return /^Death \d+:\d+:\d+ not found in encounter \d+$/.test(error);
}

/** The request or its response never arrived, so asking again can help. Any answer from the server is final. */
export function lostConnection(error: string | null | undefined): boolean {
  return /^(Could not reach the server|Timeline interrupted)\b/.test(error ?? '');
}

/** The API client keeps the server's error text or, for non-JSON responses, the HTTP status line. */
export function analysisError(
  error: string | null, subject: 'deaths' | 'related deaths' | 'damage taken' | 'full details' | 'the cooldown timeline' | 'the remaining pulls',
): string | null {
  if (error == null) return null;
  if (subject === 'full details' && isMissingDeath(error)) return 'This death isn’t in the log.';
  if (/^Warcraft Logs rate limit reached/i.test(error)) return 'Warcraft Logs hit its hourly limit. Try again later.';
  if (/^Too many requests from this connection\b/i.test(error)) return 'Too many requests. Try again in a minute.';
  if (/^(429\b|Too many requests\b)/i.test(error)) return 'Too many requests. Try again later.';
  if (/^Could not reach the server\b/i.test(error)) return 'Can’t reach the server. Check your connection.';
  if (/\b(timed out|timeout|ETIMEDOUT)\b/i.test(error)) return 'The request timed out.';
  return `Couldn’t load ${subject}.`;
}
