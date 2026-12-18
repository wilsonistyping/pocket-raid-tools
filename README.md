# Pocket Raid Tools

Compare cooldown timing across World of Warcraft raid attempts on your phone with Warcraft Logs.

[Open Pocket Raid Tools](https://pocket-raid-tools.up.railway.app/) | [Explore a raid report](https://pocket-raid-tools.up.railway.app/tHWrbwRdF68JxNLG/encounter/3183/mythic/player/25)

<p>
  <img src="docs/screenshots/phase-timeline.png" width="320" alt="A tank’s cooldowns and consumables across 16 Mythic Midnight Falls attempts, aligned to the first intermission.">
  <img src="docs/screenshots/player-talents.png" width="320" alt="The same Blood Death Knight’s class talent tree, with selected abilities in color and unused options in gray.">
</p>

**Stack** — TypeScript, React, Vite, Node.js, Hono, SQLite, Warcraft Logs v2 GraphQL API.

## Local setup

Use Node.js 22 and pnpm 11.9.0, the versions in the [Dockerfile](Dockerfile).

1. Create a [Warcraft Logs API client](https://www.warcraftlogs.com/api/clients). Leave **Public Client** unchecked to get a client secret.
2. Copy [`.env.example`](.env.example) to `.env` in the repository root. Set `WCL_CLIENT_ID` and `WCL_CLIENT_SECRET`.
3. Run these commands from the repository root.

```sh
pnpm install --frozen-lockfile
pnpm dev
```

Open [localhost:5173](http://localhost:5173) and paste a public Warcraft Logs report URL or code. The API runs on port 8787.

## Architecture

- [`apps/web`](apps/web) renders one attempt for the whole raid or one player across attempts. It can line up attempts at the start of a boss phase, even when the raid reached it at different times.
- [`apps/server`](apps/server) keeps OAuth credentials on the server, queries Warcraft Logs, and returns JSON to the browser. It caches GraphQL responses in SQLite by query and variables.
- [`packages/core`](packages/core) defines shared types, classifies abilities, and converts combat events into timelines. Both apps import its TypeScript source directly.

One Railway service runs the API and serves the built web app from the same origin. See the [deployment guide](docs/DEPLOY.md).
