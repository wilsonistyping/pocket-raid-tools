// @vitest-environment node

import { readFileSync, readdirSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';

/**
 * DESIGN.md §3 and §7: no eyebrows, no tracking. Uppercase labels and letter-spacing are
 * disallowed in the web app; hierarchy comes from size, weight and shade only. This lint keeps
 * both from coming back through the stylesheet or inline styles.
 */
const SRC = join(__dirname, '..', 'src');

function walk(dir: string, out: string[] = []): string[] {
  for (const name of readdirSync(dir)) {
    const p = join(dir, name);
    if (statSync(p).isDirectory()) walk(p, out);
    else if (/\.(css|tsx?)$/.test(name)) out.push(p);
  }
  return out;
}

describe('typography lint (DESIGN.md: no eyebrows, no tracking)', () => {
  const files = walk(SRC);

  it('no text-transform: uppercase in apps/web/src', () => {
    const hits = files.filter((f) => /text-transform:\s*uppercase|textTransform:\s*['"]uppercase/.test(readFileSync(f, 'utf8')));
    expect(hits).toEqual([]);
  });

  it('no letter-spacing in apps/web/src', () => {
    const hits = files.filter((f) => /letter-spacing\s*:|letterSpacing\s*:/.test(readFileSync(f, 'utf8')));
    expect(hits).toEqual([]);
  });
});
