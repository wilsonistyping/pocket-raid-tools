# TODO

Open work, in suggested order. `comments.md` stays the feedback queue.

## Decide next

2. **Re-ship Mythic+ or leave it shelved.** Off in dev and prod since 2026-08-16 by owner call.
   To re-ship, flip `SHOW_MPLUS` in `apps/web/src/flags.ts` and `mplusEnabled()` in
   `apps/server/src/index.ts` together. Specs: `docs/SPEC-MPLUS.md`, `docs/SPEC-MPLUS-COMPARE.md`.
   Wait for the rankings answer in item 13.
13. **Data-use questions for Warcraft Logs** (Wilson, support@rpglogs.com). Ask whether API terms
    §5(d) allows a phone-first timeline tool, anonymized responses as public test fixtures, a
    Mythic+ view built on rankings, and donations. No ads, subscriptions or donations before a reply.
14. **Warcraft Logs API account** (Wilson). Give the API client a descriptive name (terms §2d) and
    read its hourly point limit. The server assumes 3,600 (`apps/server/src/wcl/upstream.ts`); a
    third party reports 1,000 for accounts without a subscription, unconfirmed.

- **Mythic Ula’tek review.** Built, dev only ([SPEC-ULATEK-REVIEW.md](SPEC-ULATEK-REVIEW.md)).
  Before ungating: run it on a progression night that reaches Stage Two, check on a phone, and
  give Stage Two a fixed map frame from the server (the client widens it today).

## Bugs

21. **Pull's class toggles forget later spells.** Hide Paladin on one pull, switch to a pull where
    Paladins cast something new, and that spell shows. The hide is stored per spell id
    (`useCooldownFilter.ts`); Player already stores whole-group choices.
3. **Hero-spec detection is dead in production.** `Actor.heroSpec` is always `undefined`, so every
   hero-gated path silently never runs. Query-level, not content-level.
   `docs/BUG-HERO-SPEC-DETECTION.md`.

## Follow-ups on shipped work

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
   12.1 consumables of unknown role; Wilson reads the role off Wowhead before they are added.
9. **No-fault death notes for The Venomous Abyss.** `deaths.ts` only curates L'ura. Ranked kill
    logs carry almost no deaths (31 kills, 29 deaths in total), so the audit could not ground
    unsurvivable mechanics; a progression log with wipes is the right input.
10. **Input placeholder color has no token.** The landing report input shows the browser default
    placeholder grey (`#757575`) because `styles.css` sets no `::placeholder` color, so it sits
    outside the token system (`DESIGN.md` §2). Pick an existing text tier (likely `--muted-dim`)
    and style `::placeholder` for every input. Found while mirroring the landing page in Figma.
12. **Icons, portraits and talent art from Blizzard.** They still hotlink Wowhead's image server,
    outside its tooltip script. `render.worldofwarcraft.com/us/icons/56/<slug>.jpg` had 1,035 of 1,061
    of our spell icons (2026-12-21). The rest, plus creature portraits and talent backgrounds, needs a
    free Battle.net API key (credit Blizzard, store at most 30 days). It also restores the icons of
    about five talents that now show a letter badge.

15. **Checks only Wilson can run on the live site.** Set one of his own reports to private, wait 10
    minutes, reload: it should refuse to load. Open the Wowhead tooltips on a real phone and iPad;
    only an emulated iPhone was tested.
16. **`AGENTS.md` lags `CLAUDE.md`.** It misses the patch-notes rule and encounter 3513. Make one file
    the source (a symlink, or a test that compares them) so they can't drift again.
17. **Lifting the finger can close the long-press menu.** On the phone timeline, the release after a
    long-press on a cast lands on the new sheet's scrim and closes it (28 of 28 in emulated Chromium,
    2026-12-29). `useLongPress` only swallows clicks inside the timeline. Try it on a real phone first.
18. **A longer pull resets the timeline view.** When a live update raises the longest pull's length,
    zoom and pan return to the default, even with a finger down.
19. **First tap after a quick sideways swipe can do nothing.** In emulated Chromium on a zoomed phone
    timeline, 0 of 12 first taps opened the cast and every second tap did (2026-12-29). Confirm it on a
    real phone first: the likely fix is a touch listener that blocks the browser's own gesture.
20. **Speedups measured in prototypes and never built** (replay lab, 2026-12-29):
    - Send a live page only the new pull: about 177 to 12 KB per phone per pull, 4.7 to 2.3 s on a slow
      connection
    - Read a player's loadout from the last pull they attended: 981 to 703 ms
    - Stop a failing Deaths load after 6 Warcraft Logs requests instead of 41

## Not started

11. **M4 tables and events.** WCL-parity tables (damage, healing, casts, buffs, debuffs, threat)
   plus a raw event view. Needs its own spec before code. Lowest value: WCL already does this
   well, and wide tables fight the phone-first goal. `docs/SPEC.md` §4.
