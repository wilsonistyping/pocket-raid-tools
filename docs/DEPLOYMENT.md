# Deployment plan & TODO

**Status (2026-06-28): not deployed yet.** This records the chosen approach and a step-by-step
checklist for when we do deploy. Nothing here needs action until then.

## Decision (locked): keep the current architecture

Deploy the app exactly as it runs locally: an **always-on Node server** with an **embedded
on-disk SQLite database** on a **persistent volume**, with the static web build served alongside
it. No database rewrite, no serverless adapter.

**Why this over the alternatives:**

- **Responsiveness.** SQLite is read in-process from a local file, so there is no network hop to a
  database and no serverless cold start. This is the fastest data path available and it protects the
  <100ms interaction budget (SPEC §10).
- **Persistence.** State is one file on one disk. It just stays there. Backup is copying a file.
- **Least overhaul / lowest risk.** `better-sqlite3` is synchronous and in-process. Keeping it means
  the storage layer (`apps/server/src/cache/db.ts`) and every service that reads it stay untouched.
- **Right-sized.** This is a single-analyst / small-team tool, not a public SaaS. An always-on box
  with a small disk is the simplest thing that fits.

**Not chosen: serverless (Vercel / Netlify functions) + a hosted DB (Turso / Supabase Postgres).**
It is technically possible, but it forces rewriting the SQLite layer to a network database and making
every database call async (the change ripples through every service), plus it adds cold-start and
function-timeout risk on large uncached reports. That is a large overhaul for no real benefit at this
scale. Revisit only if we ever need multi-region serving or a fully-managed strictly-$0 setup.

## What actually needs hosting

1. The static web build (`apps/web`).
2. The Node server (`apps/server`), running continuously.
3. One small persistent volume for the SQLite file (`CACHE_DB_PATH`, default `data/cache.sqlite`).
4. The WCL secret, supplied as an env var (never in the browser).

## Host pick

| Host | Cost (small app) | Notes |
|---|---|---|
| **Railway** (leading) | ~$5/mo | Lowest-friction deploys, persistent volumes, clean DX. |
| Fly.io | ~$2/mo | Cheaper floor, auto-stops when idle, more CLI/config. |
| Render | $7/mo + disk | Simple, but pricier for always-on plus a disk. |

A genuinely free always-on host *with* a persistent disk basically does not exist in 2026 (Render's
free tier has no disk and sleeps; Fly's free tier is gone). A few dollars a month is accepted.

## Sizing the volume (what the SQLite holds)

See `apps/server/src/cache/db.ts`. Four tables, two kinds of data:

- **Regenerable cache** (`cache` table): raw WCL responses, the bulk of the size, multiple MB per
  report. If lost, it simply re-fetches from WCL.
- **Precious state** (`abilities` taxonomy edits): the only data we cannot recreate, and it is a few KB.
- **Convenience state** (`recent_reports`, `guilds`): tiny.

A **1 GB volume is plenty** with large headroom.

## TODO checklist (run when we deploy)

1. **Dockerfile** for `apps/server` (node:20, `pnpm install`, run `tsx src/index.ts`).
   `better-sqlite3` ships Linux prebuilds, so no native compile step is expected.
2. **Static serving.** Prefer serving the `apps/web` build from Hono (`serveStatic` + a SPA fallback)
   so frontend and API share one origin (no CORS, one deploy). Alternative: host the web build
   separately and set `VITE_API_BASE` to the server URL.
3. **Provision host + volume.** Create the project, attach a persistent volume, mount it at the
   directory holding the SQLite file, and point `CACHE_DB_PATH` at it.
4. **Env / secrets:** `WCL_CLIENT_ID`, `WCL_CLIENT_SECRET`, `CACHE_DB_PATH`, and `PORT` (host-provided).
5. **Lock it down before it is public.** Add a minimal auth gate (a shared-secret header) and tighten
   CORS. Today every endpoint is open ([`app.use('*', cors())`](../apps/server/src/index.ts)); exposed
   as-is, anyone could hit it and burn the 3,600 pts/hr WCL budget.
6. **Verify:** `pnpm typecheck` and the web build stay green; smoke-test `/health`, a report load, and
   a cooldowns load against the deployed instance.
7. **(Later, nice-to-have) Backups.** Automate a copy of the SQLite file (for example Litestream to
   object storage, or a periodic snapshot) so the few KB of taxonomy edits survive a disk failure.

## Still open

- Final host pick (Railway vs Fly) at deploy time. Everything else above is decided.

## Notes / gotchas

- The server runs SQLite migrations at module load (`cache/db.ts`), so a fresh container start
  applies them automatically. No separate migration step.
- WCL access is OAuth client-credentials, public reports only, so there is no per-user login to
  manage. The auth gate in step 5 is just to keep the instance from being used by strangers.
