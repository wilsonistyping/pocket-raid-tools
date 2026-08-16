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
 * NOTE: this hides the UI, not the API. The server's `/api/mplus/*` routes stay up; nothing in the
 * web bundle calls them while this is off.
 */
export const SHOW_MPLUS = import.meta.env.MODE === 'test';
