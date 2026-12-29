import { beforeEach, describe, expect, it, vi } from 'vitest';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import * as survival from '../../../packages/core/src/survival.js';
import fatalHits from './fixtures/raid/fatal-hits.json';

// Real wclRequest, SQLite cache and death services; only the network edge is replaced.
// db.ts opens CACHE_DB_PATH at import, so it is set first.
process.env.CACHE_DB_PATH = join(mkdtempSync(join(tmpdir(), 'prt-raid-death-evidence-')), 'test.sqlite');

const { requestMock } = vi.hoisted(() => ({ requestMock: vi.fn() }));
vi.mock('graphql-request', () => ({
  GraphQLClient: class { request = requestMock; },
  ClientError: class ClientError extends Error {},
}));
vi.mock('../src/wcl/auth.js', () => ({ getAccessToken: vi.fn(async () => 'test-token'), verifyAuth: vi.fn() }));

const { clearCache } = await import('../src/cache/db.js');
const { getEncounterDeaths, getDeathDetail } = await import('../src/services/deaths.js');

// Coiled Altar pulls 37 and 39. The Balance druid who dies on 39 pressed Barkskin on 37 with the
// same spec and talents, and not on 39.
const [p37, p39] = [fatalHits[0]!, fatalHits[1]!];
const DRUID = p39.entry.id;
const KEY_39 = `39:${DRUID}:${p39.marker.timestamp - p39.fight.startTime}`;
const talentTree = [{ nodeID: 82230, id: 103296, rank: 1 }, { nodeID: 82231, id: 103297, rank: 1 }];
const combatants = [p37, p39].map(({ fight }) => ({
  type: 'combatantinfo', fight: fight.id, sourceID: DRUID, specID: 102, talentTree, timestamp: fight.startTime,
}));
const barkskin = { type: 'cast', fight: 37, sourceID: DRUID, targetID: DRUID, abilityGameID: 22812, timestamp: p37.fight.startTime + 30_000 };
const hits = p39.entry.events.map(({ ability, ...e }) => ({ ...e, abilityGameID: ability.guid }));
let recap = true;

function respond(query: string, v: Record<string, any>): unknown {
  const op = /query\s+(\w+)/.exec(query)![1]!;
  const events = (data: unknown[]) => ({ reportData: { report: { events: { data, nextPageTimestamp: null } } } });
  switch (op) {
    case 'Report':
      return { reportData: { report: {
        code: v.code, title: 'Sanitized', startTime: 0, endTime: 8_000_000, zone: null, guild: null,
        masterData: { actors: [...p37.actors, ...p39.actors], abilities: [] }, phases: [],
        fights: [p37, p39].map(({ fight }) => ({ ...fight, bossPercentage: fight.fightPercentage, friendlyPlayers: [DRUID] })),
      } } };
    case 'PlayerDetails':
      return { reportData: { report: { playerDetails: { data: { playerDetails: {} } } } } };
    case 'Events':
      if (v.dataType === 'Deaths') return events(v.fightIDs.includes(39) ? [p39.marker] : []);
      if (v.dataType === 'Casts') return events([barkskin]);
      if (v.dataType === 'CombatantInfo') return events(combatants);
      return events([]);
    case 'DeathsTable':
      return { reportData: { report: { table: { data: { entries: v.fightIDs[0] === 39
        ? [{ ...p39.entry, events: recap ? p39.entry.events : [] }] : [] } } } } };
    case 'TargetEvents':
      return events(v.dataType === 'DamageTaken' ? hits : []);
    default:
      throw new Error(`unmocked operation ${op}`);
  }
}

beforeEach(() => {
  clearCache();
  recap = true;
  requestMock.mockReset();
  requestMock.mockImplementation(async (query: string, vars: Record<string, any>) => respond(query, vars));
});

const barkskinOf = (d: { defenses: Array<{ abilityId: number }> }) => d.defenses.filter((x) => x.abilityId === 22812);

describe('same-build evidence from another pull', () => {
  it('builds the evidence once when opening a death directly', async ({ onTestFinished }) => {
    const builds = vi.spyOn(survival, 'observedBuilds');
    onTestFinished(() => builds.mockRestore());

    const detail = await getDeathDetail('EVIDENCECODE0003', p39.fight.encounterID, KEY_39);
    expect(builds).toHaveBeenCalledTimes(1);
    expect(detail.pullNumber).toBe(2);
    expect(barkskinOf(detail)).toMatchObject([{ state: 'possible', observedPull: 1 }]);
  });

  it('reaches the list when the recap holds the fatal hit', async () => {
    const [death] = (await getEncounterDeaths('EVIDENCECODE0001', p39.fight.encounterID)).deaths;
    expect(death).toMatchObject({ key: KEY_39, spec: 'Balance', killingBlow: { amount: 197764 } });
    expect(barkskinOf(death!)).toMatchObject([{ state: 'possible', observedPull: 1 }]);
  });

  it('reaches only the detail when only the detail recovers the fatal hit', async () => {
    recap = false;
    const [death] = (await getEncounterDeaths('EVIDENCECODE0002', p39.fight.encounterID)).deaths;
    expect(death?.killingBlow?.offsetMs).toBeUndefined();
    expect(death?.defenses).toEqual([]);
    expect(death?.signals.map((s) => s.code)).toEqual(['readiness_unknown']);

    const detail = await getDeathDetail('EVIDENCECODE0002', p39.fight.encounterID, KEY_39);
    expect(detail.killingBlow).toMatchObject({ amount: 197764, overkill: 2924079 });
    expect(barkskinOf(detail)).toMatchObject([{ state: 'possible', observedPull: 1, sinceLastUseMs: undefined }]);
    expect(detail.signals.map((s) => s.code)).toEqual(['possible_defensive']);
  });
});
