import { Duplex } from 'node:stream';
import { constants, createBrotliCompress, createGzip } from 'node:zlib';
import type { MiddlewareHandler } from 'hono';
import { parseAccept } from 'hono/utils/accept';

// Honor explicit exclusions even alongside a wildcard. Prefer Brotli on ties, with
// uncompressed JSON as the fallback unless the client explicitly rules it out.
export function negotiate(header: string) {
  const accepted = parseAccept(header.toLowerCase());
  const quality = (name: string) => accepted.find((entry) => entry.type === name)?.q;
  const wildcard = quality('*');
  const br = quality('br') ?? wildcard ?? 0;
  const gzip = quality('gzip') ?? wildcard ?? 0;
  const identity = quality('identity') ?? (wildcard === 0 ? 0 : undefined);
  if (br > 0 && br >= gzip && br >= (identity ?? 0)) return 'br';
  if (gzip > 0 && gzip >= (identity ?? 0)) return 'gzip';
  return identity === 0 ? null : 'identity';
}

const compress = ({ br, gzip }: { br: number; gzip?: number }): MiddlewareHandler => async (c, next) => {
  c.header('Vary', 'Accept-Encoding', { append: true });
  const encoding = negotiate(c.req.header('Accept-Encoding') ?? '');
  if (!encoding) return c.body(null, 406);

  await next();
  const response = c.res;
  if (encoding === 'identity' || c.req.method === 'HEAD' || !response.ok ||
      !response.body || response.headers.has('Content-Encoding')) return;

  // Hono writes one chunk per NDJSON frame. Flush the compressor at that boundary so a
  // small preview never has to wait for the second frame to fill the compression buffer.
  const streaming = response.headers.get('Content-Type')?.startsWith('application/x-ndjson');
  const compressor = encoding === 'br'
    ? createBrotliCompress({
        params: { [constants.BROTLI_PARAM_QUALITY]: br },
        flush: streaming ? constants.BROTLI_OPERATION_FLUSH : undefined,
      })
    : createGzip({ level: gzip, flush: streaming ? constants.Z_SYNC_FLUSH : undefined });
  c.res = new Response(response.body.pipeThrough(Duplex.toWeb(compressor)), response);
  c.res.headers.delete('Content-Length');
  c.res.headers.set('Content-Encoding', encoding);
};

export const compressTimeline = compress({ br: 5 });
// Large death lists and damage timelines repeat enough fields to compress well at low CPU cost.
export const compressAnalysis = compress({ br: 1, gzip: 2 });
