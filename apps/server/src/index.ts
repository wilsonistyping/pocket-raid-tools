import { serve } from '@hono/node-server';
import { Hono } from 'hono';
import type { Context } from 'hono';
import { cors } from 'hono/cors';
import { env, hasWclCredentials } from './env.js';
import { allAbilities } from './cache/db.js';
import { verifyAuth } from './wcl/auth.js';
import { getReportMeta } from './services/report.js';
import { getEncounterCooldowns } from './services/cooldowns.js';
import { buildDemoCooldowns } from './services/demo.js';

const app = new Hono();
app.use('*', cors());

function fail(c: Context, err: unknown) {
  const message = err instanceof Error ? err.message : String(err);
  return c.json({ error: message }, 502);
}

app.get('/health', (c) =>
  c.json({ ok: true, wclCredentials: hasWclCredentials }),
);

// Real-token check: confirms WCL_CLIENT_ID/SECRET actually authenticate. Never returns the token.
app.get('/api/health/wcl', async (c) => {
  try {
    const info = await verifyAuth();
    return c.json({ ok: true, authenticated: true, tokenExpiresInSec: info.expiresInSec });
  } catch (err) {
    return fail(c, err);
  }
});

// The editable defensive/cooldown/utility taxonomy.
app.get('/api/abilities', (c) => c.json(allAbilities()));

// Sample timeline (no WCL credentials required) for UI development/preview.
app.get('/api/demo/cooldowns', (c) => c.json(buildDemoCooldowns()));

// Report metadata: actors + encounters (each with its pulls).
app.get('/api/reports/:code', async (c) => {
  try {
    return c.json(await getReportMeta(c.req.param('code')));
  } catch (err) {
    return fail(c, err);
  }
});

// v1: cross-pull cooldown timeline for one encounter.
app.get('/api/reports/:code/encounters/:encounterID/cooldowns', async (c) => {
  const code = c.req.param('code');
  const encounterID = Number(c.req.param('encounterID'));
  if (!Number.isFinite(encounterID)) {
    return c.json({ error: 'encounterID must be a number' }, 400);
  }
  try {
    return c.json(await getEncounterCooldowns(code, encounterID));
  } catch (err) {
    return fail(c, err);
  }
});

serve({ fetch: app.fetch, port: env.PORT }, (info) => {
  console.log(`[raid-analyst] server listening on http://localhost:${info.port}`);
  if (!hasWclCredentials) {
    console.warn(
      '[raid-analyst] WCL credentials not set — add WCL_CLIENT_ID / WCL_CLIENT_SECRET to .env to hit the API.',
    );
  }
});
