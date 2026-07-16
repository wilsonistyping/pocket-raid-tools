/** Report metadata: title, time bounds, actors (id->name/class), and all fights (pulls). */
export const REPORT_QUERY = /* GraphQL */ `
  query Report($code: String!) {
    reportData {
      report(code: $code) {
        code
        title
        startTime
        endTime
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
          }
          abilities {
            gameID
            name
            icon
          }
        }
        fights {
          id
          encounterID
          name
          kill
          fightPercentage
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
 * The DamageTaken *table* for a set of fights — the M3.1 mechanic-discovery query. Unlike the Deaths
 * table (capped, queried per-fight), this aggregates **by victim** (one entry per friendly player,
 * each with a nested `abilities[]` damage-taken breakdown), so the entry count is bounded by the
 * roster (~20-25), not by events: a single all-fights query is complete and cheap. No `hostilityType`
 * (the default subject is the friendlies, i.e. damage *taken* by the raid). `table` is opaque JSON
 * (`{ data: { entries: [...] } }`). Aggregate the nested abilities across entries for the ranked
 * mechanic list (see core `buildDamageMechanics`).
 */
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
