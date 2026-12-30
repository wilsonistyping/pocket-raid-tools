import { afterAll, afterEach, vi } from 'vitest';

// VM test files have separate globals but share the worker's process.env.
const initialEnv = { ...process.env };
// Set these before dotenv runs so a developer's local credentials never reach a test.
Object.assign(process.env, { WCL_CLIENT_ID: '', WCL_CLIENT_SECRET: '', PRT_ACCESS_KEY: '' });

const originalFetch = globalThis.fetch;
const blocked = new Set<string>();
globalThis.fetch = async (input, init) => {
  const host = new URL(input instanceof Request ? input.url : input).hostname;
  // A test may run its own server.
  if (host === '127.0.0.1' || host === 'localhost') return originalFetch(input, init);
  blocked.add(host);
  throw new Error('Unmocked request to ' + host);
};

// A handler can catch the network error and still return a response the test accepts.
afterEach(() => {
  if (!blocked.size) return;
  const hosts = [...blocked].join(', ');
  blocked.clear();
  throw new Error('Unmocked requests to ' + hosts);
});

afterAll(() => {
  globalThis.fetch = originalFetch;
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
