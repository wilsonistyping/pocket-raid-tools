import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { expect, it } from 'vitest';

/**
 * Wowhead's terms (corp.fanbyte.com/legal/terms, section 8) bar fetching their content with a
 * server and storing or republishing it. The browser shows it through their tooltip script.
 */
it('never contacts Wowhead from the server', () => {
  const src = join(import.meta.dirname, '../src');
  const offenders = (readdirSync(src, { recursive: true }) as string[])
    .filter((file) => file.endsWith('.ts'))
    .filter((file) => /wowhead\.com|zamimg\.com/i.test(readFileSync(join(src, file), 'utf8')));
  expect(offenders).toEqual([]);
});
