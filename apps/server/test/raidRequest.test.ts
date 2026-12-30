import { describe, it, expect, vi } from 'vitest';
import fatalHits from './fixtures/raid/fatal-hits.json';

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

describe('leaving the cooldown timeline', () => {
  const [{ fight, actors }] = fatalHits;
  const report = { reportData: { report: {
    code: 'QxhvCpGFWrPL64Rg', title: 'Sanitized', startTime: 0, endTime: 8_000_000, zone: null, guild: null,
    masterData: { actors, abilities: [] }, phases: [],
    fights: [{ ...fight, bossPercentage: fight.fightPercentage, friendlyPlayers: [138] }],
  } } };
  const players = { reportData: { report: { playerDetails: { data: { playerDetails: {} } } } } };

  it.each(['Report', 'PlayerDetails'])('stops at %s when the caller leaves during the report read', async (op) => {
    const controller = new AbortController();
    const ops: string[] = [];
    request.mockReset();
    request.mockImplementation(async (query: string) => {
      const name = /query\s+(\w+)/.exec(query)![1]!;
      ops.push(name);
      if (name === op) controller.abort();
      return name === 'Report' ? report : players;
    });
    const url = `http://localhost/api/reports/QxhvCpGFWrPL64Rg/encounters/${fight.encounterID}/cooldowns`;
    const response = await app.request(new Request(url, { signal: controller.signal }));
    expect(response.status).toBe(499);
    expect(ops).toEqual(op === 'Report' ? ['Report'] : ['Report', 'PlayerDetails']);
    (await import('../src/cache/db.js')).clearCache();
  });

  it.each(['', 'abc', '9.5', '-1'])('refuses forPull=%s without asking Warcraft Logs', async (forPull) => {
    request.mockClear();
    const res = await app.request(`/api/reports/ABCDEFGH12345678/encounters/3429/damage-taken?abilities=1&forPull=${forPull}`);
    expect(res.status).toBe(400);
    expect(request).not.toHaveBeenCalled();
  });
});
