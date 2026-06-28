/** Report metadata: title, time bounds, actors (id->name/class), and all fights (pulls). */
export const REPORT_QUERY = /* GraphQL */ `
  query Report($code: String!) {
    reportData {
      report(code: $code) {
        code
        title
        startTime
        endTime
        masterData {
          actors {
            id
            name
            type
            subType
            petOwner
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
        }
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
 * Events filtered to a single target actor with an explicit hostility type — for M2 death
 * detail. DamageTaken on a friendly needs `hostilityType: Enemies` (the *source* is the boss);
 * Buffs on a friendly use `Friendlies`. (verified against the live API.)
 */
export const TARGET_EVENTS_QUERY = /* GraphQL */ `
  query TargetEvents(
    $code: String!
    $start: Float!
    $end: Float!
    $fightIDs: [Int]!
    $dataType: EventDataType!
    $hostility: HostilityType!
    $targetID: Int!
  ) {
    reportData {
      report(code: $code) {
        events(
          dataType: $dataType
          hostilityType: $hostility
          startTime: $start
          endTime: $end
          fightIDs: $fightIDs
          targetID: $targetID
          limit: 10000
        ) {
          data
          nextPageTimestamp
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
