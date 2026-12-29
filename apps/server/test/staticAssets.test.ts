import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { brotliCompressSync, brotliDecompressSync, gzipSync, gunzipSync } from 'node:zlib';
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
for (const path of bundles) {
  writeFileSync(join(dist, path + '.br'), brotliCompressSync(path));
  writeFileSync(join(dist, path + '.gz'), gzipSync(path));
}
const gzipOnly = '/assets/legacy-12345678.js';
writeFileSync(join(dist, gzipOnly), gzipOnly);
writeFileSync(join(dist, gzipOnly + '.gz'), gzipSync(gzipOnly));
writeFileSync(join(dist, 'assets/missing-B7nBAF29.js.br'), brotliCompressSync('orphan'));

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
    expect(response.headers.get('vary')).toContain('Accept-Encoding');
    expect(response.headers.has('content-encoding')).toBe(false);
    expect(response.headers.get('content-length')).toBe(String(path.length));
    expect(await response.text()).toBe(method === 'HEAD' ? '' : path);
  }
});

it.each([
  ['gzip, br', 'br'],
  ['BR;q=0.2, gzip;q=0.7', 'gzip'],
  ['br;q=0, *;q=0.5', 'gzip'],
  ['gzip;q=0, br;q=0', null],
  ['gzip;q=0.3, identity;q=0.9', null],
  ['*;q=0, identity', null],
  ['deflate', null],
] as const)('negotiates %s for both bundles on GET and HEAD', async (accept, encoding) => {
  for (const path of bundles) {
    const headers = { 'Accept-Encoding': accept };
    const get = await app.request(path, { headers });
    const head = await app.request(path, { method: 'HEAD', headers });
    const bytes = Buffer.from(await get.arrayBuffer());
    for (const response of [get, head]) {
      expect(response.status).toBe(200);
      expect(response.headers.get('content-encoding')).toBe(encoding);
      expect(response.headers.get('content-length')).toBe(String(bytes.length));
      expect(response.headers.get('content-type')).toContain(path.endsWith('.js') ? 'text/javascript' : 'text/css');
      expect(response.headers.get('cache-control')).toBe('public, max-age=31536000, immutable');
      expect(response.headers.get('vary')).toContain('Accept-Encoding');
      expect(response.headers.get('vary')).toContain('Origin');
    }
    expect(await head.text()).toBe('');
    const decoded = encoding === 'br' ? brotliDecompressSync(bytes) : encoding === 'gzip' ? gunzipSync(bytes) : bytes;
    expect(decoded.toString()).toBe(path);
  }
});

it.each([
  ['br, gzip;q=0.5', 200, 'gzip'],
  ['br', 200, null],
  ['br, identity;q=0', 406, null],
  ['*;q=0', 406, null],
] as const)('respects %s when the Brotli file is missing', async (accept, status, encoding) => {
  const response = await app.request(gzipOnly, { headers: { 'Accept-Encoding': accept } });
  expect(response.status).toBe(status);
  expect(response.headers.get('content-encoding')).toBe(encoding);
  expect(response.headers.get('vary')).toContain('Accept-Encoding');
  const bytes = Buffer.from(await response.arrayBuffer());
  if (status === 406) {
    expect(response.headers.has('cache-control')).toBe(false);
    expect(bytes.length).toBe(0);
  } else {
    expect((encoding ? gunzipSync(bytes) : bytes).toString()).toBe(gzipOnly);
  }
});

it.each(['br', 'gzip', 'identity'])('ranges address the %s representation', async (accept) => {
  const headers = { 'Accept-Encoding': accept };
  const full = await app.request(bundles[0], { headers });
  const bytes = Buffer.from(await full.arrayBuffer());
  for (const [range, start, end] of [['0-0', 0, 0], ['3-8', 3, 8], ['-4', bytes.length - 4, bytes.length - 1]] as const) {
    const part = await app.request(bundles[0], { headers: { ...headers, Range: 'bytes=' + range } });
    expect(part.status).toBe(206);
    expect(part.headers.get('content-encoding')).toBe(full.headers.get('content-encoding'));
    expect(part.headers.get('content-range')).toBe(`bytes ${start}-${end}/${bytes.length}`);
    expect(part.headers.get('content-length')).toBe(String(end - start + 1));
    expect(Buffer.from(await part.arrayBuffer())).toEqual(bytes.subarray(start, end + 1));
  }
  const pastEnd = await app.request(bundles[0], { headers: { ...headers, Range: `bytes=${bytes.length}-` } });
  expect(pastEnd.status).toBe(416);
  expect(pastEnd.headers.get('content-range')).toBe(`bytes */${bytes.length}`);
  expect(pastEnd.headers.has('cache-control')).toBe(false);
});

it.each(otherFiles)('leaves the public file %s alone', async (path) => {
  const response = await app.request(path, { headers: { 'Accept-Encoding': 'br, gzip' } });
  expect(response.headers.has('content-encoding')).toBe(false);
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
    const response = await app.request(path, { headers: { 'Accept-Encoding': 'br, gzip' } });
    expect(response.status).toBe(200);
    expect(response.headers.has('content-encoding')).toBe(false);
    expect(response.headers.get('vary')).not.toContain('Accept-Encoding');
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
