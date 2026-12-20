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
const { fetchEvents, fetchEnemyCasts } = await import('../src/services/cooldowns.js');

const cast = casts[0]!;
const page = (data: unknown[], nextPageTimestamp: number | null = null) =>
  ({ reportData: { report: { events: { data, nextPageTimestamp } } } });

beforeEach(() => {
  clearCache();
  request.mockReset();
});

// Midnight Falls pull 5, from the sanitized damage-cache capture. Keep the two rows
// here so these service tests can also run before the Damage taken view ships.
const boss = { timestamp: 1145336, type: 'cast', sourceID: 63, targetID: -1, abilityGameID: 1253915, fight: 5 };
const hit = {
  timestamp: 1172966, type: 'damage', sourceID: 63, targetID: 15, abilityGameID: 1254076, fight: 5,
  hitType: 1, amount: 108013, unmitigatedAmount: 168534, absorbed: 15521, overkill: 31679,
  resourceActor: 2, hitPoints: 0, maxHitPoints: 544425,
};

describe.each([
  ['Casts', cast, ['fight', 'sourceID', 'abilityGameID']],
  ['EnemyCasts', boss, ['fight', 'sourceID', 'abilityGameID']],
  ['DamageTaken', hit, ['fight', 'targetID', 'abilityGameID', 'amount']],
] as const)('strict %s', (stream, row, required) => {
  const code = stream === 'Casts' ? report.code : 'FIXTURECODE40';
  const scope = [code, [row.fight], row.timestamp, row.timestamp + 1] as const;
  const read = (fresh = false, strict = true) => stream === 'EnemyCasts'
    ? fetchEnemyCasts(...scope, null, fresh, strict)
    : fetchEvents(...scope, stream, null, fresh, { strict });

  it.each(required)('protects a good page when a fresh row lacks %s', async (field) => {
    request.mockResolvedValueOnce(page([row])).mockResolvedValueOnce(page([{ ...row, [field]: undefined }]));
    expect(await read()).toEqual([row]);
    await expect(read(true)).rejects.toThrow(/invalid event/);
    expect(await read()).toEqual([row]);
    expect(request).toHaveBeenCalledTimes(2);
  });

  it('repairs a wrong-pull row cached on the same key by a lenient read', async () => {
    const wrong = { ...row, fight: row.fight + 1 };
    request.mockResolvedValueOnce(page([wrong])).mockResolvedValueOnce(page([row]));
    expect(await read(false, false)).toEqual([wrong]);
    expect(await read()).toEqual([row]);
    expect(await read()).toEqual([row]);
    expect(request).toHaveBeenCalledTimes(2);
  });

  it('allows an empty page and optional fields', async () => {
    const partial = stream === 'DamageTaken'
      ? { ...hit, sourceID: undefined, maxHitPoints: undefined, amount: 0, overkill: undefined }
      : { ...row, targetID: undefined };
    request.mockResolvedValueOnce(page([])).mockResolvedValueOnce(page([partial]));
    expect(await read()).toEqual([]);
    expect(await read(true)).toEqual([partial]);
  });
});

it('accepts empower events returned alongside casts', async () => {
  // Coiled Altar pull 37, captured Casts page.
  const rows = [
    { timestamp: 6195746, type: 'empowerstart', sourceID: 4, targetID: 4, abilityGameID: 357208, fight: 37 },
    { timestamp: 6196531, type: 'empowerend', sourceID: 4, targetID: -1, abilityGameID: 357208, fight: 37 },
  ];
  request.mockResolvedValueOnce(page(rows));
  expect(await fetchEvents('RECOVERYCODE0001', [37], 6191085, 6379641, 'Casts', null, false, { strict: true }))
    .toEqual(rows);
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
