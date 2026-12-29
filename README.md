# Pocket Raid Tools

Inspect World of Warcraft combat logs on a phone with timelines comparing when players use major abilities across boss attempts.

[Open Pocket Raid Tools](https://pocket-raid-tools.up.railway.app/) | [Explore a raid report](https://pocket-raid-tools.up.railway.app/tHWrbwRdF68JxNLG/encounter/3183/mythic/player/25)

<p>
  <img src="docs/screenshots/phase-timeline.png" width="320" alt="Mobile timeline of one player's abilities, consumables and deaths across 16 boss attempts, zoomed to 3.2x and aligned to the first intermission.">
  <img src="docs/screenshots/player-talents.png" width="320" alt="Mobile view of the same player's class talent tree, showing chosen square, circle and octagon nodes in color and unpicked nodes in gray.">
</p>

**Stack** — TypeScript (pnpm workspaces), React 18, Vite, Hono on Node.js, better-sqlite3, Warcraft Logs v2 GraphQL API.

## Local setup

Use Node.js 22 and pnpm 11.9.0, the versions in the [Dockerfile](Dockerfile).

1. Create a [Warcraft Logs API client](https://www.warcraftlogs.com/api/clients). Leave **Public Client** unchecked to get a client secret.
2. Copy [`.env.example`](.env.example) to `.env` in the repository root. Set `WCL_CLIENT_ID` and `WCL_CLIENT_SECRET`.
3. Install dependencies and start the web app and API from the repository root:

```sh
pnpm install --frozen-lockfile
pnpm dev
```

Open [localhost:5173](http://localhost:5173) and paste a public Warcraft Logs report URL or code. The API runs on port 8787.

[Agent replays](scripts/agent-eval/README.md) run without WCL credentials.

## Architecture

- [`apps/web`](apps/web) renders raid-wide and per-player timelines, shifting attempts client-side to align boss phase transitions and omitting attempts that ended earlier. Layout breakpoints track viewport width while pointer and hover media queries separately select touch or mouse controls; long fights open on a two-minute window on phones with sticky labels, pinch-and-swipe pan/zoom on touch and drag-to-zoom on desktop. Talent trees use the game's node shapes (squares for active abilities, circles for passives, octagons for choices) with color reserved for picked nodes.
- [`apps/server`](apps/server) keeps OAuth credentials off the client and caches raw GraphQL responses in SQLite by query and variables. Concurrent misses for the same query share one upstream call.
- [`packages/core`](packages/core) holds shared types, ability classification and combat-event normalizers; both apps import its TypeScript source directly without a build step.

One Railway service runs the API and serves the built web app from the same origin. See the [deployment guide](docs/DEPLOY.md).
