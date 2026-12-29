import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { expect, it } from 'vitest';

it('keeps shared project instructions in sync for Claude Code and Codex', () => {
  const guide = (name: string) =>
    readFileSync(join(import.meta.dirname, '../../..', name), 'utf8').replaceAll('\r\n', '\n');
  expect(guide('CLAUDE.md'), 'Apply the same project rules in AGENTS.md and CLAUDE.md').toBe(guide('AGENTS.md'));
});
