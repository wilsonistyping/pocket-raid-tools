import { beforeEach, describe, expect, it, vi } from 'vitest';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import fatalHits from './fixtures/raid/fatal-hits.json';

// Real wclRequest + real SQLite cache + the real services; only the network edge is replaced.
// db.ts opens CACHE_DB_PATH at import, so it is pointed at a throwaway file first.
process.env.CACHE_DB_PATH = join(mkdtempSync(join(tmpdir(), 'prt-raid-death-cache-')), 'test.sqlite');

const { requestMock } = vi.hoisted(() => ({ requestMock: vi.fn() }));
vi.mock('graphql-request', () => ({
  GraphQLClient: class { request = requestMock; },
  ClientError: class ClientError extends Error {},
}));
vi.mock('../src/wcl/auth.js', () => ({ getAccessToken: vi.fn(async () => 'test-token'), verifyAuth: vi.fn() }));

const { app } = await import('../src/index.js');
const { clearCache } = await import('../src/cache/db.js');
const { getEncounterCooldowns } = await import('../src/services/cooldowns.js');
const { getEncounterDeaths, getDeathDetail } = await import('../src/services/deaths.js');

// Coiled Altar pulls 37 and 39, one captured death each (player names already sanitized).
const [p37, p39] = [fatalHits[0]!, fatalHits[1]!];
const ENCOUNTER = p37.fight.encounterID;
const KEY_37 = `37:${p37.entry.id}:${p37.marker.timestamp - p37.fight.startTime}`;
const KEY_39 = `39:${p39.entry.id}:${p39.marker.timestamp - p39.fight.startTime}`;
const TABLES: Record<number, typeof p37.entry> = { 37: p37.entry, 39: p39.entry as typeof p37.entry };
const MARKERS: Record<number, typeof p37.marker> = { 37: p37.marker, 39: p39.marker as typeof p37.marker };

type Call = { op: string; dataType?: string; fightIDs: number[]; vars: Record<string, unknown> };
const calls: Call[] = [];
/** Return an Error to fail that upstream call; return undefined to let it through. */
let failWhen: (c: Call) => Error | undefined = () => undefined;
/** Moves every Deaths-table killing blow, so a re-fetch is visible in the payload. */
let tableAmount = 0;
/** Fields replaced on one pull's Deaths-table row, keyed by fight id. */
let rowPatch: Record<number, Record<string, unknown>> = {};

const world = {
  fights: [p37, p39].map(({ fight }) => ({
    ...fight, bossPercentage: fight.fightPercentage,
    friendlyPlayers: fight.id === 37 ? [138] : [9],
  })),
  actors: [...p37.actors, ...p39.actors],
  // masterData names the abilities, exactly as the live report does.
  abilities: [p37, p39].flatMap((p) => p.entry.events.map((e) => ({
    gameID: e.ability.guid, name: e.ability.name, icon: e.ability.abilityIcon,
  }))),
};

function respond(query: string, v: Record<string, any>): unknown {
  const op = /query\s+(\w+)/.exec(query)![1]!;
  const events = (data: unknown[]) => ({ reportData: { report: { events: { data, nextPageTimestamp: null } } } });
  switch (op) {
    case 'Report':
      return { reportData: { report: {
        code: v.code, title: 'Sanitized', startTime: 0, endTime: 8_000_000, zone: null, guild: null,
        masterData: { actors: world.actors, abilities: world.abilities }, phases: [], fights: world.fights,
      } } };
    case 'PlayerDetails':
      return { reportData: { report: { playerDetails: { data: { playerDetails: {} } } } } };
    case 'Events':
      if (v.dataType === 'Deaths') return events(v.fightIDs.map((id: number) => MARKERS[id]!));
      return events([]); // Casts, CombatantInfo
    case 'EnemyCasts':
      return events([]);
    case 'DeathsTable': {
      const entry = TABLES[v.fightIDs[0]]!;
      return { reportData: { report: { table: { data: { entries: [{
        ...entry, killingBlow: { ...entry.killingBlow }, damage: entry.damage,
        events: entry.events.map((e, i) => (i === 0 ? { ...e, amount: tableAmount || e.amount } : e)),
        ...rowPatch[v.fightIDs[0]],
      }] } } } } };
    }
    case 'TargetEvents': {
      if (v.dataType === 'Buffs') return events([]);
      const entry = Object.values(TABLES).find((t) => t.id === v.sourceID)!;
      return events(entry.events.map(({ ability, ...e }) => ({ ...e, abilityGameID: ability.guid })));
    }
    default:
      throw new Error(`unmocked operation ${op}`);
  }
}

beforeEach(() => {
  clearCache();
  calls.length = 0;
  failWhen = () => undefined;
  tableAmount = 0;
  rowPatch = {};
  requestMock.mockReset();
  requestMock.mockImplementation(async (query: string, vars: Record<string, unknown>) => {
    const call: Call = {
      op: /query\s+(\w+)/.exec(query)![1]!, dataType: vars.dataType as string | undefined,
      fightIDs: (vars.fightIDs as number[] | undefined) ?? [], vars,
    };
    calls.push(call);
    const err = failWhen(call);
    if (err) throw err;
    return respond(query, vars);
  });
});

/** Upstream calls since the last drain, as `Op` or `Op:dataType`, sorted for stable comparison. */
function drain(): string[] {
  const out = calls.map((c) => (c.dataType ? `${c.op}:${c.dataType}` : c.op)).sort();
  calls.length = 0;
  return out;
}
/** Distinct query families, for refreshes that may legitimately repeat one request. */
const families = (names: string[]) => [...new Set(names)];

const COLD_COOLDOWNS = ['EnemyCasts', 'Events:Casts', 'Events:Deaths', 'PlayerDetails', 'Report'];
// Casts, Deaths events, PlayerDetails and Report are the cooldown view's own cached pages, so only
// CombatantInfo and the per-fight Deaths tables are new to the list.
const NEW_FOR_LIST = ['DeathsTable', 'DeathsTable', 'Events:CombatantInfo'];
const NEW_FOR_DETAIL = ['TargetEvents:Buffs', 'TargetEvents:DamageTaken'];
const COLD_LIST = ['DeathsTable', 'Events:Casts', 'Events:CombatantInfo', 'Events:Deaths', 'PlayerDetails', 'Report'];

describe('raid death query reuse', () => {
  it('pays for each query once across cooldowns, death list and death detail', async () => {
    await getEncounterCooldowns('CODE', ENCOUNTER);
    expect(drain()).toEqual(COLD_COOLDOWNS);

    const list = await getEncounterDeaths('CODE', ENCOUNTER);
    expect(drain()).toEqual(NEW_FOR_LIST);
    expect(list.deaths.map((d) => d.key).sort()).toEqual([KEY_37, KEY_39].sort());

    const detail = await getDeathDetail('CODE', ENCOUNTER, KEY_37);
    // Detail reads only its own pull's table, which the list already paid for.
    expect(drain()).toEqual(NEW_FOR_DETAIL);
    expect(detail.recentDamage.map((h) => h.abilityName)).toEqual(['Despair', 'Despair', 'Dreadful Presence']);
  });

  it('serves repeat reads from SQLite with no upstream call and identical payloads', async () => {
    const cooldowns = await getEncounterCooldowns('CODE', ENCOUNTER);
    const list = await getEncounterDeaths('CODE', ENCOUNTER);
    const detail = await getDeathDetail('CODE', ENCOUNTER, KEY_37);
    drain();

    expect(await getEncounterCooldowns('CODE', ENCOUNTER)).toEqual(cooldowns);
    expect(await getEncounterDeaths('CODE', ENCOUNTER)).toEqual(list);
    expect(await getDeathDetail('CODE', ENCOUNTER, KEY_37)).toEqual(detail);
    expect(drain()).toEqual([]);
  });

  it('opening a second death costs only that victim’s two scoped queries', async () => {
    await getEncounterDeaths('CODE', ENCOUNTER);
    await getDeathDetail('CODE', ENCOUNTER, KEY_37);
    drain();

    const other = await getDeathDetail('CODE', ENCOUNTER, KEY_39);
    expect(other.pullId).toBe(39);
    expect(drain()).toEqual(NEW_FOR_DETAIL);
  });

  it('opens a death cold without a prior list, scoped to its own pull', async () => {
    await getDeathDetail('CODE', ENCOUNTER, KEY_39);
    const seen = [...requestMock.mock.calls].map(([, v]) => v as Record<string, any>);
    // Only pull 39's table is requested; pull 37's is never paid for by a detail open.
    const tables = seen.filter((v) => v.start != null && v.fightIDs?.length === 1 && !v.dataType);
    expect(tables.map((v) => v.fightIDs)).toEqual([[39]]);
  });
});

describe('fresh=1 bypass', () => {
  it('re-requests every query a fresh list uses, then writes through for plain reads', async () => {
    await getEncounterDeaths('CODE', ENCOUNTER);
    drain();

    tableAmount = 12345;
    const fresh = await getEncounterDeaths('CODE', ENCOUNTER, { fresh: true });
    expect(families(drain())).toEqual(COLD_LIST);
    expect(fresh.deaths.find((d) => d.key === KEY_37)?.killingBlow?.amount).toBe(12345);

    // The refreshed pages replaced the stale ones: a plain read is free and sees the new data.
    const plain = await getEncounterDeaths('CODE', ENCOUNTER);
    expect(drain()).toEqual([]);
    expect(plain).toEqual(fresh);
  });

  it('does not bypass the cache for the same request without the flag', async () => {
    await getEncounterDeaths('CODE', ENCOUNTER);
    drain();
    tableAmount = 777; // upstream changed, but nobody asked for fresh
    const stale = await getEncounterDeaths('CODE', ENCOUNTER);
    expect(drain()).toEqual([]);
    expect(stale.deaths.find((d) => d.key === KEY_37)?.killingBlow?.amount).not.toBe(777);
  });

  it('a fresh detail re-reads its scoped queries and the list it depends on, then repairs them', async () => {
    await getDeathDetail('CODE', ENCOUNTER, KEY_37);
    drain();

    await getDeathDetail('CODE', ENCOUNTER, KEY_37, { fresh: true });
    const refetched = drain();
    expect(refetched).toEqual(expect.arrayContaining(NEW_FOR_DETAIL));
    expect(refetched).toContain('Report');
    // Only pull 37's table: a fresh detail never fans out to the other pulls.
    expect(refetched.filter((c) => c === 'DeathsTable')).toHaveLength(1);

    await getDeathDetail('CODE', ENCOUNTER, KEY_37);
    expect(drain()).toEqual([]);
  });

  it('a fresh death list repairs the cast and death pages the cooldown view shares', async () => {
    await getEncounterCooldowns('CODE', ENCOUNTER);
    drain();
    await getEncounterDeaths('CODE', ENCOUNTER, { fresh: true });
    drain();

    await getEncounterCooldowns('CODE', ENCOUNTER);
    // Only the enemy-cast page was never refreshed, and it was already cached.
    expect(drain()).toEqual([]);
  });

  it('a fresh cooldown view does not refetch death tables', async () => {
    await getEncounterDeaths('CODE', ENCOUNTER);
    drain();
    await getEncounterCooldowns('CODE', ENCOUNTER, { fresh: true });
    expect(families(drain())).toEqual(COLD_COOLDOWNS);
    await getEncounterDeaths('CODE', ENCOUNTER);
    expect(drain()).toEqual([]);
  });
});

describe('partial failures', () => {
  const boom = new Error('WCL 502');

  it('a failed detail query is not cached, and the retry re-requests only that query', async () => {
    await getEncounterDeaths('CODE', ENCOUNTER);
    drain();

    failWhen = (c) => (c.op === 'TargetEvents' && c.dataType === 'DamageTaken' ? boom : undefined);
    await expect(getDeathDetail('CODE', ENCOUNTER, KEY_37)).rejects.toThrow('WCL 502');
    drain();

    failWhen = () => undefined;
    const detail = await getDeathDetail('CODE', ENCOUNTER, KEY_37);
    // The Buffs page that succeeded alongside the failure is kept; nothing else is re-paid.
    expect(drain()).toEqual(['TargetEvents:DamageTaken']);
    expect(detail.recentDamage.length).toBeGreaterThan(0);
  });

  it('one pull’s failed Deaths table fails the list but keeps every page that succeeded', async () => {
    failWhen = (c) => (c.op === 'DeathsTable' && c.fightIDs[0] === 39 ? boom : undefined);
    await expect(getEncounterDeaths('CODE', ENCOUNTER)).rejects.toThrow('WCL 502');
    drain();

    failWhen = () => undefined;
    const list = await getEncounterDeaths('CODE', ENCOUNTER);
    // Pull 37's table, casts, deaths, report and build data were all cached by the failed attempt.
    expect(drain()).toEqual(['DeathsTable']);
    expect(list.deaths).toHaveLength(2);
  });

  it.each([
    ['spec icon', { icon: 42 }],
    ['killing-blow icon', { killingBlow: { ...p39.entry.killingBlow, abilityIcon: 42 } }],
    ['ability icon', { damage: { ...p39.entry.damage, abilities: [{ guid: 1, name: 'Melee', total: 1, icon: 42 }] } }],
    ['event icon', { events: p39.entry.events.map((e) => ({ ...e, ability: { ...e.ability, abilityIcon: 42 } })) }],
  ])('a Deaths table with a malformed %s is not cached, and the retry re-requests only it', async (_, patch) => {
    rowPatch = { 39: patch };
    await expect(getEncounterDeaths('CODE', ENCOUNTER)).rejects.toThrow('Invalid death table for fight 39');
    drain();

    rowPatch = {};
    const list = await getEncounterDeaths('CODE', ENCOUNTER);
    expect(drain()).toEqual(['DeathsTable']);
    expect(list.deaths.find((d) => d.pullId === 39)).toMatchObject({ spec: 'Balance', killingBlow: { icon: 'inv_axe_02' } });
  });

  it('a pull whose table is healthy still opens when a sibling pull’s table is down', async () => {
    failWhen = (c) => (c.op === 'DeathsTable' && c.fightIDs[0] === 39 ? boom : undefined);
    const detail = await getDeathDetail('CODE', ENCOUNTER, KEY_37);
    expect(detail.key).toBe(KEY_37);
    expect(calls.some((c) => c.op === 'DeathsTable' && c.fightIDs[0] === 39)).toBe(false);
  });

  it('missing build data only drops that evidence, and the next read retries it alone', async () => {
    failWhen = (c) => (c.dataType === 'CombatantInfo' ? boom : undefined);
    const list = await getEncounterDeaths('CODE', ENCOUNTER);
    expect(list.deaths).toHaveLength(2);
    drain();

    failWhen = () => undefined;
    await getEncounterDeaths('CODE', ENCOUNTER);
    expect(drain()).toEqual(['Events:CombatantInfo']);
    await getEncounterDeaths('CODE', ENCOUNTER);
    expect(drain()).toEqual([]);
  });

  it('a failed fresh refresh leaves the previously cached payload intact', async () => {
    const before = await getEncounterDeaths('CODE', ENCOUNTER);
    drain();

    failWhen = (c) => (c.op === 'DeathsTable' ? boom : undefined);
    tableAmount = 999;
    await expect(getEncounterDeaths('CODE', ENCOUNTER, { fresh: true })).rejects.toThrow('WCL 502');
    drain();

    failWhen = () => undefined;
    // Upstream recovered but a plain read must not have been poisoned by the failed refresh.
    const after = await getEncounterDeaths('CODE', ENCOUNTER);
    expect(after.deaths.map((d) => d.key).sort()).toEqual(before.deaths.map((d) => d.key).sort());
    expect(drain()).toEqual([]);
  });

  it('rejects a malformed death key before spending any upstream call', async () => {
    await expect(getDeathDetail('CODE', ENCOUNTER, '37:abc')).rejects.toThrow('Invalid death key');
    expect(calls).toHaveLength(0);
  });
});

describe('death detail route status', () => {
  const get = (key: string, signal?: AbortSignal) => app.request(new Request(
    `http://localhost/api/reports/CODE/encounters/${ENCOUNTER}/deaths/${encodeURIComponent(key)}`, { signal },
  ));
  const OFFSET_37 = Number(KEY_37.split(':')[2]);

  it('answers 400 with the exact diagnostic for a malformed key, before any upstream call', async () => {
    const res = await get('37:abc');
    expect(res.status).toBe(400);
    expect(await res.json()).toEqual({ error: 'Invalid death key' });
    expect(calls).toHaveLength(0);
  });

  it.each([
    ['a death the pull no longer holds', `37:${p37.entry.id}:${OFFSET_37 + 1}`],
    ['a pull the encounter no longer holds', `999:${p37.entry.id}:${OFFSET_37}`],
  ])('answers 404 with the exact diagnostic for %s', async (_name, key) => {
    const res = await get(key);
    expect(res.status).toBe(404);
    expect(await res.json()).toEqual({ error: `Death ${key} not found in encounter ${ENCOUNTER}` });
  });

  it('keeps a WCL failure at 502 and leaves the cache clean for the retry', async () => {
    failWhen = (c) => (c.op === 'DeathsTable' ? new Error('WCL 502') : undefined);
    const failed = await get(KEY_37);
    expect(failed.status).toBe(502);
    expect(await failed.json()).toEqual({ error: 'WCL 502' });

    failWhen = () => undefined;
    const ok = await get(KEY_37);
    expect(ok.status).toBe(200);
    expect(((await ok.json()) as { key: string }).key).toBe(KEY_37);
  });

  it('a 404 does not poison later reads of a death that exists', async () => {
    expect((await get(`37:${p37.entry.id}:${OFFSET_37 + 1}`)).status).toBe(404);
    expect((await get(KEY_37)).status).toBe(200);
  });

  it('answers 499 when the caller aborts', async () => {
    const controller = new AbortController();
    requestMock.mockReset();
    requestMock.mockImplementationOnce(async () => {
      controller.abort();
      return { reportData: { report: null } };
    });
    expect((await get(KEY_37, controller.signal)).status).toBe(499);
  });
});
