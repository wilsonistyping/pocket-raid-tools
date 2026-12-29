import { brotliDecompressSync, gunzipSync } from 'node:zlib';
import { expect, it, vi } from 'vitest';
import { allAbilities, upsertAbility } from '../src/cache/db.js';
import { app } from '../src/index.js';

vi.mock('../src/env.js', async (importOriginal) => {
  const config = await importOriginal<typeof import('../src/env.js')>();
  return { ...config, env: { ...config.env, CACHE_DB_PATH: ':memory:', PRT_ACCESS_KEY: 'test' } };
});

const path = '/api/abilities';
const headers = { 'x-prt-key': 'test', Origin: 'http://localhost:5173' };
const custom = { id: -1, name: 'Custom ability', category: 'custom' } as const;
upsertAbility(custom);

it.each([
  ['gzip, br', 'br'],
  ['br;q=0, gzip', 'gzip'],
  ['identity', null],
  ['br;q=0, gzip;q=0', null],
] as const)('serves the complete database catalog for %s', async (accept, encoding) => {
  const response = await app.request(path, { headers: { ...headers, 'Accept-Encoding': accept } });
  expect(response.status).toBe(200);
  expect(response.headers.get('content-type')).toContain('application/json');
  expect(response.headers.get('content-encoding')).toBe(encoding);
  const vary = response.headers.get('vary')?.toLowerCase().split(/, */);
  expect(vary).toEqual(expect.arrayContaining(['origin', 'accept-encoding']));
  expect(response.headers.has('cache-control')).toBe(false);
  if (encoding) expect(response.headers.has('content-length')).toBe(false);
  const bytes = Buffer.from(await response.arrayBuffer());
  const data = encoding === 'br' ? brotliDecompressSync(bytes) : encoding === 'gzip' ? gunzipSync(bytes) : bytes;
  const json = data.toString();
  expect(json).toBe(JSON.stringify(allAbilities()));
  expect(JSON.parse(json)).toContainEqual(custom);
});

it('leaves HEAD unencoded and empty', async () => {
  const response = await app.request(path, { method: 'HEAD', headers: { ...headers, 'Accept-Encoding': 'br' } });
  expect(response.status).toBe(200);
  expect(response.headers.has('content-encoding')).toBe(false);
  expect(await response.text()).toBe('');
});

it.each(['br', '*;q=0'])('checks access before negotiating %s', async (accept) => {
  const denied = await app.request(path, { headers: { 'Accept-Encoding': accept } });
  expect(denied.status).toBe(401);
  expect(denied.headers.has('content-encoding')).toBe(false);
  expect(await denied.json()).toEqual({ error: 'access key required' });
});

it('returns 406 when the client excludes every encoding', async () => {
  const response = await app.request(path, { headers: { ...headers, 'Accept-Encoding': '*;q=0' } });
  expect(response.status).toBe(406);
  expect(response.headers.has('content-encoding')).toBe(false);
  expect(await response.text()).toBe('');
});
