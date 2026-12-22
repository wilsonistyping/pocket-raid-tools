import type { ReactNode } from 'react';
import { SITE_PAGES, type SitePage } from '../sitePages.js';
import { SiteFooter } from './SiteFooter.js';

export interface TextPageProps {
  page: SitePage;
  /** Leave the page (back to the report overview when one is open, else the landing page). */
  onBack: () => void;
  onSitePage: (page: SitePage) => void;
  children: ReactNode;
}

/** The shell of a page that is only text: the landing page's grayscale chrome, one column. */
export function TextPage({ page, onBack, onSitePage, children }: TextPageProps) {
  return (
    <div className="text-page">
      <div className="text-page-inner">
        <div className="text-page-head">
          <button type="button" className="text-page-back" onClick={onBack}>
            ‹ Back
          </button>
          <h1 className="text-page-title">{SITE_PAGES[page].label}</h1>
        </div>
        {children}
        <SiteFooter current={page} onSitePage={onSitePage} />
      </div>
    </div>
  );
}
