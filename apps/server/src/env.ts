import { config } from 'dotenv';
import { fileURLToPath } from 'node:url';
import { dirname, resolve, isAbsolute } from 'node:path';

// Load the repo-root .env (apps/server/src -> ../../.. == repo root).
const here = dirname(fileURLToPath(import.meta.url));
export const repoRoot = resolve(here, '../../..');
config({ path: resolve(repoRoot, '.env') });

function resolveDbPath(p: string): string {
  return isAbsolute(p) ? p : resolve(repoRoot, p);
}

export const env = {
  WCL_CLIENT_ID: process.env.WCL_CLIENT_ID ?? '',
  WCL_CLIENT_SECRET: process.env.WCL_CLIENT_SECRET ?? '',
  WCL_OAUTH_TOKEN_URL: process.env.WCL_OAUTH_TOKEN_URL ?? 'https://www.warcraftlogs.com/oauth/token',
  WCL_GRAPHQL_URL: process.env.WCL_GRAPHQL_URL ?? 'https://www.warcraftlogs.com/api/v2/client',
  // PORT is the host's contract: Railway injects it, and the Dockerfile sets NODE_ENV=production.
  // Locally PORT is ignored, because tools that launch `pnpm dev` (the desktop app's preview) set
  // it to the Vite port and the API would then take :5173. PRT_PORT moves the local API instead.
  PORT: Number(
    (process.env.NODE_ENV === 'production' ? process.env.PORT : process.env.PRT_PORT) ?? 8787,
  ),
  CACHE_DB_PATH: resolveDbPath(process.env.CACHE_DB_PATH ?? './data/cache.sqlite'),
  // Shared access key for the public deployment. Empty (the local-dev default) leaves the API
  // open; set it in production so strangers can't spend the WCL rate limit or fill the cache.
  PRT_ACCESS_KEY: (process.env.PRT_ACCESS_KEY ?? '').trim(),
};

export const hasWclCredentials = Boolean(env.WCL_CLIENT_ID && env.WCL_CLIENT_SECRET);
