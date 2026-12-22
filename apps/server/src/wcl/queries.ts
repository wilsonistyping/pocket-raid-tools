/** The smallest read of a report: answers only whether it can still be opened. */
export const REPORT_ACCESS_QUERY = /* GraphQL */ `
  query ReportAccess($code: String!) {
    reportData {
      report(code: $code) {
        code
      }
    }
  }
`;

/** Report metadata: title, time bounds, actors (id->name/class), and all fights (pulls). */
export const REPORT_QUERY = /* GraphQL */ `
  query Report($code: String!) {
    reportData {
      report(code: $code) {
        code
        title
        startTime
        endTime
        revision
        segments
        zone {
          id
          name
        }
        guild {
          id
          name
          server {
            slug
            region {
              slug
            }
          }
        }
        masterData {
          actors {
            id
            name
            type
            subType
            petOwner
            gameID
            icon
          }
          abilities {
            gameID
            name
            icon
          }
        }
        phases {
          encounterID
          phases {
            id
            name
          }
        }
        fights {
          id
          inProgress
          encounterID
          name
          kill
          fightPercentage
          bossPercentage
          startTime
          endTime
          difficulty
          friendlyPlayers
          phaseTransitions {
            id
            startTime
          }
          keystoneLevel
          keystoneAffixes
          keystoneBonus
          keystoneTime
          gameZone {
            name
          }
          dungeonPulls {
            id
            encounterID
            name
            kill
            startTime
            endTime
            enemyNPCs {
              gameID
              minimumInstanceID
              maximumInstanceID
            }
          }
        }
      }
    }
  }
`;

/**
 * Keystone affix names/icons from WCL gameData — joined server-side so the client never
 * sees bare affix ids (SPEC-MPLUS §5). Patch-static; the (query, variables) cache holds it
 * indefinitely like any finished-report response.
 */
export const AFFIXES_QUERY = /* GraphQL */ `
  query Affixes {
    gameData {
      affixes {
        id
        name
        icon
      }
    }
  }
`;

/**
 * Events for a set of fights, batched into one paginated query. `dataType` selects the
 * stream (Casts, Deaths, …); `filter` is an optional server-side filterExpression. Each
 * returned event carries a `fight` field so we can group by pull. `data` is opaque JSON;
 * `nextPageTimestamp` drives pagination.
 */
export const EVENTS_QUERY = /* GraphQL */ `
  query Events(
    $code: String!
    $start: Float!
    $end: Float!
    $fightIDs: [Int]!
    $dataType: EventDataType!
    $filter: String
  ) {
    reportData {
      report(code: $code) {
        events(
          dataType: $dataType
          hostilityType: Friendlies
          startTime: $start
          endTime: $end
          fightIDs: $fightIDs
          filterExpression: $filter
          limit: 10000
        ) {
          data
          nextPageTimestamp
        }
      }
    }
  }
`;

/** First page of every stream in a raid range. Follow each cursor independently. */
export const RAID_EVENTS_QUERY = /* GraphQL */ `
  query RaidEvents(
    $code: String!, $start: Float!, $end: Float!, $fightIDs: [Int]!,
    $castFilter: String, $bossFilter: String
  ) {
    reportData {
      report(code: $code) {
        casts: events(
          dataType: Casts, hostilityType: Friendlies, fightIDs: $fightIDs,
          startTime: $start, endTime: $end, filterExpression: $castFilter, limit: 10000
        ) { data nextPageTimestamp }
        deaths: events(
          dataType: Deaths, hostilityType: Friendlies, fightIDs: $fightIDs,
          startTime: $start, endTime: $end, limit: 10000
        ) { data nextPageTimestamp }
        boss: events(
          dataType: Casts, hostilityType: Enemies, fightIDs: $fightIDs,
          startTime: $start, endTime: $end, filterExpression: $bossFilter, limit: 10000
        ) { data nextPageTimestamp }
      }
    }
  }
`;

/**
 * Events for ONE player across a set of fights, scoped server-side by numeric `sourceID`.
 *
 * Kept separate from EVENTS_QUERY, exactly as ENEMY_CASTS_QUERY is: adding `$sourceID` to
 * EVENTS_QUERY would change its query text, and the cache is keyed by (query, variables), so every
 * cast and death response already cached for every report would be orphaned and re-fetched.
 *
 * Used by the M+ Compare board, where a row is one player of one run (SPEC-MPLUS-COMPARE §5), so
 * fetching all five players' events and discarding four would be wasted quota.
 *
 * `sourceID` semantics differ per dataType, and are verified rather than assumed
 * (`scripts/phase0b-deaths-and-spec.ts`):
 *  - Casts:  the caster.
 *  - Deaths: the DYING actor — even though the death event's own `sourceID` field is -1 and the
 *    victim is carried in `targetID`. The argument and the payload field are not the same thing.
 *    (The `targetID` argument is silently IGNORED for Deaths: it returns every row.)
 */
export const EVENTS_BY_ACTOR_QUERY = /* GraphQL */ `
  query EventsByActor(
    $code: String!
    $start: Float!
    $end: Float!
    $fightIDs: [Int]!
    $dataType: EventDataType!
    $filter: String
    $sourceID: Int!
  ) {
    reportData {
      report(code: $code) {
        events(
          dataType: $dataType
          hostilityType: Friendlies
          startTime: $start
          endTime: $end
          fightIDs: $fightIDs
          filterExpression: $filter
          sourceID: $sourceID
          limit: 10000
        ) {
          data
          nextPageTimestamp
        }
      }
    }
  }
`;

/**
 * Enemy (boss/add) cast events for a set of fights — the data behind the "Boss" timeline row
 * (comments.md #11). Same paginated shape as EVENTS_QUERY but `hostilityType: Enemies`, scoped
 * to the tracked boss-ability ids via `filterExpression` so it's cheap on rate-limit points.
 * Kept separate from EVENTS_QUERY (rather than parameterizing hostility) so the existing
 * Friendlies cast cache — keyed by (query, variables) — isn't invalidated.
 */
export const ENEMY_CASTS_QUERY = /* GraphQL */ `
  query EnemyCasts(
    $code: String!
    $start: Float!
    $end: Float!
    $fightIDs: [Int]!
    $filter: String
  ) {
    reportData {
      report(code: $code) {
        events(
          dataType: Casts
          hostilityType: Enemies
          startTime: $start
          endTime: $end
          fightIDs: $fightIDs
          filterExpression: $filter
          limit: 10000
        ) {
          data
          nextPageTimestamp
        }
      }
    }
  }
`;

/**
 * The Deaths *table* for a set of fights — richer than the Deaths events stream: each entry
 * carries the killing blow, overkill, a death-window damage breakdown, and the lethal events.
 * `table` is opaque JSON (`{ data: { entries: [...] } }`). Queried per-fight because the
 * all-fights table caps its entry count (verified ~200), which would drop deaths.
 */
export const DEATHS_TABLE_QUERY = /* GraphQL */ `
  query DeathsTable($code: String!, $start: Float!, $end: Float!, $fightIDs: [Int]!) {
    reportData {
      report(code: $code) {
        table(dataType: Deaths, startTime: $start, endTime: $end, fightIDs: $fightIDs)
      }
    }
  }
`;

/**
 * The default view groups by victim and caps each victim's ability list at five. The player
 * summary uses that view. Raid mechanic discovery needs the encounter-wide ability view.
 */
export const DAMAGE_ABILITIES_QUERY = /* GraphQL */ `
  query DamageAbilities($code: String!, $start: Float!, $end: Float!, $fightIDs: [Int]!, $filter: String!) {
    reportData {
      report(code: $code) {
        table(dataType: DamageTaken, viewBy: Ability, startTime: $start, endTime: $end,
          fightIDs: $fightIDs, filterExpression: $filter)
      }
    }
  }
`;

export const DAMAGE_TAKEN_TABLE_QUERY = /* GraphQL */ `
  query DamageTakenTable($code: String!, $start: Float!, $end: Float!, $fightIDs: [Int]!) {
    reportData {
      report(code: $code) {
        table(dataType: DamageTaken, startTime: $start, endTime: $end, fightIDs: $fightIDs)
      }
    }
  }
`;

/**
 * Events scoped to a single victim — for M2 death detail. Both DamageTaken (incoming hits) and
 * Buffs (auras received, incl. externals from others) are filtered by `sourceID: <victimID>`
 * under `hostilityType: Friendlies`: WCL binds the *friendly subject* to `sourceID` regardless
 * of the literal damage/aura direction, so the returned events are exactly those happening *to*
 * the victim.
 *
 * Verified against the live API (do NOT "simplify" back to the obvious-looking forms):
 *   - `Enemies` + `targetID` wrongly returns the victim's *outgoing* damage (their DPS).
 *   - `Friendlies` + `targetID` returns only self-buffs and drops externals cast on the victim.
 */
export const TARGET_EVENTS_QUERY = /* GraphQL */ `
  query TargetEvents(
    $code: String!
    $start: Float!
    $end: Float!
    $fightIDs: [Int]!
    $dataType: EventDataType!
    $sourceID: Int!
  ) {
    reportData {
      report(code: $code) {
        events(
          dataType: $dataType
          hostilityType: Friendlies
          startTime: $start
          endTime: $end
          fightIDs: $fightIDs
          sourceID: $sourceID
          limit: 10000
        ) {
          data
          nextPageTimestamp
        }
      }
    }
  }
`;

/**
 * Resolve a guild by name + server slug + region slug (the WCL guild-page coordinates), so a user
 * can look up any guild — not only ones captured from reports they've opened. Returns null when no
 * such guild exists.
 */
export const GUILD_LOOKUP_QUERY = /* GraphQL */ `
  query GuildLookup($name: String!, $serverSlug: String!, $serverRegion: String!) {
    guildData {
      guild(name: $name, serverSlug: $serverSlug, serverRegion: $serverRegion) {
        id
        name
        server {
          slug
          region {
            slug
          }
        }
      }
    }
  }
`;

/**
 * A page of a guild's PUBLIC reports, newest first. Client-credentials auth only sees public
 * uploads, so private/guild-only logs are absent (we label the list "Public" accordingly).
 * `has_more_pages` drives pagination; `limit` caps the page size.
 */
export const GUILD_REPORTS_QUERY = /* GraphQL */ `
  query GuildReports($guildID: Int!, $page: Int!) {
    reportData {
      reports(guildID: $guildID, page: $page, limit: 25) {
        total
        current_page
        has_more_pages
        data {
          code
          title
          startTime
          endTime
          zone {
            name
          }
        }
      }
    }
  }
`;

/** Player roles (tanks/healers/dps + spec) for a set of fights, as opaque JSON. */
export const PLAYER_DETAILS_QUERY = /* GraphQL */ `
  query PlayerDetails($code: String!, $fightIDs: [Int]) {
    reportData {
      report(code: $code) {
        playerDetails(fightIDs: $fightIDs)
      }
    }
  }
`;

// ---- M+ Keystone Compare (docs/SPEC-MPLUS-COMPARE.md §3) --------------------

/**
 * Season discovery. `frozen` is the discriminator: of 42 zones, 14 carry the keystone difficulty
 * and 13 are frozen, leaving exactly one live M+ season (verified 2026-07-14).
 *
 * Difficulty id 10 is a VERIFIED DISCOVERY CONSTANT, not a hardcode we could avoid: no WCL field
 * marks a zone as Mythic+, and the difficulty's name is "Dungeon" (not "Keystone"/"Mythic+"), so
 * name matching would be worse. Downstream code reads the selected zone's own `difficulties[0].id`
 * rather than re-hardcoding 10 at each call site (spec §3).
 */
export const MPLUS_SEASON_QUERY = /* GraphQL */ `
  query MplusSeason {
    worldData {
      zones {
        id
        name
        frozen
        expansion {
          id
          name
        }
        difficulties {
          id
          name
        }
        encounters {
          id
          name
        }
      }
    }
  }
`;

/**
 * Most recent logging activity in one zone, used to pick the live season when WCL leaves more than
 * one keystone zone unfrozen (`services/mplusSeason.ts`).
 *
 * `reports()` is NOT ordered by start time, so callers take the max of the page rather than the
 * first row. A small page is enough: the question is only "is this zone still being played".
 */
export const ZONE_ACTIVITY_QUERY = /* GraphQL */ `
  query ZoneActivity($zone: Int!) {
    reportData {
      reports(zoneID: $zone, limit: 10) {
        data {
          startTime
        }
      }
    }
  }
`;

/**
 * Class/spec picker source. Returns all 13 classes and their specs for the season, including specs
 * with no tracked ability (Devourer), which is why the taxonomy cannot substitute for it.
 *
 * NOTE the id space: these spec ids are PER-CLASS-LOCAL (Havoc is 1). CombatantInfo's `specID` is
 * canonical (Havoc is 577). They are never comparable; Compare matches spec by NAME (spec §3).
 */
export const MPLUS_CLASSES_QUERY = /* GraphQL */ `
  query MplusClasses($zone: Int!) {
    gameData {
      classes(zone_id: $zone) {
        id
        name
        slug
        specs {
          id
          name
          slug
        }
      }
    }
  }
`;

/**
 * One page of a dungeon's per-player leaderboard. The payload is opaque JSON: see
 * `parseRankingPage` in @raid/core, which treats it as hostile.
 *
 * Ordering is bracket-aware (key level first, throughput within a level), NOT a DPS leaderboard, so
 * `metric` selects which throughput WCL ranks by and never re-sorts anything (spec §3).
 */
export const DUNGEON_RANKINGS_QUERY = /* GraphQL */ `
  query DungeonRankings(
    $encounterID: Int!
    $className: String!
    $specName: String!
    $metric: CharacterRankingMetricType!
    $difficulty: Int!
    $page: Int!
  ) {
    worldData {
      encounter(id: $encounterID) {
        id
        name
        characterRankings(
          className: $className
          specName: $specName
          metric: $metric
          difficulty: $difficulty
          page: $page
        )
      }
    }
  }
`;

// ---- Mythic Ula'tek review tools (docs/SPEC-ULATEK-REVIEW.md) ---------------------------------

/**
 * Events WITH position and health (`includeResources: true`) for one pull, bounded by time. The only
 * query in the app that asks for resources: position and HP exist only on rows fetched this way, and
 * each row carries them for ONE unit (`resourceActor` 1 = source, 2 = target).
 *
 * Two callers, one query text, both scoped by variables (query text is cache identity):
 *  - the review index passes a `filterExpression` over the encounter's anchor ids, one pull at a time
 *    (measured about 1 to 1.8 points per pull);
 *  - a review window passes `filter: null` with the window's start and end, so every positioned row
 *    in a short window comes back (about 1 point per 10,000-row page).
 *
 * `dataType: All` ignores `hostilityType` (verified: a Friendlies and an Enemies query of the same
 * span returned byte-identical rows), so enemy casts such as the wave emitter's come back here too.
 */
export const REVIEW_EVENTS_QUERY = /* GraphQL */ `
  query ReviewEvents(
    $code: String!
    $start: Float!
    $end: Float!
    $fightIDs: [Int]!
    $filter: String
  ) {
    reportData {
      report(code: $code) {
        events(
          dataType: All
          hostilityType: Friendlies
          startTime: $start
          endTime: $end
          fightIDs: $fightIDs
          filterExpression: $filter
          includeResources: true
          limit: 10000
        ) {
          data
          nextPageTimestamp
        }
      }
    }
  }
`;
