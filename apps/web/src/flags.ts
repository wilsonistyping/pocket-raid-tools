/**
 * Build-time feature gates.
 *
 * Same pattern as `SHOW_WIP_SECTIONS` in `EncounterView.tsx`: unfinished work stays fully wired, and
 * is hidden from the builds it is not ready for until it is polished enough to ship. These are
 * `import.meta.env` constants, so Vite folds the dead branches out of the bundle rather than
 * shipping hidden UI.
 */

/**
 * Every Mythic+ surface: Keystone Compare (`docs/SPEC-MPLUS-COMPARE.md`) AND the single-run keystone
 * view (`docs/SPEC-MPLUS.md`) with its segment focus and lieutenant rows.
 *
 * Hidden on production builds at the owner's call (2026-08-16): the M+ work is not at the level of
 * polish wanted for the public deployment. Hidden in local dev too (2026-08-16), so the dev site
 * matches production while the raid work is the focus. Remove this gate to re-ship.
 *
 * `MODE === 'test'`, not `DEV`: the M+ Compare suite in `apps/web/test/` is the repo's only web
 * coverage, and it drives the compare route through `App`. Keeping the gate open under vitest keeps
 * that coverage alive while both real builds hide the UI.
 *
 * MIRRORED SERVER-SIDE by `mplusEnabled()` in `apps/server/src/index.ts`, which 404s every
 * `/api/mplus/*` route on the same condition. Turn both on together: this flag alone would show a
 * UI whose every request 404s. The server half exists because hiding buttons leaves the routes
 * public, and each one spends WCL quota that the raid views need.
 */
export const SHOW_MPLUS = import.meta.env.MODE === 'test';

/**
 * The Mythic Ula'tek review tools (`docs/SPEC-ULATEK-REVIEW.md`). Open in local dev and tests, hidden
 * on production builds until the spec's "Before ungating" checks pass. MIRRORED SERVER-SIDE by
 * `reviewEnabled()` in `apps/server/src/index.ts` (NODE_ENV !== 'production'): turn both on together.
 */
export const SHOW_REVIEW = import.meta.env.MODE !== 'production';
