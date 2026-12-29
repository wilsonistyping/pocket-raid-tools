import { createReadStream, statSync } from 'node:fs';
import { join } from 'node:path';
import { Readable } from 'node:stream';
import type { MiddlewareHandler } from 'hono';
import { parseAccept } from 'hono/utils/accept';
import { getMimeType } from 'hono/utils/mime';

// Hono's precompressed option only matches bare tokens. Prefer Brotli on ties and
// try the next acceptable representation if the build lacks a sidecar.
function negotiate(path: string, size: number, header: string) {
  const accepted = parseAccept(header.toLowerCase());
  const quality = (name: string) => accepted.find((entry) => entry.type === name)?.q;
  const wildcard = quality('*');
  const identity = quality('identity') ?? (wildcard === 0 ? 0 : undefined);
  const variants = [
    { encoding: 'br', path: path + '.br', q: quality('br') ?? wildcard ?? 0 },
    { encoding: 'gzip', path: path + '.gz', q: quality('gzip') ?? wildcard ?? 0 },
  ];
  for (const variant of variants.sort((a, b) => b.q - a.q)) {
    if (variant.q === 0 || variant.q < (identity ?? 0)) continue;
    const stats = statSync(variant.path, { throwIfNoEntry: false });
    if (stats?.isFile()) return { ...variant, size: stats.size };
  }
  return identity === 0 ? null : { path, size, encoding: null };
}

// A single byte range addresses the selected representation, including its encoding.
// Ignore unsupported units and multipart ranges and send the full response instead.
function byteRange(header: string, size: number) {
  const match = /^bytes=(\d*)-(\d*)$/i.exec(header.trim());
  if (!match || (!match[1] && !match[2])) return;
  const [, first, last] = match;
  const start = first ? Number(first) : Math.max(0, size - Number(last));
  const end = first && last ? Math.min(Number(last), size - 1) : size - 1;
  return { start, end };
}

export function serveBundles(assetsDir: string): MiddlewareHandler {
  return async (c, next) => {
    const name = c.req.param('file');
    if (!name || !/^[\w.-]+-[\w-]{8}\.(?:js|css)$/.test(name)) return next();
    const path = join(assetsDir, name);
    // A missing bundle, directory or orphaned sidecar must still reach the normal fallback.
    const original = statSync(path, { throwIfNoEntry: false });
    if (!original?.isFile()) return next();

    c.header('Vary', 'Accept-Encoding', { append: true });
    const file = negotiate(path, original.size, c.req.header('Accept-Encoding') ?? '');
    if (!file) return c.body(null, 406);

    const range = c.req.method === 'GET' && !c.req.header('If-Range')
      ? byteRange(c.req.header('Range') ?? '', file.size) : undefined;
    if (range && range.start > range.end) {
      c.header('Content-Range', `bytes */${file.size}`);
      return c.body(null, 416);
    }
    c.header('Cache-Control', 'public, max-age=31536000, immutable');
    c.header('Content-Type', getMimeType(name));
    c.header('Accept-Ranges', 'bytes');
    if (file.encoding) c.header('Content-Encoding', file.encoding);
    if (range) c.header('Content-Range', `bytes ${range.start}-${range.end}/${file.size}`);
    c.header('Content-Length', String(range ? range.end - range.start + 1 : file.size));
    if (c.req.method === 'HEAD') return c.body(null);
    return c.body(Readable.toWeb(createReadStream(file.path, range)), range ? 206 : 200);
  };
}
