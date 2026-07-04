/**
 * Attribution / legal footer (WCL API terms require crediting Warcraft Logs; Wowhead credit for
 * their icon CDN; Blizzard boilerplate per the Fan Content Policy). Rendered at the bottom of the
 * scrollable "site" pages (landing, report overview), not the dense working views.
 */
export function SiteFooter() {
  return (
    <footer className="site-footer">
      <p>
        Data from{' '}
        <a href="https://www.warcraftlogs.com" target="_blank" rel="noopener noreferrer">
          Warcraft Logs
        </a>
        . Icons courtesy of{' '}
        <a href="https://www.wowhead.com" target="_blank" rel="noopener noreferrer">
          Wowhead
        </a>
        . All game images copyright Blizzard Entertainment. World of Warcraft and Blizzard
        Entertainment are trademarks or registered trademarks of Blizzard Entertainment, Inc. in
        the U.S. and/or other countries. Pocket Raid Timelines is a fan project, not affiliated
        with or endorsed by Blizzard Entertainment.
      </p>
    </footer>
  );
}
