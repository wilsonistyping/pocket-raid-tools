import { mkdirSync, mkdtempSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { brotliCompressSync, brotliDecompressSync, gzipSync, gunzipSync } from 'node:zlib';
import { afterAll, expect, it, vi } from 'vitest';
import { LANDING_SPLASH_PHONE_URL, LANDING_SPLASH_URL } from '@raid/core';

// CI runs tests before the web build. Give the real static handler its own dist.
const repoRoot = mkdtempSync(join(tmpdir(), 'prt-static-'));
afterAll(() => rmSync(repoRoot, { recursive: true, force: true }));
const dist = join(repoRoot, 'apps/web/dist');
mkdirSync(join(dist, 'assets/folder-12345678.js'), { recursive: true });
writeFileSync(join(dist, 'index.html'), '<main>App</main>');
writeFileSync(join(dist, 'assets/folder-12345678.js/index.html'), '<main>Folder</main>');
const bundles = ['/assets/index-B7nBAF29.js', '/assets/raid-view-D_f-nQ1t.css'] as const;
const otherFiles = [
  '/other.jpg',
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

const splashes = [[LANDING_SPLASH_URL, 'image/jpeg'], [LANDING_SPLASH_PHONE_URL, 'image/avif']] as const;

it.each(splashes)('revalidates %s on GET and HEAD without resending its bytes', async (url, type) => {
  const splash = join(dist, url);
  writeFileSync(splash, 'artwork');
  const first = await app.request(url);
  expect(first.status).toBe(200);
  expect(first.headers.get('content-type')).toBe(type);
  expect(first.headers.get('cache-control')).toBe('no-cache');
  expect(await first.text()).toBe('artwork');
  const etag = first.headers.get('etag')!;
  expect(etag).toMatch(/^".+"$/);

  for (const method of ['GET', 'HEAD']) {
    for (const match of [etag, `"other", W/${etag}`, '*']) {
      const response = await app.request(url, { method, headers: { 'If-None-Match': match } });
      expect(response.status).toBe(304);
      expect(response.headers.get('etag')).toBe(etag);
      expect(response.headers.get('content-type')).toBe(type);
      expect(response.headers.get('cache-control')).toBe('no-cache');
      expect(response.body).toBeNull();
    }
  }
});

it.each(splashes)('keeps byte ranges and POST requests for %s on the existing static path', async (url) => {
  const splash = join(dist, url);
  writeFileSync(splash, 'artwork');
  const part = await app.request(url, { headers: { Range: 'bytes=1-3' } });
  expect(part.status).toBe(206);
  expect(part.headers.get('content-range')).toBe('bytes 1-3/7');
  expect(part.headers.has('etag')).toBe(false);
  expect(await part.text()).toBe('rtw');

  const post = await app.request(url, { method: 'POST', headers: { 'If-None-Match': '*' } });
  expect(post.headers.has('etag')).toBe(false);
  expect(post.headers.has('cache-control')).toBe(false);
  expect(post.status).not.toBe(304);
  await post.arrayBuffer();
});

it.each(splashes)('sends new bytes after a same-size replacement of %s and leaves missing art to the SPA', async (url) => {
  const splash = join(dist, url);
  writeFileSync(splash, 'first');
  const first = await app.request(url, { method: 'HEAD' });
  const etag = first.headers.get('etag')!;
  expect(etag).toBeTruthy();
  expect(first.headers.get('content-length')).toBe('5');

  const replacement = join(dist, 'replacement.jpg');
  writeFileSync(replacement, 'other');
  renameSync(replacement, splash);
  const changed = await app.request(url, { headers: { 'If-None-Match': etag } });
  expect(changed.status).toBe(200);
  expect(changed.headers.get('etag')).toBeTruthy();
  expect(changed.headers.get('etag')).not.toBe(etag);
  expect(await changed.text()).toBe('other');

  rmSync(splash);
  const missing = await app.request(url, { headers: { 'If-None-Match': '*' } });
  expect(missing.status).toBe(200);
  expect(missing.headers.has('cache-control')).toBe(false);
  expect(missing.headers.has('etag')).toBe(false);
  expect(await missing.text()).toBe('<main>App</main>');
});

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
