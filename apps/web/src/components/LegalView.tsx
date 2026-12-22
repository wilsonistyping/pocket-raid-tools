import { TextPage, type TextPageProps } from './TextPage.js';

/**
 * The full notices the footer is too small for. The second paragraph is the World of Warcraft
 * entry on Blizzard's copyright notices page, word for word, which their Legal FAQ asks sites
 * about their games to show.
 */
export function LegalView(props: Omit<TextPageProps, 'page' | 'children'>) {
  return (
    <TextPage page="legal" {...props}>
      <p className="text-page-text">
        Pocket Raid Tools is a fan project. It is not affiliated with, sponsored by or endorsed by Blizzard
        Entertainment, Warcraft Logs (RPGLogs, LLC) or Wowhead. All game images are copyright Blizzard Entertainment.
      </p>
      <p className="text-page-text">
        World of Warcraft® ©2004 Blizzard Entertainment, Inc. All rights reserved. World of Warcraft, Warcraft and
        Blizzard Entertainment are trademarks or registered trademarks of Blizzard Entertainment, Inc. in the U.S.
        and/or other countries.
      </p>
    </TextPage>
  );
}
