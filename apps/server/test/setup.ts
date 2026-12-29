import { afterAll, vi } from 'vitest';

// VM test files have separate globals but share the worker's process.env.
const initialEnv = { ...process.env };
afterAll(() => {
  for (const key of Object.keys(process.env)) {
    if (!Object.hasOwn(initialEnv, key)) delete process.env[key];
  }
  for (const [key, value] of Object.entries(initialEnv)) {
    if (process.env[key] !== value) process.env[key] = value;
  }
});

// db.ts opens SQLite and runs migrations on import, even through a fixture helper.
// Each isolated test file gets a real database without touching the developer's cache.
vi.mock('../src/env.js', async (importOriginal) => {
  const config = await importOriginal<typeof import('../src/env.js')>();
  return { ...config, env: { ...config.env, CACHE_DB_PATH: ':memory:' } };
});
