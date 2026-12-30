# Pocket Raid Tools (PRT)

Timeline-first, mobile-first Warcraft Logs (WCL) analysis tool (repo folder: `raid-analyst`) —
purpose-built views beyond stock WCL, centered on cross-pull timelines and designed for phone use
mid-raid instead of a second monitor. Single analyst / small team; not a public SaaS.

**The full product & technical spec lives in `docs/SPEC.md`** — read it for vision, milestones with
acceptance criteria, the WCL API mapping, and the UI design spec (§9). Treat it as the source of truth.
Mythic+ dungeon analysis (keystone runs, segments, enemy rows) has its own spec: `docs/SPEC-MPLUS.md`.
Check whether `comments.md` exists before opening it. An absent file means the feedback queue is empty.
The backlog of open work is `docs/TODO.md`; add to it when you spot work that is out of scope.

## How to read my first message (the depth filter)

After my first message in a session, interpret the request through this filter before doing
anything. I want a **deeper** version of the task, not a bigger one. Before rewriting it:

1. Say what a top professional in this field would do here that I am not asking for.
2. Name the rawest material they would start from instead of what has already been digested for me.
3. Name the specific methods and tools they would use.
4. Say what, other than you or me, would show the result is right.

Then rewrite my prompt to ask for exactly that, and work from the rewritten prompt.

## Commands

- In Windows PowerShell use `pnpm.cmd`. Give `rg` separate roots and pass globs with `-g`,
  e.g. `rg -g "*.tsx" "isn’t" apps/web/src apps/web/test`. Double quotes preserve apostrophes.
  Pass filtered folders as `$roots`. Splatting `@roots` splits a lone path into characters.
- Claude Code has `rg` in Bash only. PowerShell there can't find it, so run every `rg` command in Bash.
- `python -I` can't see packages installed for this user (Pillow, NumPy, PyMuPDF) and ignores
  `PYTHONUTF8` and `PYTHONIOENCODING`. Run `python -I -X utf8`, and put
  `import site, sys; sys.path.append(site.getusersitepackages())` before those imports.
- Install: `pnpm install` (pnpm workspaces; Node >= 22.15)
- For repeated edits, `pnpm typecheck:watch` keeps all three compilers running. Use `pnpm typecheck` for a final exit code.
- Dev (server :8787 + web :5173 in parallel): `pnpm dev`
- Dev one side: `pnpm dev:server` · `pnpm dev:web`
- After starting the API, `pnpm --filter @raid/server wait:api` waits up to 20 seconds for `/health`.
- Typecheck everything: `pnpm typecheck` (per-package: `pnpm --filter @raid/web typecheck`)
- Web production build: `pnpm --filter @raid/web build` checks types and bundles the app.
  If `pnpm typecheck` already passed on the same source, use `pnpm --filter @raid/web exec vite build`.
- Tests: `pnpm test` (Vitest, watch with `test:watch`). Server and core tests live in
  `apps/server/test/`. Web tests live in `apps/web/test/`. Check search roots from handoffs
  before passing them to `rg`. Run one suite with `pnpm --filter @raid/server test` or
  `pnpm --filter @raid/web test`. Type checks cover production source only.
  Server tests use Node and sanitized WCL captures in
  `apps/server/test/fixtures/wcl/` (read its README before regenerating — several shapes are
  load-bearing). Web: jsdom + @testing-library/react for component + routing state machines.
  For UI changes, also run the app, screenshot :5173 with Playwright and check the console for errors.
- Deploy: one Railway service from the root `Dockerfile` — in production the server also serves
  `apps/web/dist` same-origin (relative API base). Runbook: `docs/DEPLOY.md`.

## Shared verification

When agents work in parallel, run the affected suites during edits. For example,
`pnpm --filter @raid/web test test/EncounterView.raidAnalysis.test.tsx test/Timeline.damage.test.tsx --maxWorkers=2`.

Run the full checks once per integrated revision. Each PR still gets its own checks.
Reuse a result only when source (including local edits), config and dependencies match.
Hand off the revision, command, result and any failing case. For long logs, share a path in
the gitignored `data/` directory. A final command can mask earlier errors. Check combined logs
with `node scripts/check-output.mjs <log-file>` and verify the intended action ran.

## Architecture (pnpm monorepo)

- `apps/web` — Vite + React + TS. Talks **only** to the server, never to WCL. Entry `src/App.tsx`;
  timeline rendering in `src/components/Timeline.tsx`; class colors / class icons / icon CDN in
  `src/wow.ts`; spell-icon-with-fallback in `src/components/SpellIcon.tsx`.
- `apps/server` — Hono on Node (run via `tsx`). WCL OAuth (`src/wcl/auth.ts`), GraphQL client +
  response cache (`src/wcl/client.ts`), queries (`src/wcl/queries.ts`), SQLite store
  (`src/cache/db.ts`), feature services (`src/services/*.ts`), REST routes (`src/index.ts`).
- `packages/core` — shared TS types, event normalizers, ability taxonomy, hero-talent detection
  (`src/types.ts`, `src/normalize.ts`, `src/taxonomy.ts`, `src/heroTalents.ts`). Consumed as **raw source** (package `main`
  points at `src/index.ts`); there is no build step for core.

## Data flow & endpoints

WCL v2 GraphQL → server normalizes → REST JSON → web renders.

- `GET /api/reports/:code` — actors, roles, encounters (pulls grouped by boss)
- `GET /api/reports/:code/encounters/:id/cooldowns` — the M1 timeline payload; `?fresh=1` bypasses cache
- `GET /api/abilities` — the curated taxonomy (read-only; seeded from `packages/core`) · `GET /health` (liveness; **not** under `/api`, and open even when `PRT_ACCESS_KEY` gates the rest — Railway's healthcheck hits it) · `GET /api/health/wcl`

`wclRequest` caches raw GraphQL responses by query and variables. Finished reports can be
re-exported, deleted or made private. Preserve revision checks and `assertReportReadable`.
Report views use cached events and the current ability map. `builtResponses.ts` keeps finished answers
in memory until a stored row of that report changes, an hour passes or the server restarts.
`refresh: true` skips the cache read
and updates the cache on success. `cache: false` skips both. Use `?fresh=1` for manual refreshes.
`upstream.ts` sets a local budget. Check WCL for the account limit.

## Conventions

- For combat log discrepancies, performance claims or coverage reviews, use
  `.claude/skills/prt-evidence/SKILL.md`.
- Change shared project instructions in both `AGENTS.md` and `CLAUDE.md`.
- **Real data only.** No fabricated/demo data anywhere in the product — this is a locked decision and
  the old demo path was removed. Don't reintroduce sample-data code paths.
- **Never source live-patch specifics from model memory.** Ability **names/icons** come from WCL
  `masterData` at request time (current per-patch); the seed in `taxonomy.ts` is fallback only.
  **Category** classification (defensive/raid_cd/major_dps/…) comes from versioned community datasets
  (LibPlayerSpells-1.0 / WeakAuras), validated against the loaded report — not from memory.
  Cooldown/duration seconds drift per patch; treat the seed as a bootstrap, not authoritative.
  **`docs/TAXONOMY.md` is the human-readable category reference** (every tracked spell grouped by
  category/lane) — consult it when reviewing/reclassifying. It is generated from the seed by
  `pnpm gen:taxonomy`; edit categories in `taxonomy.ts`, then regenerate so the doc stays in sync.
- **Wowhead only through its tooltip script.** `apps/web/src/wowhead.ts` writes the links and the script
  in `index.html` draws the tooltips in the visitor's browser. The server, scripts and agents never
  fetch wowhead.com or store its content (their terms; its robots.txt blocks AI agents). When a value
  exists only there, ask Wilson to read it. `noWowhead.lint.test.ts` guards the server.
- **No passive Railway usage.** The site must sleep when nobody is using it (`sleepApplication: true`
  in `.railway/railway.ts`); the first visitor's ~1.4 s wake is accepted. The $5 Hobby plan includes
  $5 of usage. Don't add keep-alive pings, warmers, extra replicas, paid add-ons, or server timers or
  open connections that send traffic while idle. `railwaySleep.test.ts` guards the setting.
- **Tiers are archived, never deleted.** `packages/core/src/tiers.ts` is the registry: which WCL
  zones/encounters belong to which tier, and which tier is `active`. Current tier is **The Venomous
  Abyss** (patch 12.1 "Curse of Ula'tek", zone 53): encounters 3420, 3421, 3429, 3445, 3455, 3470,
  3492, 3497, 3513, plus 3379 Nymrissa Wavecaller, a Lair (one-boss instance) treated as a full tier member.
  **Midnight S1 is `archived`** (zones 46/50): feature work stopped 2026-08-16, but its curated data
  stays in place permanently so old reports keep every feature they had. `status` marks where new work
  goes; it never gates a lookup. Only four things are encounter-keyed at all (`bossAbilities.ts`,
  `phases.ts`, the `deaths.ts` no-fault notes, which match by name, and the review-tool anchors in
  `reviewTools.ts`); every other feature works on any report with zero curation. M+ seasons need no
  code change: `mplusSeason.ts` discovers them.
- **ESM with explicit `.js` import extensions** in TS source (e.g. `import { x } from './foo.js'`).
  New files must match.
- TS strict in every package. The WCL client secret stays server-side and must never reach the browser.
- WCL class tokens have **no spaces**: `DeathKnight`, `DemonHunter` — key color/icon maps on these.
- **Patch notes for every shipped grouping, in WoW patch-notes form.** `apps/web/src/patchNotes.ts`
  is the in-app patch history (footer link, `/patch-notes`). When a game patch update or a grouping
  of related changes ships, add one entry at the top. Structure it like Blizzard's notes: area
  sections (`Classes`, `Items`, `Dungeons and Raids`, `User Interface`, `Mythic+`), sub-sections for
  a class, raid or boss, and terse info-first bullets that state only the change ("Lichborne is now
  tracked as a defensive." "Eye Beam moved to Rotational."). No preamble, no method, no "we
  checked", no spell ids or file names. A `devNote` is the one place for context and is rare: use it
  only when the reader would otherwise misread the change, at most one per entry plus one per bullet
  that truly needs it. This is the user-facing record; commit messages are the developer record.
- **The privacy page describes what the code does.** The Warcraft Logs API terms (section 3d) require
  it. A change to browser storage, a host the browser loads from, IP handling, the hosting provider,
  or how long reports are kept or rechecked updates `PrivacyView.tsx` and its date in the same commit.
- **Commit proactively and atomically.** One logical change per commit, committed as soon as it
  is done, without waiting to be asked. Each commit must be safe to revert on its own, so any
  change can be backed out with a single `git revert`. Never bundle unrelated edits, and never
  let a working tree pile up several changes before the first commit.

## UI design direction

**The design system is `DESIGN.md` — read it before building/editing any web UI.** It is enforced for
`apps/web/**` by `.claude/rules/frontend.md`, and `docs/SPEC.md` §9 has the product-level rationale.
The essentials:

- **Square corners** (`border-radius: var(--radius)` = 0). Keep the two exceptions in `DESIGN.md` section 1.
- **Grayscale chrome; color is data only.** Hierarchy via shade/elevation tokens; color reserved for
  class identity, spell icons, phases (green), deaths (red), boss-% progress.
- **No pills / no arbitrary color.** Icons + tooltips over text+color chips.
- **Tokens are the single source of truth** (`styles.css` `:root`, class colors in `wow.ts`) — never
  hardcode a color or radius.
- **Match the references** (Lorrgs density/timeline, Consistency organization); neutral typography;
  honor the **<100ms** interaction budget.

## Gotchas

- For repeated web runs, `pnpm --filter @raid/web test:vm` reuses four workers to save CPU and memory.
  Vitest can share module state between files with a single VM worker. Use the standard `test`
  command for one worker and for final verification.
- For screenshots in ignored QA runs, use
  `rg --files --hidden --no-ignore --iglob '*.{png,jpg,webp}' -g '!node_modules' .cache`.
- The dev server runs SQLite migrations at module load — **restart the server** after editing
  `cache/db.ts`, and to be safe after `packages/core` changes.
- For repeated server tests, `pnpm --filter @raid/server test:vm` reuses two processes.
  Use `pnpm --filter @raid/server test` for a single worker, process isolation or final checks.
- The server's `dev` script is `node --watch --import tsx`, **not `tsx watch`**. `pnpm dev` (pnpm
  `--parallel`) gives each script a piped stdin, `tsx watch` keeps a blocking read on it, and on
  Windows the server child then hangs silently, never binding :8787, as soon as any module touches
  `process.stdin` (`@hono/node-server/serve-static` does, through `import { versions } from "process"`).
- `.env` at the repo root holds `WCL_CLIENT_ID` / `WCL_CLIENT_SECRET` (OAuth client-credentials, public
  reports only). The SQLite cache is `data/cache.sqlite`. Both are gitignored.
- The app is deliberately **open** (free site, no login — decided 2026-07-05). Scraper protection is
  per-IP rate limiting (`apps/server/src/rateLimit.ts`); `PRT_ACCESS_KEY` is break-glass only — when
  set it gates every `/api` route behind a shared key. See `docs/DEPLOY.md` "Access control".
- A healthy listener may belong to a different checkout. Check its process and working directory
  before using it. Pick free ports if another session owns the listener.
- **WCL PTR/beta encounter ids are the live id plus exactly 50,000** (PTR `53470` is live `3470`).
  Curation seeded from PTR logs must be keyed on the LIVE id or it silently stops matching the day a
  tier opens; `liveEncounterID()` in `tiers.ts` folds PTR onto live. It only rewrites ids whose live
  twin is curated, because real live keystone encounter ids run well above 50,000 (62923, 111877,
  162526, 411753) and a blanket subtraction would corrupt them.
- **A raid zone can be missing from `worldData.zones`.** Zone 53 does not appear in the list even
  though it is live and logged; fetch it with `worldData.zone(id:)`. Anything that scans the zone list
  to find "the current raid" will silently land on the previous tier. Several keystone zones can
  stay unfrozen during rollover. `mplusSeason.ts` uses the latest report activity to choose one.
