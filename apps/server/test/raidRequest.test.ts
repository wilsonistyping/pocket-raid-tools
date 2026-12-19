import { describe, it, expect, vi } from 'vitest';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

process.env.CACHE_DB_PATH = join(mkdtempSync(join(tmpdir(), 'prt-raid-abort-')), 'cache.sqlite');
const { request } = vi.hoisted(() => ({ request: vi.fn() }));
vi.mock('graphql-request', () => ({ GraphQLClient: class { request = request; } }));
vi.mock('../src/wcl/auth.js', () => ({ getAccessToken: async () => 'test', verifyAuth: vi.fn() }));
const { app } = await import('../src/index.js');

describe('leaving raid analysis', () => {
  it.each(['deaths', 'deaths/37%3A138%3A168260', 'damage-taken/mechanics', 'damage-taken?abilities=1254076'])(
    'abandons %s before a second WCL query can start',
    async (tail) => {
      const controller = new AbortController();
      request.mockClear();
      request.mockImplementationOnce(async () => {
        controller.abort();
        return { reportData: { report: null } };
      });
      const path = 'http://localhost/api/reports/QxhvCpGFWrPL64Rg/encounters/3429/';
      const response = await app.request(new Request(path + tail, { signal: controller.signal }));
      expect(response.status).toBe(499);
      expect(request).toHaveBeenCalledTimes(1);
      // A shared flight finishes and may write to the cache even after its caller disconnects.
      (await import('../src/cache/db.js')).clearCache();
    },
  );
});
