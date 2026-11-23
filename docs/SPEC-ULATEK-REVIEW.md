# Mythic Ula’tek review

Status: research and local prototype. The app feature is open.

## Goal

Help the raid lead review a specific assignment at a specific moment. Start with a short timeline
for Mythic Ula’tek. A tap opens the logged positions and health for that moment, with a link to the
same pull in Warcraft Logs Replay. Keep the scope to these review windows. The general replay
feature remains outside the product scope in [SPEC.md](SPEC.md#11-explicitly-descoped-positional-replay).

Archon already flags scrambled eggs and provides video jumps. Pocket Raid Tools should show what
happened in the seconds before the failure, including how the carriers moved through an upcoming
mechanic. The raid lead can compare the same assignment on another pull.
[Archon Egg Insight](https://www.archon.gg/wow/articles/news/quickly-find-who-broke-eggs-mythic-ula-tek)

## Egg-carrier collision

- Mark carry windows with Noxious Shell (1307612). Mark a collision at the first logged Noxious
  Splash (1307635) impact or debuff application. Group the damage and debuff for the same impact.
  Treat periodic damage as part of that impact. Show death, venom hits and normal soak hatches in
  the timeline as distinct events.
- Show the last few seconds of sampled paths for the affected carriers. Use Shell removal timing,
  nearby Splash impacts and player positions to suggest a pair. If several pairs fit, show the
  affected players and leave the partner unknown.
- In pull 2, Deekri and Kiralock were about 1.9 yards apart on samples 1 ms apart at about 2:08.690.
  Both then lost Shell and took Splash at 2:09.233 and 2:09.270, during the second P1 wave and soak
  overlap. A wave hit a third player 158 ms before the first Splash. The log shows the convergence
  and the overlap. Matching footage is needed to tell why the players took those paths.
  [Pull 2](https://www.warcraftlogs.com/reports/knHDMChY7Rd3JbcQ?fight=2&view=replay)
- In Might pull 12, Shaken and Cold were 2.05 yards apart on Splash impact samples 1 ms apart at
  3:50.866 in P2. Shaken had 16.2% HP on the impact sample and Cold died.
  [Might pull 12](https://www.warcraftlogs.com/reports/VFnGTYbk7K298RNH?fight=12&view=replay)

## P1 waves before the second soaks

Use P1 from the report phase data. Find the second Spectral Coils setup (1308927). Start the window
at the preceding boss and tail Caustic Waves casts (1319282 and 1311807). End after the last Coil
impact (1299010) in that set. Include wave casts after the setup cue and before the impacts. If the
pull ends in the window, show the events that occurred and mark the window incomplete.
[Method’s raid guide](https://www.method.gg/guides/the-venomous-abyss/ulatek#the-hardest-moment-of-phase-1)

Plot wave-emitter cast points (1298570, NPC game ID 267418) and the two soak points on the same map.
The tail also has the display name Gore Rattle. Its NPC game ID is 259555. In pulls 7 and 8, six
emitter cast points and facings match exactly across three bursts. Player wave hits (1292403) can
show where players were hit. Their source is the boss, so those hits cannot identify which emitter
sent the wave. Use footage before adding projectile tracks or marking safe lanes.
[Pull 7](https://www.warcraftlogs.com/reports/knHDMChY7Rd3JbcQ?fight=7&view=replay) ·
[Pull 8](https://www.warcraftlogs.com/reports/knHDMChY7Rd3JbcQ?fight=8&view=replay)

## P2 movement and health

- Read the Stage Two boundaries from the report. Let the analyst select assigned players and
  scrub places where they pick up eggs, move, take damage or lose the shell.
- Use `includeResources: true` for position and HP. Read `resourceActor` to tell which actor owns
  the fields. Show the sample timestamp next to HP. Break paths at missing samples, map changes
  and known jumps. Keep NPC actor and instance IDs together.
  [Warcraft Logs position and resource fields](https://www.warcraftlogs.com/help/pins)
- Pulls 7 and 8 had a median of about nine player position and HP samples per second during P2.
  Grounded small eggs have HP where sampled. Once a player picks up an egg, show the shell state.
  Neither pull had a carried egg HP stream or a large Doomscale Egg HP sample. Show missing values
  as unavailable. Distance alone cannot reliably link a player to a specific egg.

## First build and checks

1. Add a Mythic-only review entry to the Ula’tek encounter. Use one selected pull, a timeline and
   an evidence panel. Use the server cache for finished reports and measure the cost of filtered,
   paged queries before loading more than one pull.
2. Use pulls 2 and 5 and Might pull 12 for positive Splash checks. Use pulls 7 and 8 for negative
   checks. In pull 7 two carriers were 4.79 yards apart at 3:45.579 with no Splash. Confirm the
   tool leaves that as a close pass.
3. Verify that pulls 7 and 8 show the same six wave points at different times. Test an early wipe
   for missing casts or soaks. The anchor comes from the events, since tuning and timings can change.
   [Blizzard hotfix notes](https://worldofwarcraft.blizzard.com/en-us/news/24307310/hotfixes-23-de-octubre-de-2026)
4. Check the map orientation, projectile paths and carrier route decisions against footage from
   the same pull. No matching footage was checked for these public logs. Then check the review
   flow on a phone against one of the guild’s own progression pulls.
