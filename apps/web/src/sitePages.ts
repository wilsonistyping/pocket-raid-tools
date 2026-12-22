/** The site's own pages, linked from the footer. They need no report and have fixed paths. */
export const SITE_PAGES = {
  patchNotes: { path: '/patch-notes', label: 'Patch notes' },
  privacy: { path: '/privacy', label: 'Privacy' },
  legal: { path: '/legal', label: 'Legal' },
} as const;

export type SitePage = keyof typeof SITE_PAGES;

export const SITE_PAGE_IDS = Object.keys(SITE_PAGES) as SitePage[];

/** The site page a URL path names, if any. Checked before the path is read as a report code. */
export function sitePageAt(pathname: string): SitePage | undefined {
  return SITE_PAGE_IDS.find((page) => SITE_PAGES[page].path === pathname);
}
