/** Report metadata: title, time bounds, actors (for id->name/class), and all fights (pulls). */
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
        }
      }
    }
  }
`;

/**
 * Cast events for a single fight, server-side filtered to a set of ability IDs.
 * `events.data` is opaque JSON; `nextPageTimestamp` drives pagination.
 */
export const EVENTS_QUERY = /* GraphQL */ `
  query CastEvents(
    $code: String!
    $start: Float!
    $end: Float!
    $fightID: Int!
    $filter: String
  ) {
    reportData {
      report(code: $code) {
        events(
          dataType: Casts
          hostilityType: Friendlies
          startTime: $start
          endTime: $end
          fightIDs: [$fightID]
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
