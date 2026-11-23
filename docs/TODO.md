# TODO

Open work, in suggested order. Each item names where the detail lives. Last audited 2026-10-16
(same audit as `SPEC.md` §15). `comments.md` stays the feedback queue; this file is the backlog.

## Decide next

1. **Un-hide Deaths and Damage taken.** Both are built and have live server routes, but the web
   tabs sit behind `SHOW_WIP_SECTIONS = import.meta.env.DEV` in
   `apps/web/src/components/EncounterView.tsx`, so the public site never shows them. No doc
   records why. Needs: a polish pass (the visual and console pass `docs/SPEC-M3.md` lists as
   pending), then drop the gate. Highest value: done, unique to this app, needs polish only.
2. **Re-ship Mythic+ or leave it shelved.** Off in dev and prod since 2026-08-16 by owner call.
   To re-ship, flip `SHOW_MPLUS` in `apps/web/src/flags.ts` and `mplusEnabled()` in
   `apps/server/src/index.ts` together. Specs: `docs/SPEC-MPLUS.md`, `docs/SPEC-MPLUS-COMPARE.md`.

- **Mythic Ula’tek review.** Built, dev only ([SPEC-ULATEK-REVIEW.md](SPEC-ULATEK-REVIEW.md)).
  Before ungating: run it on a progression night that reaches Stage Two, check on a phone, and
  give Stage Two a fixed map frame from the server (the client widens it today).

## Bugs

3. **Hero-spec detection is dead in production.** `Actor.heroSpec` is always `undefined`, so every
   hero-gated path silently never runs. Query-level, not content-level.
   `docs/BUG-HERO-SPEC-DETECTION.md`.

## Follow-ups on shipped work

4. **Damage taken still reads the hand-curated boss seed.** It goes through `getBossUsesByPull`
   (`apps/server/src/services/damageTaken.ts`) instead of the derived Boss row that the cooldown
   timeline uses. `docs/SPEC-BOSS-ROW-AUTO.md`, closing note.
5. **M3.2 avoidable-damage classification.** Deferred out of M3.1. `docs/SPEC-M3.md`.
6. **Timeline budget on the n=25 Compare board.** Exceeds 100ms after the 2026-08-20 node cut.
   Only matters if Mythic+ re-ships. `docs/SPEC-MPLUS-COMPARE.md` §11, §11.1.
7. **Over-timer keystone completions.** Handled defensively, never seen in a real log. Confirm
   the shape when one appears. `docs/SPEC-MPLUS.md` §8.

8. **Racials and two unidentified 12.1 consumables.** Berserking, Blood Fury (three ids),
   Ancestral Call and Arcane Torrent are pressed as offensive cooldowns by many raiders and are
   untracked (no class, so they need the class-less treatment potions and trinkets get; see
   `docs/SPEC-TRINKETS.md` §6). Liquid Luster
   (1295132, 54 casters, alchemy potion icon) and Freightrunner's Flask (1250533, 71 casters) are
   12.1 consumables of unknown role; classify from Wowhead before adding, not from memory.
9. **No-fault death notes for The Venomous Abyss.** `deaths.ts` only curates L'ura. Ranked kill
    logs carry almost no deaths (31 kills, 29 deaths in total), so the audit could not ground
    unsurvivable mechanics; a progression log with wipes is the right input.
10. **Input placeholder color has no token.** The landing report input shows the browser default
    placeholder grey (`#757575`) because `styles.css` sets no `::placeholder` color, so it sits
    outside the token system (`DESIGN.md` §2). Pick an existing text tier (likely `--muted-dim`)
    and style `::placeholder` for every input. Found while mirroring the landing page in Figma.

## Not started

11. **M4 tables and events.** WCL-parity tables (damage, healing, casts, buffs, debuffs, threat)
   plus a raw event view. Needs its own spec before code. Lowest value: WCL already does this
   well, and wide tables fight the phone-first goal. `docs/SPEC.md` §4.
