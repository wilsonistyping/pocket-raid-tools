import { defineConfig } from 'vitest/config';

/**
 * Tests live in `test/`, not `src/`: they are test evidence, and `tsconfig.json` deliberately
 * scopes `include`/`rootDir` to `src` so `pnpm typecheck` covers production source only.
 * Vitest transpiles via esbuild and does not read that `include`, so this arrangement works.
 */
export default defineConfig({
  test: {
    include: ['test/**/*.test.ts'],
    environment: 'node',
    setupFiles: ['./test/setup.ts'],
  },
});
