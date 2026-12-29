import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';
import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { brotliCompressSync, constants, gzipSync } from 'node:zlib';

export default defineConfig({
  plugins: [
    react(),
    {
      name: 'precompress-bundles',
      apply: 'build',
      // Compress the final bytes on disk, after Vite has resolved imports and asset URLs.
      writeBundle({ dir }, bundle) {
        if (!dir) return;
        for (const name of Object.keys(bundle)) {
          if (!/^assets\/[\w.-]+-[\w-]{8}\.(?:js|css)$/.test(name)) continue;
          const path = join(dir, name);
          const bytes = readFileSync(path);
          writeFileSync(path + '.br', brotliCompressSync(bytes, {
            params: { [constants.BROTLI_PARAM_QUALITY]: 10 },
          }));
          writeFileSync(path + '.gz', gzipSync(bytes, { level: 9 }));
        }
      },
    },
  ],
  // Read VITE_* vars from the repo-root .env so the server URL is shared.
  envDir: fileURLToPath(new URL('../..', import.meta.url)),
  server: { port: 5173 },
});
