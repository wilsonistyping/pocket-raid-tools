import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, expect, it, vi } from 'vitest';

// CI runs tests before the web build. Give the real static handler its own dist.
const repoRoot = mkdtempSync(join(tmpdir(), 'prt-static-'));
afterAll(() => rmSync(repoRoot, { recursive: true, force: true }));
const dist = join(repoRoot, 'apps/web/dist');
mkdirSync(join(dist, 'assets/folder-12345678.js'), { recursive: true });
writeFileSync(join(dist, 'index.html'), '<main>App</main>');
writeFileSync(join(dist, 'assets/folder-12345678.js/index.html'), '<main>Folder</main>');
const bundles = ['/assets/index-B7nBAF29.js', '/assets/raid-view-D_f-nQ1t.css'] as const;
const otherFiles = [
  '/assets/app.js',
  '/assets/print-min.css',
  '/assets/icon-B7nBAF29.svg',
  '/assets/index-B7nBAF29.js.map',
  '/public-B7nBAF29.js',
];
for (const path of [...bundles, ...otherFiles]) writeFileSync(join(dist, path), path);

vi.doMock('../src/env.js', async (importOriginal) => {
  const config = await importOriginal<typeof import('../src/env.js')>();
  return { ...config, repoRoot, env: { ...config.env, CACHE_DB_PATH: ':memory:', PRT_ACCESS_KEY: '' } };
});
const { app } = await import('../src/index.js');

it.each(bundles)('caches the fingerprinted file %s for a year on GET and HEAD', async (path) => {
  for (const method of ['GET', 'HEAD']) {
    const response = await app.request(path + '?v=2', { method });
    expect(response.status).toBe(200);
    expect(response.headers.get('cache-control')).toBe('public, max-age=31536000, immutable');
    expect(response.headers.get('content-length')).toBe(String(path.length));
    expect(await response.text()).toBe(method === 'HEAD' ? '' : path);
  }
});

it.each(otherFiles)('leaves the public file %s alone', async (path) => {
  const response = await app.request(path);
  expect(response.headers.has('cache-control')).toBe(false);
  expect(await response.text()).toBe(path);
});

it('does not make a POST to a bundle URL cacheable', async () => {
  const response = await app.request(bundles[0], { method: 'POST' });
  expect(response.headers.has('cache-control')).toBe(false);
  await response.arrayBuffer();
});

it.each(['/', '/index.html', '/privacy', '/assets/missing-B7nBAF29.js', '/assets/missing-DBfInQ1t.css'])(
  'leaves Cache-Control unset for app HTML at %s',
  async (path) => {
    const response = await app.request(path);
    expect(response.status).toBe(200);
    expect(response.headers.has('cache-control')).toBe(false);
    expect(await response.text()).toBe('<main>App</main>');
  },
);

it('uses the served file when a directory looks like a bundle', async () => {
  const response = await app.request('/assets/folder-12345678.js');
  expect(response.headers.has('cache-control')).toBe(false);
  expect(await response.text()).toBe('<main>Folder</main>');
});

it.each([['/api/abilities', 200], ['/api/assets/missing-B7nBAF29.js', 404]] as const)(
  'preserves the API response for %s',
  async (path, status) => {
    const response = await app.request(path);
    expect(response.status).toBe(status);
    expect(response.headers.get('content-type')).toContain('application/json');
    expect(response.headers.has('cache-control')).toBe(false);
  },
);
