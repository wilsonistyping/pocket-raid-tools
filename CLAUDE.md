# raid-analyst

Bespoke Warcraft Logs (WCL) analysis dashboard — purpose-built views beyond stock WCL, starting with a
cross-pull cooldown timeline. Single analyst / small team; not a public SaaS.

**The full product & technical spec lives in `docs/SPEC.md`** — read it for vision, milestones with
acceptance criteria, the WCL API mapping, and the UI design spec (§9). Treat it as the source of truth.
The user also drops async UI/feature feedback into `comments.md` (a queue, not a spec).

## Commands

- Install: `pnpm install` (pnpm workspaces; Node >= 20)
- Dev (server :8787 + web :5173 in parallel): `pnpm dev`
- Dev one side: `pnpm dev:server` · `pnpm dev:web`
- Typecheck everything: `pnpm typecheck` (per-package: `pnpm --filter @raid/web typecheck`)
- Web production build: `pnpm --filter @raid/web build` (runs `tsc --noEmit && vite build`)
- No automated test suite yet. Verify changes with `pnpm typecheck` + the web build, and verify UI by
  running the app and screenshotting :5173 with Playwright (watch the console for errors).

## Architecture (pnpm monorepo)

- `apps/web` — Vite + React + TS. Talks **only** to the server, never to WCL. Entry `src/App.tsx`;
  timeline rendering in `src/components/Timeline.tsx`; class colors / class icons / icon CDN in
  `src/wow.ts`; spell-icon-with-fallback in `src/components/SpellIcon.tsx`.
- `apps/server` — Hono on Node (run via `tsx`). WCL OAuth (`src/wcl/auth.ts`), GraphQL client +
  response cache (`src/wcl/client.ts`), queries (`src/wcl/queries.ts`), SQLite store
  (`src/cache/db.ts`), feature services (`src/services/*.ts`), REST routes (`src/index.ts`).
- `packages/core` — shared TS types, event normalizers, ability taxonomy
  (`src/types.ts`, `src/normalize.ts`, `src/taxonomy.ts`). Consumed as **raw source** (package `main`
  points at `src/index.ts`); there is no build step for core.

## Data flow & endpoints

WCL v2 GraphQL → server normalizes → REST JSON → web renders.

- `GET /api/reports/:code` — actors, roles, encounters (pulls grouped by boss)
- `GET /api/reports/:code/encounters/:id/cooldowns` — the M1 timeline payload; `?fresh=1` bypasses cache
- `GET /api/abilities` — the editable taxonomy · `GET /api/health`, `GET /api/health/wcl`

Caching: `wclRequest` caches **raw GraphQL responses** by `(query, variables)` in SQLite (report data
is immutable once a log finishes). The cooldown timeline is **rebuilt per request** from cached raw
events + the ability map, so taxonomy/icon changes appear without re-hitting WCL. Use `?fresh=1` only
for live, in-progress reports (rate limit is 3,600 pts/hr — lean on the cache).

## Conventions

- **Real data only.** No fabricated/demo data anywhere in the product — this is a locked decision and
  the old demo path was removed. Don't reintroduce sample-data code paths.
- **Never source live-patch specifics from model memory.** Ability **names/icons** come from WCL
  `masterData` at request time (current per-patch); the seed in `taxonomy.ts` is fallback only.
  **Category** classification (defensive/raid_cd/major_dps/…) comes from versioned community datasets
  (LibPlayerSpells-1.0 / WeakAuras / Wowhead), validated against the loaded report — not from memory.
  Cooldown/duration seconds drift per patch; treat the seed as a bootstrap, not authoritative.
- **ESM with explicit `.js` import extensions** in TS source (e.g. `import { x } from './foo.js'`).
  New files must match.
- TS strict in every package. The WCL client secret stays server-side and must never reach the browser.
- WCL class tokens have **no spaces**: `DeathKnight`, `DemonHunter` — key color/icon maps on these.
- Make **atomic commits**: one logical change per commit (the user cares about this).

## UI design direction (full detail in `docs/SPEC.md` §9)

- **Match the reference tools closely** — Lorrgs.io for timeline rendering, Consistency-wow for
  organization. Familiarity is the feature; don't reinvent the metaphor. Neutral typography, no gamer
  display fonts.
- WoW **class colors** for player identity; real spell/class **icons** (Wowhead CDN, colored-badge
  fallback on miss).
- Prefer **icons + tooltips over text chips**. Avoid "pills" and arbitrary accent colors when a WoW
  icon or in-context cue conveys the same thing better (user anti-patterns). Dense, scannable rows;
  deep dark theme; implied/thin scrollbars; restrained motion.
- Honor the **<100ms** interaction budget (memoize derived rows; avoid needless re-renders).

## Gotchas

- The `tsx watch` server runs SQLite migrations at module load — **restart the server** after editing
  `cache/db.ts`, and to be safe after `packages/core` changes.
- `.env` at the repo root holds `WCL_CLIENT_ID` / `WCL_CLIENT_SECRET` (OAuth client-credentials, public
  reports only). The SQLite cache is `data/cache.sqlite`. Both are gitignored.
- A stale background server can keep answering on :8787 with old code after a session restart — kill the
  listener and restart if behavior doesn't match the source.
