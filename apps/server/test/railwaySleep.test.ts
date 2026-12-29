import { readFileSync } from 'node:fs';
import { expect, it } from 'vitest';

// Read as text: the config imports `railway/iac`, which only the deploy tool needs.
const config = readFileSync(new URL('../../../.railway/railway.ts', import.meta.url), 'utf8')
  .replace(/^\s*\/\/.*$/gm, '');

it('lets the site sleep when idle, on one replica', () => {
  expect(config.match(/sleepApplication:\s*(\w+)/g)).toEqual(['sleepApplication: true']);
  expect(config).toMatch(/replicas:\s*\{\s*"?\w+"?:\s*1\s*\}/);
});
