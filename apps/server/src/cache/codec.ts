import { constants, zstdCompressSync, zstdDecompressSync } from 'node:zlib';

/** Below this a row saves little or no disk, so it stays readable text. */
const MIN_COMPRESSED_LENGTH = 1024;

const ZSTD = {
  params: {
    [constants.ZSTD_c_compressionLevel]: 1,
    // Without it, a damaged frame can decode to different, still parseable JSON.
    [constants.ZSTD_c_checksumFlag]: 1,
  },
};

/**
 * A cached response as SQLite stores it: a BLOB holding a zstd frame and then the original byte
 * length, or TEXT for a short one. A build from before compression reads the BLOB as invalid JSON
 * (0x28, the first byte of every frame, is a "("), so after a rollback it refetches the row instead
 * of failing on it.
 */
export function encodeCacheValue(value: string): string | Buffer {
  if (value.length < MIN_COMPRESSED_LENGTH) return value;
  const bytes = Buffer.from(value);
  const length = Buffer.alloc(4);
  length.writeUInt32LE(bytes.length);
  return Buffer.concat([zstdCompressSync(bytes, ZSTD), length]);
}

/** Rows written before compression are TEXT and pass through. Throws on a damaged BLOB. */
export function decodeCacheValue(stored: string | Buffer): string {
  if (typeof stored === 'string') return stored;
  const bytes = zstdDecompressSync(stored.subarray(0, -4));
  // Node returns whatever decoded so far, without an error, when a frame ends early.
  if (bytes.length !== stored.readUInt32LE(stored.length - 4)) throw new Error('Damaged cache row');
  return bytes.toString();
}
