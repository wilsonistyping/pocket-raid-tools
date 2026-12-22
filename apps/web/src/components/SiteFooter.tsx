import { SITE_PAGE_IDS, SITE_PAGES, type SitePage } from '../sitePages.js';

/**
 * Attribution / legal footer (WCL API terms require crediting Warcraft Logs; Wowhead credit for
 * their icon CDN; Blizzard boilerplate per the Fan Content Policy). Rendered at the bottom of the
 * scrollable "site" pages (landing, report overview), not the dense working views.
 */
export interface SiteFooterProps {
  /** Opens a site page. The anchors keep a real href, so each page is a shareable URL. */
  onSitePage: (page: SitePage) => void;
  /** The page this footer sits on, left out of the links. */
  current?: SitePage;
}

export function SiteFooter({ onSitePage, current }: SiteFooterProps) {
  return (
    <footer className="site-footer">
      <p className="site-footer-links">
        {SITE_PAGE_IDS.filter((page) => page !== current).map((page) => (
          <a
            key={page}
            href={SITE_PAGES[page].path}
            onClick={(e) => {
              // Plain left click stays in the app; modified clicks keep their native new-tab meaning.
              if (e.defaultPrevented || e.button !== 0 || e.metaKey || e.ctrlKey || e.shiftKey || e.altKey) return;
              e.preventDefault();
              onSitePage(page);
            }}
          >
            {SITE_PAGES[page].label}
          </a>
        ))}
      </p>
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
        the U.S. and/or other countries. Pocket Raid Tools is a fan project, not affiliated
        with or endorsed by Blizzard Entertainment.
      </p>
    </footer>
  );
}
