import { SITE_PAGE_IDS, SITE_PAGES, type SitePage } from '../sitePages.js';

/**
 * Credits for the data and icons, and the site page links. Rendered at the bottom of the scrollable
 * "site" pages (landing, report overview, text pages), not the dense working views. The Warcraft
 * Logs API terms (section 6c) forbid implying their endorsement, so the disclaimer stays beside the
 * credit. The trademark notices are on the Legal page.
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
        , icons and tooltips from{' '}
        <a href="https://www.wowhead.com" target="_blank" rel="noopener noreferrer">
          Wowhead
        </a>
        . Not endorsed by them or Blizzard Entertainment.
      </p>
    </footer>
  );
}
