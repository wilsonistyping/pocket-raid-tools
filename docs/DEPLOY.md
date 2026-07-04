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

   Do **not** set `PORT`: Railway injects it and the server reads it. Without `CACHE_DB_PATH`
   the DB lands on the container's ephemeral disk and resets every deploy.

5. **Expose it**: service -> Settings -> Networking -> Generate Domain (or attach a custom
   domain). Verify `https://<domain>/health` returns `{"ok":true,"wclCredentials":true}` and
   `https://<domain>/api/health/wcl` confirms real WCL auth.

## Access control (do this before sharing the URL)

The app itself has **no authentication**. Anyone with the URL can spend the WCL rate limit
(3,600 pts/hr) and grow the cache DB. Put **Cloudflare Access** (Zero Trust, free tier) in
front:

1. Attach a custom domain you manage through Cloudflare to the Railway service
   (Railway Settings -> Networking -> Custom Domain; add the CNAME in Cloudflare with the
   proxy/orange-cloud enabled).
2. Cloudflare dashboard -> Zero Trust -> Access -> Applications -> Add self-hosted app for
   that hostname.
3. Add a policy allowing your (and teammates') emails; login is a one-time email code or
   Google sign-in. No code changes needed.

If you skip this, at minimum keep the generated `*.up.railway.app` URL unguessable and
private.

## Day-to-day

- **Deploys**: push to `main`; Railway rebuilds and redeploys automatically. The `/health`
  healthcheck gates cutover.
- **Cache/DB**: the volume persists raw WCL responses plus the recent-reports/guilds history.
  It is safe to wipe (everything refetches on demand) at the cost of re-spending WCL points.
- **Logs**: Railway service -> Deployments -> View logs.
- **Cost**: Hobby plan, $5/month including $5 of usage; this app idles well inside that.

## Gotchas

- `.dockerignore` excludes `.env` on purpose. If the production bundle ever points at
  localhost, a local `VITE_API_BASE` leaked into the image build; that exclusion is the fix.
- `tsx` and other dev deps are installed in the image intentionally: `packages/core` ships
  raw TS and the server runs through tsx. Do not add `--prod` to the Docker `pnpm install`.
- `better-sqlite3` needs its build script approved; that lives in `pnpm-workspace.yaml`
  (`allowBuilds`) and already covers the Docker build.
