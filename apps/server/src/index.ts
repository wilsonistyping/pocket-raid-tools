import { serve } from '@hono/node-server';
import { Hono } from 'hono';
import type { Context } from 'hono';
import { cors } from 'hono/cors';
import { env, hasWclCredentials } from './env.js';
import {
  allAbilities,
  upsertAbility,
  deleteAbility,
  upsertRecent,
  listRecent,
  deleteRecent,
  upsertGuild,
  listGuilds,
  deleteGuild,
} from './cache/db.js';
import { CATEGORY_TO_LANE, type AbilityCategory, type AbilityDef } from '@raid/core';
import { verifyAuth } from './wcl/auth.js';
import { getReportMeta } from './services/report.js';
import { getEncounterCooldowns } from './services/cooldowns.js';
import { getEncounterDeaths, getDeathDetail } from './services/deaths.js';
import { getGuildReports, resolveGuild } from './services/guild.js';
import { searchSpells, lookupSpell, lookupSpellTooltip } from './services/spelldb.js';

const VALID_CATEGORIES = new Set(Object.keys(CATEGORY_TO_LANE) as AbilityCategory[]);

/** Validate + normalize a taxonomy edit from a request body. Throws on bad input. */
function parseAbility(body: unknown, idFromPath?: number): AbilityDef {
  const b = (body ?? {}) as Record<string, unknown>;
  const id = idFromPath ?? Number(b.id);
  if (!Number.isFinite(id) || id <= 0) throw new Error('ability id must be a positive number');
  const name = typeof b.name === 'string' ? b.name.trim() : '';
  if (!name) throw new Error('ability name is required');
  const category = b.category as AbilityCategory;
  if (!VALID_CATEGORIES.has(category)) throw new Error(`invalid category: ${String(b.category)}`);
  const num = (v: unknown) => (typeof v === 'number' && Number.isFinite(v) ? v : undefined);
  const excludeSpecs = Array.isArray(b.excludeSpecs)
    ? b.excludeSpecs.filter((s): s is string => typeof s === 'string' && s.length > 0)
    : undefined;
  // A token→category map (used by spec_category / class_category), keeping only valid categories.
  const categoryMap = (v: unknown): Record<string, AbilityCategory> | undefined =>
    v && typeof v === 'object' && !Array.isArray(v)
      ? (Object.fromEntries(
          Object.entries(v as Record<string, unknown>).filter(
            ([, val]) => typeof val === 'string' && VALID_CATEGORIES.has(val as AbilityCategory),
          ),
        ) as Record<string, AbilityCategory>)
      : undefined;
  const specCategory = categoryMap(b.specCategory);
  const classCategory = categoryMap(b.classCategory);
  const aliases = Array.isArray(b.aliases)
    ? b.aliases.filter((n): n is number => typeof n === 'number' && Number.isFinite(n) && n > 0)
    : undefined;
  return {
    id,
    name,
    category,
    class: typeof b.class === 'string' && b.class ? b.class : undefined,
    spec: typeof b.spec === 'string' && b.spec ? b.spec : undefined,
    cooldownSec: num(b.cooldownSec),
    durationSec: num(b.durationSec),
    icon: typeof b.icon === 'string' && b.icon ? b.icon : undefined,
    excludeSpecs: excludeSpecs && excludeSpecs.length ? excludeSpecs : undefined,
    specCategory: specCategory && Object.keys(specCategory).length ? specCategory : undefined,
    classCategory: classCategory && Object.keys(classCategory).length ? classCategory : undefined,
    aliases: aliases && aliases.length ? aliases : undefined,
  };
}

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

// Add or update one ability in the taxonomy (M1.5 editor). Upsert keyed by spell id.
app.put('/api/abilities/:id', async (c) => {
  const id = Number(c.req.param('id'));
  try {
    const def = parseAbility(await c.req.json().catch(() => ({})), id);
    upsertAbility(def);
    return c.json(def);
  } catch (err) {
    return c.json({ error: err instanceof Error ? err.message : String(err) }, 400);
  }
});

app.post('/api/abilities', async (c) => {
  try {
    const def = parseAbility(await c.req.json().catch(() => ({})));
    upsertAbility(def);
    return c.json(def, 201);
  } catch (err) {
    return c.json({ error: err instanceof Error ? err.message : String(err) }, 400);
  }
});

app.delete('/api/abilities/:id', (c) => {
  const id = Number(c.req.param('id'));
  if (!Number.isFinite(id)) return c.json({ error: 'id must be a number' }, 400);
  return c.json({ deleted: deleteAbility(id) });
});

// Report metadata: actors + encounters (each with its pulls).
app.get('/api/reports/:code', async (c) => {
  try {
    const meta = await getReportMeta(c.req.param('code'));
    // Record the open in the history + remember its guild. Best-effort — a write failure here
    // must not 502 the load.
    try {
      if (meta.guild) upsertGuild(meta.guild);
      upsertRecent({
        code: meta.code,
        title: meta.title,
        guildId: meta.guild?.id,
        guildName: meta.guild?.name,
        zoneName: meta.zoneName,
        startTime: meta.startTime,
        endTime: meta.endTime,
        bossCount: meta.encounters.length,
        pullCount: meta.encounters.reduce((n, e) => n + e.pulls.length, 0),
        killCount: meta.encounters.reduce((n, e) => n + e.pulls.filter((p) => p.kill).length, 0),
      });
    } catch (e) {
      console.warn('[raid-analyst] failed to record recent report:', e);
    }
    return c.json(meta);
  } catch (err) {
    return fail(c, err);
  }
});

// History of opened reports (most-recent first), for the overview landing's "recent" list.
app.get('/api/recent', (c) => c.json(listRecent()));

app.delete('/api/recent/:code', (c) => c.json({ deleted: deleteRecent(c.req.param('code')) }));

// Guilds captured from opened reports, and a guild's PUBLIC reports (paginated).
app.get('/api/guilds', (c) => c.json(listGuilds()));

// Look up any guild by name + server + region (not just ones seen on opened reports). Stores it
// on success so it joins the picker. A realm name is slugified ("Tarren Mill" -> "tarren-mill").
app.get('/api/guilds/lookup', async (c) => {
  const name = (c.req.query('name') ?? '').trim();
  const server = (c.req.query('server') ?? '').trim();
  const region = (c.req.query('region') ?? '').trim();
  if (!name || !server || !region) {
    return c.json({ error: 'name, server, and region are all required' }, 400);
  }
  const serverSlug = server.toLowerCase().replace(/['']/g, '').replace(/\s+/g, '-');
  try {
    const guild = await resolveGuild(name, serverSlug, region);
    if (!guild) {
      return c.json(
        { error: `No guild "${name}" found on ${server} (${region}). Check the name, realm, and region.` },
        404,
      );
    }
    upsertGuild(guild);
    return c.json({ ...guild, lastSeenAt: Date.now() });
  } catch (err) {
    return fail(c, err);
  }
});

app.delete('/api/guilds/:id', (c) => {
  const id = Number(c.req.param('id'));
  if (!Number.isFinite(id)) return c.json({ error: 'id must be a number' }, 400);
  return c.json({ deleted: deleteGuild(id) });
});

app.get('/api/guilds/:id/reports', async (c) => {
  const id = Number(c.req.param('id'));
  if (!Number.isFinite(id) || id <= 0) {
    return c.json({ error: 'guild id must be a positive number' }, 400);
  }
  const page = Math.max(1, Number(c.req.query('page') ?? '1') || 1);
  try {
    return c.json(await getGuildReports(id, page));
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
  // `?fresh=1` bypasses the cache for an in-progress (live) report.
  const freshParam = c.req.query('fresh');
  const fresh = freshParam === '1' || freshParam === 'true';
  try {
    return c.json(await getEncounterCooldowns(code, encounterID, { fresh }));
  } catch (err) {
    return fail(c, err);
  }
});

// M2 list tier: all deaths for one encounter (killing blow, overkill, phase, cheap signals).
app.get('/api/reports/:code/encounters/:encounterID/deaths', async (c) => {
  const code = c.req.param('code');
  const encounterID = Number(c.req.param('encounterID'));
  if (!Number.isFinite(encounterID)) {
    return c.json({ error: 'encounterID must be a number' }, 400);
  }
  const freshParam = c.req.query('fresh');
  const fresh = freshParam === '1' || freshParam === 'true';
  try {
    return c.json(await getEncounterDeaths(code, encounterID, { fresh }));
  } catch (err) {
    return fail(c, err);
  }
});

// M2 detail tier: one death's pre-death damage window, survival audit, and full rollup.
// `:key` is `pullId:actorId:offsetMs` (url-encoded by the client).
app.get('/api/reports/:code/encounters/:encounterID/deaths/:key', async (c) => {
  const code = c.req.param('code');
  const encounterID = Number(c.req.param('encounterID'));
  const key = c.req.param('key');
  if (!Number.isFinite(encounterID)) {
    return c.json({ error: 'encounterID must be a number' }, 400);
  }
  const freshParam = c.req.query('fresh');
  const fresh = freshParam === '1' || freshParam === 'true';
  try {
    return c.json(await getDeathDetail(code, encounterID, key, { fresh }));
  } catch (err) {
    return fail(c, err);
  }
});

// M1.5 spell search (Wowhead-backed): look up a spell to add to the taxonomy.
// `?q=` searches by name (returns candidates); a numeric `q` / `:id` resolves one spell.
app.get('/api/spells/search', async (c) => {
  const q = (c.req.query('q') ?? '').trim();
  if (!q) return c.json([]);
  try {
    return c.json(await searchSpells(q));
  } catch (err) {
    return fail(c, err);
  }
});

app.get('/api/spells/:id', async (c) => {
  const id = Number(c.req.param('id'));
  if (!Number.isFinite(id) || id <= 0) return c.json({ error: 'id must be a positive number' }, 400);
  try {
    const spell = await lookupSpell(id);
    if (!spell) return c.json({ error: `No spell found for id ${id}` }, 404);
    return c.json(spell);
  } catch (err) {
    return fail(c, err);
  }
});

// The rich Wowhead tooltip HTML for a spell, for the interactive filter-lane tooltip (comments.md #14).
app.get('/api/spells/:id/tooltip', async (c) => {
  const id = Number(c.req.param('id'));
  if (!Number.isFinite(id) || id <= 0) return c.json({ error: 'id must be a positive number' }, 400);
  try {
    const tip = await lookupSpellTooltip(id);
    if (!tip) return c.json({ error: `No tooltip found for spell ${id}` }, 404);
    return c.json(tip);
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
