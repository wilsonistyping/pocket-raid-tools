import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { GUILD_LOOKUP_QUERY, GUILD_REPORTS_QUERY } from '../src/wcl/queries.js';

// Count calls past the real WCL guard. Guild data must never reach the SQLite cache.
const request = vi.hoisted(() => vi.fn());
vi.mock('graphql-request', () => ({ GraphQLClient: class { request = request; } }));
vi.mock('../src/wcl/auth.js', () => ({ getAccessToken: async () => 'test-token' }));
vi.mock('../src/cache/db.js', () => ({}));

let guild: typeof import('../src/services/guild.js');
beforeEach(async () => {
  vi.resetModules();
  request.mockReset();
  guild = await import('../src/services/guild.js');
});
afterEach(() => { vi.useRealTimers(); });

const lookup = () => guild.resolveGuild('Fixture Guild', 'ashvale', 'EU');
const found = {
  id: 1, name: 'Fixture Guild', server: { slug: 'ashvale', region: { slug: 'EU' } },
};
const expected = { id: 1, name: 'Fixture Guild', serverSlug: 'ashvale', serverRegion: 'EU' };

it('shares a cold lookup and reuses the result across name casing for 60 seconds', async () => {
  vi.useFakeTimers({ toFake: ['Date'] });
  const start = Date.now();
  request.mockResolvedValue({ guildData: { guild: found } });
  const results = await Promise.all(Array.from({ length: 8 }, lookup));
  expect(results).toEqual(Array(8).fill(expected));
  expect(request).toHaveBeenCalledWith(GUILD_LOOKUP_QUERY, {
    name: 'Fixture Guild', serverSlug: 'ashvale', serverRegion: 'EU',
  });
  expect(request).toHaveBeenCalledTimes(1);
  vi.setSystemTime(start + 59_999);
  expect(await guild.resolveGuild('fixture guild', 'ashvale', 'EU')).toEqual(expected);
  expect(request).toHaveBeenCalledTimes(1);

  vi.setSystemTime(start + 60_000);
  request.mockResolvedValue({ guildData: { guild: null } });
  expect(await lookup()).toBeNull();
  expect(await lookup()).toBeNull();
  expect(request).toHaveBeenCalledTimes(2);
});

it('keeps colon-separated inputs distinct both during and after a lookup', async () => {
  request.mockImplementation(async (_, { name, serverSlug, serverRegion }) => ({
    guildData: { guild: { id: 1, name, server: { slug: serverSlug, region: { slug: serverRegion } } } },
  }));
  const inputs = [
    { name: 'c', serverSlug: 'a:b', serverRegion: 'EU' },
    { name: 'b:c', serverSlug: 'a', serverRegion: 'EU' },
    { name: 'c', serverSlug: 'b', serverRegion: 'EU:a' },
  ];
  const read = () => Promise.all(inputs.map((v) => guild.resolveGuild(v.name, v.serverSlug, v.serverRegion)));
  const values = inputs.map((v) => ({ id: 1, ...v }));
  expect(await read()).toEqual(values);
  expect(request).toHaveBeenCalledTimes(3);
  expect(await read()).toEqual(values);
  expect(request).toHaveBeenCalledTimes(3);
});

it('keeps pending spellings separate and prevents a late miss from hiding a match', async () => {
  let finish!: () => void;
  const wait = new Promise<void>((resolve) => { finish = resolve; });
  request.mockImplementation(async (_, { name }) => {
    if (name === found.name) return { guildData: { guild: found } };
    await wait;
    return { guildData: null };
  });
  const lowercase = () => guild.resolveGuild('fixture guild', 'ashvale', 'EU');
  const miss = lowercase();
  expect(await lookup()).toEqual(expected);
  const follower = lowercase();
  finish();
  expect(await Promise.all([miss, follower])).toEqual([null, null]);
  expect(await lookup()).toEqual(expected);
  expect(request).toHaveBeenCalledTimes(2);
});

it('shares a report page without mixing pages or guild IDs', async () => {
  request.mockImplementation(async (_, { guildID, page }) => ({
    reportData: { reports: {
      current_page: page, total: 26, has_more_pages: page === 1,
      data: [{ code: `fixture-${guildID}-${page}`, title: null, startTime: 1, endTime: 2 }],
    } },
  }));
  const page = (id: number, n: number) => ({
    page: n, total: 26, hasMorePages: n === 1,
    reports: [{ code: `fixture-${id}-${n}`, title: '', startTime: 1, endTime: 2, zoneName: undefined }],
  });
  const reads = Array.from({ length: 8 }, () => guild.getGuildReports(1));
  expect(await Promise.all(reads)).toEqual(Array(8).fill(page(1, 1)));
  expect(request).toHaveBeenCalledWith(GUILD_REPORTS_QUERY, { guildID: 1, page: 1 });
  expect(await guild.getGuildReports(1, 1)).toEqual(page(1, 1));
  expect(request).toHaveBeenCalledTimes(1);
  const distinct = [guild.getGuildReports(1, 2), guild.getGuildReports(2, 2), guild.getGuildReports(2)];
  expect(await Promise.all(distinct)).toEqual([page(1, 2), page(2, 2), page(2, 1)]);
  expect(request).toHaveBeenCalledTimes(4);
});

it('rejects every waiter, then retries once and caches a null reports result', async () => {
  const failure = new Error('WCL unavailable');
  const read = () => guild.getGuildReports(42, 3);
  request.mockRejectedValue(failure);
  const results = await Promise.allSettled(Array.from({ length: 8 }, read));
  expect(results).toEqual(Array(8).fill({ status: 'rejected', reason: failure }));
  expect(request).toHaveBeenCalledTimes(1);
  request.mockResolvedValue({ reportData: { reports: null } });
  const empty = { reports: [], total: 0, page: 3, hasMorePages: false };
  expect(await read()).toEqual(empty);
  expect(await read()).toEqual(empty);
  expect(request).toHaveBeenCalledTimes(2);
});

it('retains at most 500 completed reads and evicts the oldest first', async () => {
  request.mockResolvedValue({ reportData: { reports: null } });
  for (let id = 1; id <= 500; id++) await guild.getGuildReports(id);
  await guild.getGuildReports(1);
  expect(request).toHaveBeenCalledTimes(500);
  await guild.getGuildReports(501);
  await guild.getGuildReports(2);
  expect(request).toHaveBeenCalledTimes(501);
  await guild.getGuildReports(1);
  expect(request).toHaveBeenCalledTimes(502);
});
