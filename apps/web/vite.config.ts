import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';
import { fileURLToPath } from 'node:url';

export default defineConfig({
  plugins: [react()],
  // Read VITE_* vars from the repo-root .env so the server URL is shared.
  envDir: fileURLToPath(new URL('../..', import.meta.url)),
  server: { port: 5173 },
});
