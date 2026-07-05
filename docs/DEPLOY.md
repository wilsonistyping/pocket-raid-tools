# Deploying Pocket Raid Timelines (Railway)

Production shape: **one Railway service** built from the repo `Dockerfile`. The Node server
(Hono, run via tsx) serves both the REST API and the built web app from the same origin, so
the browser makes relative `/api/...` calls and no CORS or `VITE_API_BASE` configuration is
needed. SQLite lives on a Railway **volume** so the cache and report history survive deploys.

Local dev is unchanged: `pnpm dev` still runs Vite on :5173 against the tsx server on :8787.
The server only serves static files when `apps/web/dist` exists (i.e. inside the image).

## One-time setup

1. **Push the repo to GitHub** (private is fine; Railway needs repo access, not the public).

2. **Create the Railway project**
   - railway.com -> New Project -> Deploy from GitHub repo -> pick this repo.
   - Railway detects `railway.json` and builds with the Dockerfile. The first build takes a
     few minutes (pnpm install + Vite build).

3. **Add a volume** (service -> right-click / Settings -> Attach Volume)
   - Mount path: `/data`

4. **Set environment variables** (service -> Variables)

   | Variable | Value |
   |---|---|
   | `WCL_CLIENT_ID` | from the WCL client (same as local `.env`) |
   | `WCL_CLIENT_SECRET` | from the WCL client |
   | `CACHE_DB_PATH` | `/data/cache.sqlite` |
   | `PRTL_ACCESS_KEY` | any long random string (see Access control below) |

   Do **not** set `PORT`: Railway injects it and the server reads it. Without `CACHE_DB_PATH`
   the DB lands on the container's ephemeral disk and resets every deploy.

5. **Expose it**: service -> Settings -> Networking -> Generate Domain (or attach a custom
   domain). Verify `https://<domain>/health` returns `{"ok":true,"wclCredentials":true}` and
   `https://<domain>/api/health/wcl` confirms real WCL auth.

## Access control (do this before sharing the URL)

Without a key, anyone with the URL can spend the WCL rate limit (3,600 pts/hr) and grow the
cache DB. The built-in lock is the `PRTL_ACCESS_KEY` env var: when set, every `/api` route
requires that key (the static app shell stays public; the data behind it is gated).

1. Generate a long random string (a password manager's generator is fine) and set it as
   `PRTL_ACCESS_KEY` in Railway service Variables. The service redeploys automatically.
2. Open the site. It asks for the key once per browser and remembers it (localStorage).
3. To onboard a teammate, send a share link: `https://<domain>/?key=<the key>`. The app
   stores the key and strips it from the address bar on load.

Rotating the key (paste a new value in Railway) instantly locks out every browser until it
enters the new one. Leaving `PRTL_ACCESS_KEY` unset keeps the API open, which is the normal
local-dev state.

This is a shared door lock, not per-user auth. If real logins are ever wanted, Cloudflare
Access (Zero Trust, free tier) in front of a custom domain gives per-email sign-in with no
code changes.

## Day-to-day

- **Deploys**: push to `main`; Railway rebuilds and redeploys automatically. The `/health`
  healthcheck gates cutover.
- **Cache/DB**: the volume persists raw WCL responses plus the recent-reports/guilds history.
  It is safe to wipe (everything refetches on demand) at the cost of re-spending WCL points.
  Entries unused for 45 days are evicted automatically (prune at boot + every 12h), so the
  volume no longer grows without bound.
- **Logs**: Railway service -> Deployments -> View logs.
- **Cost**: Hobby plan, $5/month including $5 of usage; this app idles well inside that.

## Gotchas

- `.dockerignore` excludes `.env` on purpose. If the production bundle ever points at
  localhost, a local `VITE_API_BASE` leaked into the image build; that exclusion is the fix.
- `tsx` and other dev deps are installed in the image intentionally: `packages/core` ships
  raw TS and the server runs through tsx. Do not add `--prod` to the Docker `pnpm install`.
- `better-sqlite3` needs its build script approved; that lives in `pnpm-workspace.yaml`
  (`allowBuilds`) and already covers the Docker build.
