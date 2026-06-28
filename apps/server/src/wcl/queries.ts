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
