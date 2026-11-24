# Deploying Pocket Raid Tools (Railway)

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
   - Build and deploy settings (Dockerfile builder, `/health` check, restart policy, app
     sleeping, the `/data` volume) live in `.railway/railway.ts` (Railway Infrastructure as
     Code). Preview with `railway config plan`, apply with `railway config apply`. The first
     build takes a few minutes (pnpm install + Vite build).
   - On Windows, run those from PowerShell with `$env:_` set to the real `railway.exe`
     (`$env:APPDATA\npm\node_modules\@railway\cli\bin\railway.exe`); the `railway/iac` SDK
     checks the CLI version through that variable and fails from Git Bash.
   - Variables are unmanaged by IaC: set them in the dashboard (step 4).

3. **Add a volume** (service -> right-click / Settings -> Attach Volume)
   - Mount path: `/data`

4. **Set environment variables** (service -> Variables)

   | Variable | Value |
   |---|---|
   | `WCL_CLIENT_ID` | from the WCL client (same as local `.env`) |
   | `WCL_CLIENT_SECRET` | from the WCL client |
   | `CACHE_DB_PATH` | `/data/cache.sqlite` |
   | `PRT_ACCESS_KEY` | leave unset — the app is deliberately open (see Access control) |

   Do **not** set `PORT`: Railway injects it and the server reads it (only under the
   Dockerfile's `NODE_ENV=production`; local dev ignores `PORT` and uses `PRT_PORT`, default
   8787, so a tool that sets `PORT` for Vite cannot move the API). Without `CACHE_DB_PATH`
   the DB lands on the container's ephemeral disk and resets every deploy.

5. **Expose it**: service -> Settings -> Networking -> Generate Domain (or attach a custom
   domain). Verify `https://<domain>/health` returns `{"ok":true,"wclCredentials":true}` and
   `https://<domain>/api/health/wcl` confirms real WCL auth.

## Access control

**The app is deliberately open**: a free site anyone can use, no key, no login (decided
2026-07-05). The guardrail against scrapers/bots is **per-IP rate limiting** built into the
server: generous per-minute budgets no human browsing pattern approaches, with the
WCL-quota-spending endpoints (report/guild loads, and `?fresh=1` especially) on a tighter
budget than cheap ones (tooltips). Over-limit requests get a 429 with a Retry-After.

Break-glass only: if the deployment is ever actively abused, set `PRT_ACCESS_KEY` (any long
random string) in Railway service Variables. Every `/api` route then requires the key; the
site asks for it once per browser, and `https://<domain>/?key=<the key>` share links onboard
teammates silently. Rotating the value in Railway locks every browser out until re-entry.
Unset it to reopen. If real per-user logins are ever wanted instead, Cloudflare Access (Zero
Trust, free tier) in front of a custom domain does that with no code changes.

Watch-for signal: "Warcraft Logs rate limit reached" errors during light usage mean something
automated is draining the 3,600 pts/hr quota — check Railway logs, then consider the key.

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
