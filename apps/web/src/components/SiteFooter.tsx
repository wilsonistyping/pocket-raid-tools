/**
 * Attribution / legal footer (WCL API terms require crediting Warcraft Logs; Wowhead credit for
 * their icon CDN; Blizzard boilerplate per the Fan Content Policy). Rendered at the bottom of the
 * scrollable "site" pages (landing, report overview), not the dense working views.
 */
export interface SiteFooterProps {
  /**
   * Opens the in-app patch history. Omitted on the patch-notes page itself (no link to where you
   * already are). The anchor keeps a real href so the page is a shareable, right-clickable URL.
   */
  onPatchNotes?: () => void;
}

export const PATCH_NOTES_PATH = '/patch-notes';

export function SiteFooter({ onPatchNotes }: SiteFooterProps) {
  return (
    <footer className="site-footer">
      {onPatchNotes && (
        <p className="site-footer-links">
          <a
            href={PATCH_NOTES_PATH}
            onClick={(e) => {
              // Plain left click stays in the app; modified clicks keep their native new-tab meaning.
              if (e.defaultPrevented || e.button !== 0 || e.metaKey || e.ctrlKey || e.shiftKey || e.altKey) return;
              e.preventDefault();
              onPatchNotes();
            }}
          >
            Patch notes
          </a>
        </p>
      )}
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
