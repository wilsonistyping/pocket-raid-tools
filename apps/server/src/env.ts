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
  PORT: Number(process.env.PORT ?? 8787),
  CACHE_DB_PATH: resolveDbPath(process.env.CACHE_DB_PATH ?? './data/cache.sqlite'),
};

export const hasWclCredentials = Boolean(env.WCL_CLIENT_ID && env.WCL_CLIENT_SECRET);
