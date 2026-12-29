# Deploying Pocket Raid Tools (Railway)

The root `Dockerfile` builds **one Railway service**. It starts
`node --enable-source-maps dist/index.js` from `apps/server`. Hono serves the REST API and
web app from the same origin, so the browser can use relative `/api/...` calls without CORS
or `VITE_API_BASE` configuration. A Railway **volume** keeps the SQLite cache across deploys.

Locally, `pnpm dev` runs Vite on :5173 and the tsx server on :8787. Static routes
are available from the server when `apps/web/dist/index.html` exists.

## One-time setup

1. **Push the repo to GitHub** (private is fine; Railway needs repo access, not the public).

2. **Create the Railway project**
   - railway.com -> New Project -> Deploy from GitHub repo -> pick this repo.
   - Build and deploy settings (Dockerfile builder, `/health` check, restart policy, app
     sleeping, the `/data` volume) live in `.railway/railway.ts` (Railway Infrastructure as
     Code). Preview with `railway config plan`, apply with `railway config apply`. The first
     build installs dependencies and runs `pnpm build` for both apps.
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

- Railway skips **deploys** for pushes to `main` that change only the root `scripts/` folder
  or either app’s `test/`, `scripts/` or `vitest.config.ts`. Any other change in the push
  triggers a deploy, even adding a test command to `package.json`. Railway switches traffic
  once `/health` passes.
- Keep **production build scripts** outside those folders. If a script must stay there,
  update `.dockerignore` so Docker receives it and `watchPatterns` in `.railway/railway.ts`
  so edits trigger a deploy.
- **Cache/DB**: the volume persists raw WCL responses plus the recent-reports/guilds history.
  It is safe to wipe (everything refetches on demand) at the cost of re-spending WCL points.
  Entries unused for 45 days are evicted automatically (prune at boot + every 12h). The least
  recently used go sooner once the cache reaches the volume's size minus 48 MB, read at boot
  (`apps/server/src/cache/volume.ts`). A volume that is already full gets an empty cache at boot.
- **Logs**: Railway service -> Deployments -> View logs.
- **Cost**: Hobby plan, $5/month including $5 of usage; this app idles well inside that.

## Gotchas

- `.dockerignore` excludes `.env` on purpose. If the production bundle ever points at
  localhost, a local `VITE_API_BASE` leaked into the image build; that exclusion is the fix.
- Keep dev dependencies installed during the build. Vite builds the web app and esbuild
  bundles the server with `@raid/core`. Node loads third-party packages from `node_modules`.
- `better-sqlite3` needs its build script approved; that lives in `pnpm-workspace.yaml`
  (`allowBuilds`) and already covers the Docker build.
