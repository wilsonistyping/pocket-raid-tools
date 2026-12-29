import { serve } from '@hono/node-server';
import { serveStatic } from '@hono/node-server/serve-static';
import { Hono } from 'hono';
import type { Context } from 'hono';
import type { StatusCode } from 'hono/utils/http-status';
import { ClientError } from 'graphql-request';
import { cors } from 'hono/cors';
import { stream } from 'hono/streaming';
import { getMimeType } from 'hono/utils/mime';
import { createHash, timingSafeEqual } from 'node:crypto';
import { existsSync, readFileSync, statSync } from 'node:fs';
import { join, relative, resolve, sep } from 'node:path';
import { env, hasWclCredentials, repoRoot } from './env.js';
import { rateLimit } from './rateLimit.js';
import { serveBundles } from './staticBundles.js';
import { shareBuilt } from './builtResponses.js';
import { compressAnalysis, compressTimeline } from './timelineCompression.js';
import { allAbilities, pruneCache } from './cache/db.js';
import { verifyAuth } from './wcl/auth.js';
import { currentRequestGate, runInRequest, RequestAbortedError } from './wcl/requestContext.js';
import { getReportSnapshot } from './services/report.js';
import { assertReportReadable, reportRefusal } from './services/reportAccess.js';
import { getEncounterCooldowns } from './services/cooldowns.js';
import { getEncounterDeaths, getDeathDetail, DeathKeyError, DeathNotFoundError } from './services/deaths.js';
import { getDamageMechanics, getDamageTimeline } from './services/damageTaken.js';
import { getPlayerSummary } from './services/summary.js';
import { getGuildReports, resolveGuild } from './services/guild.js';
import { getSeason } from './services/mplusSeason.js';
import {
  buildCompareBoard,
  buildPinnedRow,
  candidateCap,
  getOwnRunPlayers,
  getOwnRuns,
  getRankings,
  MAX_N,
} from './services/mplusCompare.js';
import {
  getReviewIndex,
  getReviewWindow,
  ReviewNotImplementedError,
  ReviewUnavailableError,
} from './services/review.js';
import {
  LANDING_SPLASH_PHONE_URL,
  LANDING_SPLASH_URL,
  MYTHIC_DIFFICULTY,
  reviewToolsFor,
  type CooldownFrame,
  type ReportView,
  type EncounterCooldownPreview,
} from '@raid/core';

export const app = new Hono();

// CORS exists only for dev, where Vite (:5173) calls the API (:8787) cross-origin. Production
// serves the built web app same-origin, so no legitimate cross-origin browser caller exists —
// non-local origins get no CORS headers, which stops other websites from scripting this API
// with a visitor's browser. (Non-browser clients are handled by the access key, not CORS.)
const DEV_ORIGIN = /^https?:\/\/(localhost|127\.0\.0\.1)(:\d+)?$/;
app.use(
  '*',
  cors({
    origin: (origin) => (DEV_ORIGIN.test(origin) ? origin : ''),
    allowHeaders: ['Content-Type', 'x-prt-key'],
  }),
);

/** Constant-time string compare (a plain === leaks how many leading chars matched via timing). */
function safeEqual(a: string, b: string): boolean {
  const ab = Buffer.from(a);
  const bb = Buffer.from(b);
  return ab.length === bb.length && timingSafeEqual(ab, bb);
}

// Per-IP rate limits for the open deployment (see rateLimit.ts). General API traffic is
// generous (tooltip lookups fan out on hover); endpoints that can spend the shared WCL quota
// on a cache miss get a tighter budget, and ?fresh=1 (a forced WCL re-fetch) costs 5x within it.
app.use('/api/*', rateLimit({ limit: 300 }));
const isFresh = (v: string | undefined) => v === '1' || v === 'true';
const wclLimit = rateLimit({ limit: 60, cost: (c) => (isFresh(c.req.query('fresh')) ? 5 : 1) });

/**
 * Are the Mythic Ula'tek review tools switched on (docs/SPEC-ULATEK-REVIEW.md)?
 *
 * MIRRORS `SHOW_REVIEW` in `apps/web/src/flags.ts`. Open in local dev and under vitest, closed in
 * production (the Dockerfile sets NODE_ENV=production) until the spec's "Before ungating" checks
 * pass. Read per request, like `mplusEnabled()`, so a test can exercise the closed path.
 */
function reviewEnabled(): boolean {
  return process.env.NODE_ENV !== 'production';
}

// The review routes 404 while the feature is off, registered BEFORE `wclLimit` (below) so a blocked
// request spends no rate-limit token, exactly like the M+ gate.
const REVIEW_INDEX_PATH = '/api/reports/:code/encounters/:encounterID/review';
const REVIEW_WINDOW_PATH = '/api/reports/:code/encounters/:encounterID/pulls/:pullId/review/:tool';
const reviewGate = async (c: Context, next: () => Promise<void>) => {
  if (!reviewEnabled()) return c.json({ error: 'not found' }, 404);
  await next();
};
app.use(REVIEW_INDEX_PATH, reviewGate);
app.use(REVIEW_WINDOW_PATH, reviewGate);

app.use('/api/reports/*', wclLimit);
app.use('/api/guilds/*', wclLimit);

// Shared-key gate: with PRT_ACCESS_KEY set (production), every /api route requires the key in
// the x-prt-key header. Unset (local dev) leaves the API open. This is a door lock for a small
// team — it stops strangers from spending the WCL rate limit and filling the cache volume, not
// per-user auth. The static web shell stays public; only the data behind it is gated. /health
// stays open for Railway's healthcheck (it reveals nothing beyond liveness).
app.use('/api/*', async (c, next) => {
  if (!env.PRT_ACCESS_KEY) return next();
  const key = c.req.header('x-prt-key') ?? '';
  if (safeEqual(key, env.PRT_ACCESS_KEY)) return next();
  return c.json({ error: 'access key required' }, 401);
});

// Every route that reads a stored report first confirms its owner has not made it private since.
// The bare report route is not listed because it re-reads the report itself.
const readableReport = (codeOf: (c: Context) => string | undefined) =>
  async (c: Context, next: () => Promise<void>) => {
    const code = codeOf(c);
    try {
      if (code) await runInRequest(c.req.raw.signal, () => assertReportReadable(code));
    } catch (err) {
      return abortOr(c, err);
    }
    await next();
  };
app.use('/api/reports/:code/:rest{.+}', readableReport((c) => c.req.param('code')));

/**
 * `?difficulty=N` picks one difficulty of an encounter: WCL shares the encounterID across
 * difficulties, so a report with Heroic and Mythic pulls of one boss holds two groups. Absent or
 * malformed falls back to the highest difficulty (see `findEncounterGroup`).
 */
function difficultyParam(c: Context): number | undefined {
  const raw = c.req.query('difficulty');
  return raw != null && /^\d+$/.test(raw) ? Number(raw) : undefined;
}

/**
 * Map an upstream failure to a real status + phone-readable message instead of a blanket 502.
 * WCL failures arrive as graphql-request ClientErrors: HTTP 429 is the hourly rate limit, and
 * private/nonexistent reports come back as GraphQL error messages on a 200. Everything else
 * passes its message through (clients are the keyed-in team; the text helps debugging) with the
 * full error logged server-side.
 */
function fail(c: Context, err: unknown) {
  if (err instanceof ClientError) {
    const status = err.response.status;
    const wclMessage = err.response.errors?.map((e) => e.message).join(' ') ?? '';
    if (status === 429) {
      return c.json(
        { error: 'Warcraft Logs rate limit reached. It resets hourly — already-loaded reports keep working from cache.' },
        429,
      );
    }
    const refusal = reportRefusal(err);
    if (refusal === 'private') {
      return c.json(
        { error: 'This report is private on Warcraft Logs. PRT uses public API access, so only public or unlisted reports can be loaded.' },
        403,
      );
    }
    if (refusal === 'missing') {
      return c.json({ error: 'No Warcraft Logs report with that code.' }, 404);
    }
    console.error('[prt] WCL request failed:', status, wclMessage || err.message);
    return c.json({ error: `Warcraft Logs request failed${wclMessage ? `: ${wclMessage}` : ''}` }, 502);
  }
  console.error('[prt] request failed:', err);
  const message = err instanceof Error ? err.message : String(err);
  return c.json({ error: message }, 502);
}

/**
 * A request-gated handler stops mid-flight when the caller aborts (RequestAbortedError). The socket
 * is already gone, so the body is moot; return a terminal 499 (client-closed) rather than logging it
 * as a 502 failure. Any other error routes through the normal mapper.
 */
function abortOr(c: Context, err: unknown) {
  // 499 (client closed request) is not in Hono's status union but is the correct semantic; the socket
  // is already gone, so the body is discarded regardless.
  if (err instanceof RequestAbortedError) return c.body(null, 499 as StatusCode);
  return fail(c, err);
}

/** Answer about one encounter, naming the snapshot it is final for. */
function readView<T extends object>(c: Context, read: () => Promise<T>): Promise<T & ReportView> {
  return runInRequest(c.req.raw.signal, async () => ({ ...await read(), snapshot: currentRequestGate()?.finalFor }));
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

/**
 * `n` is parsed and clamped HERE because cost() runs BEFORE any handler validation, so it must
 * never trust input: Number.parseInt is not strict ("1junk" -> 1, "1.5" -> 1), which would silently
 * undercharge. Anything malformed, missing or out of range is charged as the MOST expensive request.
 */
const clampN = (raw: string | undefined): number => {
  if (raw == null || !/^[0-9]+$/.test(raw)) return MAX_N;
  const n = Number(raw);
  return n >= 1 && n <= MAX_N ? n : MAX_N;
};

/** Strict parse for the compare handler: rejects rather than silently running an n=25 board. The
 *  limiter's clampN charges malformed input the MOST; the handler refuses it. Separate concerns. */
const parseN = (raw: string | undefined): number | null => {
  if (raw == null) return 10; // default board size
  if (!/^[0-9]+$/.test(raw)) return null;
  const n = Number(raw);
  return n >= 1 && n <= MAX_N ? n : null;
};

// A board's cost scales with the work `n` PERMITS, not with n itself: backfill amplifies, so even
// n=1 may resolve many inaccessible candidates. compareLimit has its OWN bucket, so a heavy board
// cannot starve normal report browsing. 120 units allows ~4 default boards/min (25 units each) for
// interactive picker use; the process-global permit remains the real WCL-quota backstop.
const compareLimit = rateLimit({ limit: 120, cost: (c) => candidateCap(clampN(c.req.query('n'))) });
// The weighted limiter is mounted on /compare ONLY. The other M+ endpoints get the ordinary
// WCL-facing bucket, mounted per-path rather than as a wildcard: a wildcard over /api/mplus/* would
// ALSO match /compare, so a board would consume both buckets and could still starve report browsing
// (the exact isolation v7 requires). Hono runs every matching middleware.
app.use('/api/mplus/compare', compareLimit);
app.use('/api/mplus/season', wclLimit);
/**
 * Is the Mythic+ surface switched on?
 *
 * MIRRORS `SHOW_MPLUS` in `apps/web/src/flags.ts` — turn both on together, or the UI appears and
 * every call it makes 404s. Read per request rather than captured at module load so a test can
 * exercise the closed path.
 *
 * Open under vitest, exactly like the web flag, because the M+ route suites drive these endpoints
 * through `app.request()`. Both real builds close it.
 */
function mplusEnabled(): boolean {
  return !!process.env.VITEST;
}

/**
 * Close every M+ route while the feature is off (owner's call, 2026-08-16, reaffirmed 2026-08-20).
 *
 * Hiding the buttons is not the same as closing the door. These routes are public, nothing in the
 * web bundle calls them while `SHOW_MPLUS` is off, and each one spends WCL quota — so with the UI
 * hidden they were a live spend path into a feature nobody is meant to reach, competing with the
 * raid views for a 3,600 points/hour budget.
 *
 * Registered BEFORE `wclLimit` so a blocked request does not even consume a rate-limit token, and
 * answering 404 rather than 403 because from the outside the feature simply is not there.
 */
app.use('/api/mplus/*', async (c, next) => {
  if (!mplusEnabled()) return c.json({ error: 'not found' }, 404);
  await next();
});

app.use('/api/mplus/rankings', wclLimit);
app.use('/api/mplus/own-run', wclLimit);
app.use('/api/mplus/own-run/players', wclLimit);
app.use('/api/mplus/pinned-run', wclLimit);
app.use('/api/mplus/*', readableReport((c) => c.req.query('code')?.trim()));

// Parsed, deduped leaderboard rows for a dungeon+spec, WITHOUT resolving any report. Lightweight;
// the board endpoint is what does the expensive fan-out.
app.get('/api/mplus/rankings', async (c) => {
  try {
    const dungeon = Number(c.req.query('dungeon'));
    const className = (c.req.query('class') ?? '').trim();
    const specName = (c.req.query('spec') ?? '').trim();
    const metricRaw = (c.req.query('metric') ?? 'dps').trim();
    const pageRaw = c.req.query('page');
    if (!Number.isInteger(dungeon) || !className || !specName) {
      return c.json({ error: 'dungeon, class and spec are required' }, 400);
    }
    if (metricRaw !== 'dps' && metricRaw !== 'hps') {
      return c.json({ error: 'metric must be dps or hps' }, 400);
    }
    if (pageRaw != null && !/^[1-9][0-9]*$/.test(pageRaw)) {
      return c.json({ error: 'page must be a positive integer' }, 400);
    }
    return c.json(
      await getRankings({ dungeon, className, specName, metric: metricRaw, page: pageRaw ? Number(pageRaw) : undefined }),
    );
  } catch (err) {
    return fail(c, err);
  }
});

// The current M+ pool + the class/spec picker source. Discovered at runtime, never hardcoded.
app.get('/api/mplus/season', async (c) => {
  try {
    return c.json(await getSeason());
  } catch (err) {
    return fail(c, err);
  }
});

// The compare board. Takes NO client-supplied run list: the server owns the scan, so a caller
// cannot name arbitrary reports (docs/SPEC-MPLUS-COMPARE.md §5).
app.get('/api/mplus/compare', async (c) => {
  try {
    const dungeon = Number(c.req.query('dungeon'));
    const className = (c.req.query('class') ?? '').trim();
    const specName = (c.req.query('spec') ?? '').trim();
    const metricRaw = (c.req.query('metric') ?? 'dps').trim();
    if (!Number.isInteger(dungeon) || !className || !specName) {
      return c.json({ error: 'dungeon, class and spec are required' }, 400);
    }
    if (metricRaw !== 'dps' && metricRaw !== 'hps') {
      return c.json({ error: 'metric must be dps or hps' }, 400);
    }
    // Charged as n=25 at the limiter, but REJECTED here: the handler must not run an n=25 board on
    // malformed input just because the limiter priced it defensively.
    const n = parseN(c.req.query('n'));
    if (n == null) return c.json({ error: `n must be an integer 1..${MAX_N}` }, 400);
    const board = await buildCompareBoard({
      dungeon,
      className,
      specName,
      metric: metricRaw,
      n,
      // Stops SCHEDULING when the client disconnects. Never reaches a flight or a socket: WCL bills
      // on execution, so aborting refunds nothing and would only discard work already paid for.
      signal: c.req.raw.signal,
    });
    return c.json(board);
  } catch (err) {
    return fail(c, err);
  }
});

// Own-run, stage 1: the report's keystone runs. No per-fight spec yet: ReportMeta derives spec
// across the whole report and drops it for spec-swappers, which is exactly the case this handles.
app.get('/api/mplus/own-run', async (c) => {
  try {
    const code = (c.req.query('code') ?? '').trim();
    if (!code) return c.json({ error: 'code is required' }, 400);
    // Under a request gate: superseding/leaving stops scheduling the metadata fetch (§9 rework).
    return c.json(await runInRequest(c.req.raw.signal, () => getOwnRuns(code)));
  } catch (err) {
    return abortOr(c, err);
  }
});

// Own-run, stage 2: every player of the chosen fight with a FIGHT-SCOPED class and spec name.
// Takes no class/spec and filters nothing; the client highlights matches.
app.get('/api/mplus/own-run/players', async (c) => {
  try {
    const code = (c.req.query('code') ?? '').trim();
    const fightID = Number(c.req.query('fightID'));
    if (!code || !Number.isInteger(fightID) || fightID <= 0) {
      return c.json({ error: 'code and a positive integer fightID are required' }, 400);
    }
    return c.json(await runInRequest(c.req.raw.signal, () => getOwnRunPlayers(code, fightID)));
  } catch (err) {
    return abortOr(c, err);
  }
});

// The pinned own-run row. Validates the fight is a keystone run of the selected dungeon, the actor
// took part, and the actor's FIGHT-SCOPED spec matches.
app.get('/api/mplus/pinned-run', async (c) => {
  try {
    const code = (c.req.query('code') ?? '').trim();
    const fightID = Number(c.req.query('fightID'));
    const actorId = Number(c.req.query('actorId'));
    const dungeon = Number(c.req.query('dungeon'));
    const className = (c.req.query('class') ?? '').trim();
    const specName = (c.req.query('spec') ?? '').trim();
    if (!code || !Number.isInteger(fightID) || !Number.isInteger(actorId) || !Number.isInteger(dungeon) || !className || !specName) {
      return c.json({ error: 'code, fightID, actorId, dungeon, class and spec are required' }, 400);
    }
    // Under a request gate: a superseded/abandoned pin stops before season, metadata, playerDetails,
    // casts and deaths keep spending (§9 rework).
    return c.json(
      await runInRequest(c.req.raw.signal, () => buildPinnedRow({ code, fightID, actorId, dungeon, className, specName })),
    );
  } catch (err) {
    return abortOr(c, err);
  }
});

// The curated defensive/cooldown/utility taxonomy (read-only; seeded from packages/core).
app.get('/api/abilities', (c) => c.json(allAbilities()));

// Report metadata: actors + encounters (each with its pulls).
app.get('/api/reports/:code', async (c) => {
  try {
    // `?fresh=1` bypasses the cache for an in-progress (live) report whose metadata was
    // cached as an empty/partial snapshot while it was still uploading.
    const fresh = isFresh(c.req.query('fresh'));
    // Every other load shares a one-minute cache across viewers, then replaces it. Unlike
    // `fresh=1`, concurrent tabs do not each force their own WCL request.
    const overview = c.req.query('overview') === '1';
    // Existing overview clients expect JSON even when they send the full report's pollSnapshot.
    const pollSnapshot = fresh ? undefined : c.req.query(overview ? 'pollOverviewSnapshot' : 'pollSnapshot');
    if (pollSnapshot) c.header('Cache-Control', 'private, no-store');
    const { meta, hydrate } = await getReportSnapshot(c.req.param('code'), {
      fresh, revalidate: true,
      // Opening a report counts too: a phone often drops a locked page and reloads it on return.
      catchUp: !pollSnapshot || c.req.query('catchUp') === '1',
    });
    // Only skip the body after the usual report validation and upload check.
    if (pollSnapshot && pollSnapshot === meta.snapshot) return c.body(null, 204);
    // Deliberately NOT recorded server-side: report/guild history is per-user, kept in the
    // browser (apps/web/src/history.ts), so users of a shared deployment don't see each other's.
    // The full master data remains in the shared WCL cache for the first encounter.
    return c.json(overview ? { ...meta, playersDeferred: true, actors: [], abilities: [] } : await hydrate());
  } catch (err) {
    return fail(c, err);
  }
});

// Look up any guild by name + server + region. Stateless: the browser keeps the picker list.
// A realm name is slugified ("Tarren Mill" -> "tarren-mill").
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
    return c.json({ ...guild, lastSeenAt: Date.now() });
  } catch (err) {
    return fail(c, err);
  }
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
app.get('/api/reports/:code/encounters/:encounterID/cooldowns', shareBuilt, compressTimeline, async (c) => {
  const code = c.req.param('code');
  const encounterID = Number(c.req.param('encounterID'));
  if (!Number.isFinite(encounterID)) {
    return c.json({ error: 'encounterID must be a number' }, 400);
  }
  // `?fresh=1` bypasses the cache for an in-progress (live) report.
  const freshParam = c.req.query('fresh');
  const fresh = freshParam === '1' || freshParam === 'true';
  try {
    const opts = { fresh, difficulty: difficultyParam(c), includeReport: c.req.query('includeReport') === '1' };
    const read = (options: Parameters<typeof getEncounterCooldowns>[2]) =>
      readView(c, () => getEncounterCooldowns(code, encounterID, options));
    if (fresh || c.req.query('stream') !== '1') return c.json(await read(opts));

    // Commit headers only when we have something to show. Hits, short encounters and
    // pre-preview errors retain the existing JSON response and HTTP status codes.
    const pull = Number(c.req.query('pullId'));
    let publish!: (preview: EncounterCooldownPreview) => void;
    const early = new Promise<EncounterCooldownPreview>((resolve) => { publish = resolve; });
    const complete = read({
      ...opts, priorityPullId: Number.isSafeInteger(pull) && pull > 0 ? pull : undefined, onPreview: publish,
    });
    const first = await Promise.race([early, complete]);
    if (!('readyPullIds' in first)) return c.json(first);

    c.header('Content-Type', 'application/x-ndjson; charset=utf-8');
    c.header('Cache-Control', 'no-store');
    return stream(c, async (out) => {
      const send = (frame: CooldownFrame) => out.writeln(JSON.stringify(frame));
      await send({ type: 'preview', timeline: first });
      try {
        const timeline = await complete;
        if (!out.aborted) await send({ type: 'complete', timeline });
      } catch (err) {
        // A 200 is already on the wire. Never silently promote the partial view to a success.
        const error = err instanceof ClientError && err.response.status === 429
          ? 'Warcraft Logs rate limit reached. Retry after the hourly reset.'
          : 'Couldn’t load the remaining pulls. Refresh to retry.';
        if (!out.aborted) await send({ type: 'error', error });
      }
    });
  } catch (err) {
    return abortOr(c, err);
  }
});

// M4.0: the report-wide Player Summary (attendance, kit readiness, deaths, damage taken,
// consumables, loadout snapshot). No `fresh` param by design — finished-report rollup.
app.get('/api/reports/:code/players/:actorId/summary', shareBuilt, async (c) => {
  const code = c.req.param('code');
  const actorId = Number(c.req.param('actorId'));
  if (!Number.isFinite(actorId)) {
    return c.json({ error: 'actorId must be a number' }, 400);
  }
  try {
    return c.json(await getPlayerSummary(code, actorId, { loadoutOnly: c.req.query('loadout') === '1' }));
  } catch (err) {
    if (err instanceof Error && /not found/i.test(err.message)) {
      return c.json({ error: err.message }, 404);
    }
    return fail(c, err);
  }
});

// M2 list tier: all deaths for one encounter (killing blow, overkill, phase, cheap signals).
app.get('/api/reports/:code/encounters/:encounterID/deaths', shareBuilt, compressAnalysis, async (c) => {
  const code = c.req.param('code');
  const encounterID = Number(c.req.param('encounterID'));
  if (!Number.isFinite(encounterID)) {
    return c.json({ error: 'encounterID must be a number' }, 400);
  }
  const freshParam = c.req.query('fresh');
  const fresh = freshParam === '1' || freshParam === 'true';
  try {
    return c.json(await readView(c, () =>
      getEncounterDeaths(code, encounterID, { fresh, difficulty: difficultyParam(c) }),
    ));
  } catch (err) {
    return abortOr(c, err);
  }
});

// M2 detail tier: one death's pre-death damage window, survival audit, and full rollup.
// `:key` is `pullId:actorId:offsetMs` (url-encoded by the client).
app.get('/api/reports/:code/encounters/:encounterID/deaths/:key', shareBuilt, async (c) => {
  const code = c.req.param('code');
  const encounterID = Number(c.req.param('encounterID'));
  const key = c.req.param('key');
  if (!Number.isFinite(encounterID)) {
    return c.json({ error: 'encounterID must be a number' }, 400);
  }
  const freshParam = c.req.query('fresh');
  const fresh = freshParam === '1' || freshParam === 'true';
  try {
    return c.json(await readView(c, () =>
      getDeathDetail(code, encounterID, key, { fresh, difficulty: difficultyParam(c) }),
    ));
  } catch (err) {
    if (err instanceof DeathKeyError) return c.json({ error: err.message }, 400);
    if (err instanceof DeathNotFoundError) return c.json({ error: err.message }, 404);
    return abortOr(c, err);
  }
});

// M3.1 Tier 1: the ranked damage-taken mechanic list for an encounter (the picker).
app.get('/api/reports/:code/encounters/:encounterID/damage-taken/mechanics', shareBuilt, async (c) => {
  const code = c.req.param('code');
  const encounterID = Number(c.req.param('encounterID'));
  if (!Number.isFinite(encounterID)) {
    return c.json({ error: 'encounterID must be a number' }, 400);
  }
  const freshParam = c.req.query('fresh');
  const fresh = freshParam === '1' || freshParam === 'true';
  try {
    return c.json(await readView(c, () =>
      getDamageMechanics(code, encounterID, { fresh, difficulty: difficultyParam(c) }),
    ));
  } catch (err) {
    return abortOr(c, err);
  }
});

// M3.1 Tier 2: per-pull, per-player damage marks for the selected mechanics. `?abilities=1,2,3`
// selects which mechanics to plot (empty -> mechanic list + empty marks).
app.get('/api/reports/:code/encounters/:encounterID/damage-taken', shareBuilt, compressAnalysis, async (c) => {
  const code = c.req.param('code');
  const encounterID = Number(c.req.param('encounterID'));
  if (!Number.isFinite(encounterID)) {
    return c.json({ error: 'encounterID must be a number' }, 400);
  }
  const abilityIds = (c.req.query('abilities') ?? '')
    .split(',')
    .map((s) => Number(s.trim()))
    .filter((n) => Number.isFinite(n) && n > 0);
  const freshParam = c.req.query('fresh');
  const fresh = freshParam === '1' || freshParam === 'true';
  // Reads only the hits this pull needs. It changes the answer, so a cache keyed on the URL must keep it.
  const pullParam = c.req.query('forPull');
  if (pullParam != null && !/^\d+$/.test(pullParam)) {
    return c.json({ error: 'forPull must be a fight id' }, 400);
  }
  const forPull = pullParam == null ? undefined : Number(pullParam);
  try {
    return c.json(await readView(c, () =>
      getDamageTimeline(code, encounterID, abilityIds, { fresh, difficulty: difficultyParam(c), forPull }),
    ));
  } catch (err) {
    return abortOr(c, err);
  }
});

/**
 * `?difficulty=` for the review routes: `mythic` or a WCL difficulty id. Absent means Mythic, the
 * only difficulty with review tools. Returns null for anything else, which answers 404.
 */
function reviewDifficultyParam(c: Context): number | null {
  const raw = c.req.query('difficulty');
  if (raw == null || raw === '') return MYTHIC_DIFFICULTY;
  if (raw.toLowerCase() === 'mythic') return MYTHIC_DIFFICULTY;
  return /^\d+$/.test(raw) ? Number(raw) : null;
}

/** Review errors that mean "nothing here" answer 404; the rest go through the WCL mapper. */
function reviewFail(c: Context, err: unknown) {
  if (err instanceof ReviewUnavailableError || err instanceof ReviewNotImplementedError) {
    return c.json({ error: err.message }, 404);
  }
  return fail(c, err);
}

// Review index (docs/SPEC-ULATEK-REVIEW.md): per pull, phases, egg losses and wave bursts.
app.get(REVIEW_INDEX_PATH, async (c) => {
  const code = c.req.param('code');
  const encounterID = Number(c.req.param('encounterID'));
  const difficulty = reviewDifficultyParam(c);
  // 404 before any WCL call for an encounter or difficulty with no registered tools.
  if (!Number.isInteger(encounterID) || difficulty == null || !reviewToolsFor(encounterID, difficulty)) {
    return c.json({ error: 'not found' }, 404);
  }
  try {
    return c.json(await getReviewIndex(code, encounterID, difficulty, isFresh(c.req.query('fresh'))));
  } catch (err) {
    return reviewFail(c, err);
  }
});

// One review window. Bounds are resolved on the server; `n` selects an incident (eggLosses only).
app.get(REVIEW_WINDOW_PATH, async (c) => {
  const code = c.req.param('code');
  const encounterID = Number(c.req.param('encounterID'));
  const difficulty = reviewDifficultyParam(c);
  if (!Number.isInteger(encounterID) || difficulty == null || !reviewToolsFor(encounterID, difficulty)) {
    return c.json({ error: 'not found' }, 404);
  }
  const pullRaw = c.req.param('pullId');
  const nRaw = c.req.query('n');
  if (!/^[1-9][0-9]*$/.test(pullRaw)) return c.json({ error: 'pullId must be a positive integer' }, 400);
  if (nRaw != null && !/^[0-9]+$/.test(nRaw)) return c.json({ error: 'n must be a non-negative integer' }, 400);
  try {
    return c.json(
      await getReviewWindow(
        code,
        encounterID,
        Number(pullRaw),
        c.req.param('tool'),
        nRaw == null ? undefined : Number(nRaw),
        difficulty,
        isFresh(c.req.query('fresh')),
      ),
    );
  } catch (err) {
    return reviewFail(c, err);
  }
});

// Production: serve the built web app from the same origin, so API calls are relative and no
// CORS/VITE_API_BASE config is needed. In dev Vite serves the app on :5173 and dist is absent,
// making this a no-op. Registered after the API routes, so they always win.
const webDist = resolve(repoRoot, 'apps/web/dist');
if (existsSync(join(webDist, 'index.html'))) {
  // The splash URLs stay the same across releases. Revalidate before serveStatic opens a stream,
  // hashing a file only on first use or replacement. Missing art still falls through to the SPA.
  for (const url of [LANDING_SPLASH_URL, LANDING_SPLASH_PHONE_URL]) {
    const splash = join(webDist, url);
    let cachedSplash: { version: string; etag: string } | undefined;
    app.get(url, async (c, next) => {
      if (c.req.header('Range')) return next();
      const file = statSync(splash, { bigint: true, throwIfNoEntry: false });
      if (!file?.isFile()) return next();
      const version = `${file.ino}:${file.size}:${file.mtimeNs}:${file.ctimeNs}`;
      if (cachedSplash?.version !== version) {
        const hash = createHash('sha256').update(readFileSync(splash)).digest('base64url');
        cachedSplash = { version, etag: `"${hash}"` };
      }
      const { etag } = cachedSplash;
      c.header('Cache-Control', 'no-cache');
      c.header('ETag', etag);
      const match = c.req.header('If-None-Match');
      if (match === '*' || match?.split(',').some((tag) => tag.trim().replace(/^W\//, '') === etag)) {
        // Hono's Node adapter otherwise sends text/plain, which can update the cached type.
        return c.body(null, 304, { 'Content-Type': getMimeType(url)! });
      }
      return next();
    });
  }

  // serveStatic wants a cwd-relative, forward-slash root.
  const staticRoot = relative(process.cwd(), webDist).split(sep).join('/');
  app.get('/assets/:file', serveBundles(join(webDist, 'assets')));
  app.use('*', serveStatic({ root: staticRoot }));
  // SPA fallback: any non-API, non-file GET gets index.html (client-side routing / deep links).
  const indexHtml = readFileSync(join(webDist, 'index.html'), 'utf8');
  app.get('*', (c) => {
    if (c.req.path.startsWith('/api/')) return c.json({ error: 'not found' }, 404);
    return c.html(indexHtml);
  });
  console.log(`[prt] serving web app from ${webDist}`);
}

// In the container node runs as PID 1, which gets no default signal handling: without this,
// Railway's SIGTERM is ignored and every redeploy waits out the kill timeout.
if (!process.env.VITEST) {
  for (const signal of ['SIGTERM', 'SIGINT'] as const) process.on(signal, () => process.exit(0));
}

// Under vitest we import `app` for route tests via app.request(); don't bind a socket then.
if (!process.env.VITEST)
serve({ fetch: app.fetch, port: env.PORT }, (info) => {
  console.log(`[prt] server listening on http://localhost:${info.port}`);
  if (!hasWclCredentials) {
    console.warn(
      '[prt] WCL credentials not set — add WCL_CLIENT_ID / WCL_CLIENT_SECRET to .env to hit the API.',
    );
  }
  // Evict long-unused cache entries: once shortly after boot, then every 12h for long-lived
  // deployments.
  const runPrune = async () => {
    try {
      const removed = await pruneCache();
      if (removed > 0) console.log(`[prt] cache prune: removed ${removed} entries`);
    } catch (err) {
      console.error('[prt] cache prune failed:', err);
    }
  };
  setTimeout(runPrune, 15_000).unref();
  setInterval(runPrune, 12 * 60 * 60 * 1000).unref();
});
