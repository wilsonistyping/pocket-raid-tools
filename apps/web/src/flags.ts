/**
 * Build-time feature gates.
 *
 * Same pattern as `SHOW_WIP_SECTIONS` in `EncounterView.tsx`: unfinished work stays fully wired and
 * reachable in local dev, and is hidden from the production bundle until it is polished enough to
 * ship. These are `import.meta.env.DEV` constants, so Vite folds the dead branches out of the
 * production build rather than shipping hidden UI.
 */

/**
 * Every Mythic+ surface: Keystone Compare (`docs/SPEC-MPLUS-COMPARE.md`) AND the single-run keystone
 * view (`docs/SPEC-MPLUS.md`) with its segment focus and lieutenant rows.
 *
 * Hidden on production builds at the owner's call (2026-08-16): the M+ work is not at the level of
 * polish wanted for the public deployment. Work on it continues in dev. Remove this gate to re-ship.
 *
 * NOTE: this hides the UI, not the API. The server's `/api/mplus/*` routes stay up, because dev
 * builds talk to the same server and gating them would break local work. Nothing in the production
 * bundle calls them.
 */
export const SHOW_MPLUS = import.meta.env.DEV;
