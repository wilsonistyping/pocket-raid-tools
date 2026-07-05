import { env } from '../env.js';

interface CachedToken {
  accessToken: string;
  expiresAt: number; // epoch ms
}

let cached: CachedToken | null = null;
let inFlight: Promise<string> | null = null;

/**
 * Returns a valid WCL OAuth access token via the client-credentials grant, refreshing
 * (and de-duping concurrent refreshes) as needed. The token is kept in memory only.
 */
export async function getAccessToken(): Promise<string> {
  const now = Date.now();
  if (cached && cached.expiresAt > now + 60_000) return cached.accessToken;
  if (inFlight) return inFlight;

  if (!env.WCL_CLIENT_ID || !env.WCL_CLIENT_SECRET) {
    throw new Error(
      'Missing WCL_CLIENT_ID / WCL_CLIENT_SECRET. Create a client at ' +
        'https://www.warcraftlogs.com/api/clients and add them to .env.',
    );
  }

  inFlight = (async () => {
    const basic = Buffer.from(`${env.WCL_CLIENT_ID}:${env.WCL_CLIENT_SECRET}`).toString('base64');
    const res = await fetch(env.WCL_OAUTH_TOKEN_URL, {
      method: 'POST',
      headers: {
        Authorization: `Basic ${basic}`,
        'Content-Type': 'application/x-www-form-urlencoded',
      },
      body: new URLSearchParams({ grant_type: 'client_credentials' }),
      // Every WCL caller awaits this one shared promise; a hung token fetch must not stall
      // every WCL-backed route for undici's ~300s default.
      signal: AbortSignal.timeout(10_000),
    });
    if (!res.ok) {
      throw new Error(`WCL token request failed: ${res.status} ${await res.text()}`);
    }
    const json = (await res.json()) as { access_token: string; expires_in: number };
    cached = { accessToken: json.access_token, expiresAt: Date.now() + json.expires_in * 1000 };
    return cached.accessToken;
  })();

  try {
    return await inFlight;
  } finally {
    inFlight = null;
  }
}

/**
 * Verify credentials by acquiring a token. Returns only non-sensitive metadata
 * (never the token itself), for the /api/health/wcl check.
 */
export async function verifyAuth(): Promise<{ expiresInSec: number }> {
  await getAccessToken();
  const ms = cached ? cached.expiresAt - Date.now() : 0;
  return { expiresInSec: Math.max(0, Math.round(ms / 1000)) };
}
