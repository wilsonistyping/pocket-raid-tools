import { MAX_RECENTS } from '../history.js';
import { TextPage, type TextPageProps } from './TextPage.js';

const ISSUES_URL = 'https://github.com/wilsonistyping/pocket-raid-tools/issues';

/**
 * The privacy policy the Warcraft Logs API terms require (section 3d). Every line describes what
 * the code does today, so a change to any of these must change this page and its date:
 * browser storage (history.ts), hosts the browser loads from (index.html, wow.ts), IP retention
 * (server rateLimit.ts), the hosting provider, stored-report lifetime (MAX_UNUSED_DAYS and the
 * size cap in server cache/db.ts) and the recheck window (REPORT_ACCESS_MS in server reportAccess.ts).
 */
export function PrivacyView(props: Omit<TextPageProps, 'page' | 'children'>) {
  return (
    <TextPage page="privacy" {...props}>
      <p className="privacy-updated">
        Updated <time dateTime="2026-12-29">2026-12-29</time>
      </p>
      <section>
        <h2 className="text-page-heading">Your information</h2>
        <ul className="text-page-list">
          <li>
            Our server holds your IP address in memory for up to 11 minutes to limit how many requests one connection
            can make.
          </li>
          <li>
            Your browser remembers the last {MAX_RECENTS} reports you opened and the guilds you’ve seen. The list is
            stored only there. Clear this site’s data to delete it.
          </li>
          <li>There are no accounts, cookies, analytics or ads.</li>
        </ul>
      </section>
      <section>
        <h2 className="text-page-heading">Who else receives it</h2>
        <ul className="text-page-list">
          <li>
            Warcraft Logs (RPGLogs, LLC) receives the report codes and guild names you look up, sent by our server
            without your IP address. Boss images load directly from them, so they also see your IP address and browser
            type.
          </li>
          <li>
            Wowhead sees your IP address, your browser type and the spells and items you look at, because icons and
            tooltips load directly from it.
          </li>
          <li>
            Railway hosts this site. It logs your IP address and browser type with each request and deletes those logs
            within 30 days.
          </li>
          <li>We don’t sell your information or share it with anyone else.</li>
        </ul>
      </section>
      <section>
        <h2 className="text-page-heading">Raid reports</h2>
        <ul className="text-page-list">
          <li>Reports come from the Warcraft Logs public API and include character, realm and guild names.</li>
          <li>We delete our copy of a report after 45 days without anyone opening it, or sooner if we run out of space.</li>
          <li>
            To take a report down, make it private or delete it on Warcraft Logs. It stops loading here within about 10
            minutes.
          </li>
        </ul>
      </section>
      <section>
        <h2 className="text-page-heading">Contact</h2>
        <p className="text-page-text">
          <a href={ISSUES_URL} target="_blank" rel="noopener noreferrer">
            Open an issue on GitHub
          </a>
          . Issues are public.
        </p>
      </section>
    </TextPage>
  );
}
