import { defineConfig } from 'vitest/config';
import react from '@vitejs/plugin-react';

/** Web tests run in jsdom (component + routing state machines), separate from the Vite build. */
export default defineConfig({
  plugins: [react()],
  test: {
    include: ['test/**/*.test.ts', 'test/**/*.test.tsx'],
    environment: 'jsdom',
    globals: true,
    setupFiles: ['./test/setup.ts'],
  },
});
