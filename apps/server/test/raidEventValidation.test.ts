import { beforeEach, describe, expect, it, vi } from 'vitest';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import casts from './fixtures/wcl/casts-fight-scoped.json';
import report from './fixtures/wcl/report-query.json';

// Exercise real SQLite and wclRequest. Only replace the network edge.
process.env.CACHE_DB_PATH = join(mkdtempSync(join(tmpdir(), 'prt-raid-events-')), 'test.sqlite');
const request = vi.hoisted(() => vi.fn());
vi.mock('graphql-request', () => ({ GraphQLClient: class { request = request; } }));
vi.mock('../src/wcl/auth.js', () => ({ getAccessToken: async () => 'test' }));
const { clearCache } = await import('../src/cache/db.js');
const { fetchEvents } = await import('../src/services/cooldowns.js');

const cast = casts[0]!;
const page = (data: unknown[], nextPageTimestamp: number | null = null) =>
  ({ reportData: { report: { events: { data, nextPageTimestamp } } } });

beforeEach(() => {
  clearCache();
  request.mockReset();
});

describe('raid page limit', () => {
  const start = cast.timestamp - 199;
  const read = (fresh = false, strict = true) =>
    fetchEvents(report.code, [cast.fight], start, cast.timestamp + 1, 'Casts', null, fresh, { strict });
  function paginate(continues: boolean) {
    request.mockImplementation(async (_, { start }) =>
      start === cast.timestamp && !continues ? page([cast]) : page([], start + 1));
  }

  it('retries just the last page if it still had a cursor', async () => {
    paginate(true);
    await expect(read()).rejects.toThrow(/more than 200 event pages/);
    expect(request).toHaveBeenCalledTimes(200);
    request.mockClear();
    paginate(false);
    expect(await read()).toEqual([cast]);
    expect(request).toHaveBeenCalledTimes(1);
    expect(request.mock.calls[0]![1].start).toBe(cast.timestamp);
  });

  it('preserves a terminal page on failed refresh and repairs one cached by a lenient reader', async () => {
    paginate(false);
    expect(await read()).toEqual([cast]);
    paginate(true);
    await expect(read(true)).rejects.toThrow(/more than 200 event pages/);
    request.mockClear();
    expect(await read()).toEqual([cast]);
    expect(request).not.toHaveBeenCalled();

    expect(await read(true, false)).toEqual([]);
    request.mockClear();
    paginate(false);
    expect(await read()).toEqual([cast]);
    expect(request).toHaveBeenCalledTimes(1);
  });
});
