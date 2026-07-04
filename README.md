# Pocket Raid Timelines (PRTL)

A timeline-first, mobile-first tool for analyzing Warcraft Logs data, built to go beyond the
stock WCL views: per-pull browsing, cooldown/defensive timelines across all pulls of an
encounter, and death & avoidable-damage analysis. Designed to be used on a phone mid-raid
instead of a second monitor.

## Status

Live (Railway). **v1 (shipped):** the cross-pull defensive/major-cooldown/utility timeline.

## Architecture

Monorepo (pnpm workspaces):

- **`apps/web`** — Vite + React + TypeScript frontend (timelines, tables).
- **`apps/server`** — Hono (Node) backend: holds WCL OAuth credentials, talks to the WCL v2
  GraphQL API, and caches immutable report data in SQLite. The browser never sees the secret.
- **`packages/core`** — shared types, the ability taxonomy (defensive / major-cooldown /
  utility classification), and event normalizers.

### Why a backend at all?

WCL uses OAuth2 client-credentials; the client secret cannot live in the browser. The server
also caches responses — report data is immutable once uploaded, so we cache aggressively by
`(reportCode, query)` to stay well under the 3,600 points/hour rate limit.

## Data source

API-first against the WCL v2 GraphQL API. The ingestion layer is abstracted so a raw combat-log
(`.txt`) parser could be added later if a view ever needs denser data than the API exposes.

## Getting started

```bash
pnpm install
cp .env.example .env   # then fill in WCL_CLIENT_ID / WCL_CLIENT_SECRET
pnpm dev               # runs server + web together
```

Create a WCL API client at <https://www.warcraftlogs.com/api/clients> to get your
`client_id` / `client_secret`. Without them the server runs but WCL calls will fail.

## Deployment

Deployed as a single Railway service from the root `Dockerfile`: an always-on Node server with the
embedded SQLite database on a persistent volume, serving the web build same-origin. Runbook:
[`docs/DEPLOY.md`](docs/DEPLOY.md).
