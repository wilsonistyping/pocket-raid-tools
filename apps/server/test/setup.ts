import { vi } from 'vitest';

// db.ts opens SQLite and runs migrations on import, even through a fixture helper.
// Each isolated test file gets a real database without touching the developer's cache.
vi.mock('../src/env.js', async (importOriginal) => {
  const config = await importOriginal<typeof import('../src/env.js')>();
  return { ...config, env: { ...config.env, CACHE_DB_PATH: ':memory:' } };
});
