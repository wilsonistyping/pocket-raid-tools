import { defineConfig } from 'vitest/config';
import react from '@vitejs/plugin-react';

/** Web tests run in jsdom (component + routing state machines), separate from the Vite build. */
export default defineConfig({
  plugins: [react()],
  test: {
    // pnpm test runs both packages at once. Leave half the CPUs for the other pool.
    maxWorkers: '50%',
    include: ['test/**/*.test.ts', 'test/**/*.test.tsx'],
    environment: 'jsdom',
    globals: true,
    setupFiles: ['./test/setup.ts'],
  },
});
