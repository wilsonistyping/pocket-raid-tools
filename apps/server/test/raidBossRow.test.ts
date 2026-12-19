import { describe, it, expect, beforeEach, vi } from 'vitest';
import { readFileSync, mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import type { BossAbilityDef, CooldownUse, ReportMeta, WclEvent } from '@raid/core';

/**
 * The cooldown timeline and the Damage taken view must draw one raid Boss row: same mechanics,
 * marks, offsets and masterData names, from one cached WCL query. Runs the REAL `wclRequest` and
 * SQLite cache; only the network (graphql-request) is faked, and it answers ENEMY_CASTS_QUERY
 * only for the exact variables the capture was taken with, so a drifted cache key fails loudly.
 */

process.env.CACHE_DB_PATH = join(mkdtempSync(join(tmpdir(), 'prt-bossrow-')), 'test.sqlite');

interface Case {
  label: string;
  seed: BossAbilityDef[];
  withheldSeedSize?: number;
  filter: string | null;
  meta: ReportMeta;
  events: WclEvent[];
}
const fixture = JSON.parse(
  readFileSync(fileURLToPath(new URL('./fixtures/raid/boss-row.json', import.meta.url)), 'utf8'),
) as { cases: Case[] };
const [ALTAR, EXPLORERS, ULATEK] = fixture.cases as [Case, Case, Case];

const seedByEncounter = new Map(fixture.cases.map((c) => [c.meta.encounters[0]!.encounterID, c.seed]));
vi.mock('@raid/core', async (importOriginal) => {
  const core = await importOriginal<typeof import('@raid/core')>();
  // The seed as captured, so later curation edits cannot change what the capture answered.
  return { ...core, bossAbilitiesFor: (id: number) => seedByEncounter.get(id) ?? [] };
});

const upstream = vi.fn<(query: string, variables: Record<string, unknown>) => unknown>();
vi.mock('graphql-request', () => ({
  GraphQLClient: class {
    request(query: string, variables: Record<string, unknown>) {
      return Promise.resolve(upstream(query, variables));
    }
  },
}));
vi.mock('../src/wcl/auth.js', () => ({ getAccessToken: async () => 'test-token' }));

const { ENEMY_CASTS_QUERY, EVENTS_QUERY, PLAYER_DETAILS_QUERY } = await import('../src/wcl/queries.js');
const { buildCooldowns, getBossUsesByPull, getRaidBossRow, getRaidBossAbilities } = await import(
  '../src/services/cooldowns.js'
);

const page = (data: unknown[]) => ({ reportData: { report: { events: { data, nextPageTimestamp: null } } } });

function capturedVariables(c: Case) {
  const pulls = c.meta.encounters[0]!.pulls;
  return {
    code: c.meta.code,
    start: Math.min(...pulls.map((f) => f.startTime)),
    end: Math.max(...pulls.map((f) => f.endTime)),
    fightIDs: pulls.map((f) => f.id),
    filter: c.filter,
  };
}

beforeEach(() => {
  upstream.mockReset();
  upstream.mockImplementation((query, variables) => {
    if (query === ENEMY_CASTS_QUERY) {
      const c = fixture.cases.find((x) => x.meta.code === variables.code && x.filter === variables.filter);
      if (!c || JSON.stringify(variables) !== JSON.stringify(capturedVariables(c))) {
        throw new Error(`no capture for ${JSON.stringify(variables)}`);
      }
      return page(c.events);
    }
    if (query === EVENTS_QUERY) return page([]);
    if (query === PLAYER_DETAILS_QUERY) return { reportData: { report: { playerDetails: { data: {} } } } };
    throw new Error(`unstubbed query: ${query.slice(0, 60)}`);
  });
});

const enemyCastCalls = (c: Case) =>
  upstream.mock.calls.filter(([q, v]) => q === ENEMY_CASTS_QUERY && v.code === c.meta.code).length;
const encounterOf = (c: Case) => c.meta.encounters[0]!;
const allMarks = (byPull: Map<number, CooldownUse[]>) => [...byPull.values()].flat();

describe.each([
  [ALTAR.label, ALTAR, 'curated'],
  [EXPLORERS.label, EXPLORERS, 'curated'],
  [ULATEK.label, ULATEK, 'derived'],
] as const)('%s', (_label, c, source) => {
  it(`draws the same ${source} row in both views from one upstream query`, async () => {
    const encounter = encounterOf(c);
    // Damage taken opened first, on a cold cache: it pays for the query and the timeline reuses it.
    const damageRow = await getBossUsesByPull(c.meta.code, encounter, c.meta, false);
    const timeline = await buildCooldowns(c.meta.code, c.meta, encounter, {
      fightIDs: encounter.pulls.map((f) => f.id),
    });
    const row = await getRaidBossRow(c.meta.code, encounter, c.meta, false);
    const names = await getRaidBossAbilities(c.meta.code, encounter, c.meta, false);

    expect(enemyCastCalls(c)).toBe(1);
    expect(timeline.bossRowSource).toBe(source);
    expect(row.source).toBe(source);
    expect(names).toEqual({ source, abilities: row.abilities });
    expect(allMarks(damageRow).length).toBeGreaterThan(0);
    expect([...damageRow.keys()]).toEqual(encounter.pulls.map((f) => f.id));
    for (const pull of timeline.pulls) expect(damageRow.get(pull.pullId)).toEqual(pull.bossUses);
  });

  it('places every mark at its cast, under the masterData name and icon', async () => {
    const encounter = encounterOf(c);
    const row = await getRaidBossRow(c.meta.code, encounter, c.meta, false);
    const live = new Map(c.meta.abilities.map((a) => [a.gameID, a]));
    const castAt = new Set(
      c.events.filter((e) => e.type === 'cast').map((e) => `${e.fight}:${e.abilityGameID}:${e.timestamp}`),
    );
    for (const fight of encounter.pulls) {
      for (const u of row.usesByPull.get(fight.id)!) {
        expect(castAt.has(`${fight.id}:${u.abilityId}:${u.offsetMs + fight.startTime}`)).toBe(true);
        expect(u.abilityName).toBe(live.get(u.abilityId)!.name);
        expect(u.icon).toBe(live.get(u.abilityId)!.icon);
      }
    }
  });
});

describe('sibling ids', () => {
  it('collapse to one mark per mechanic in the Damage taken row', async () => {
    const encounter = encounterOf(ALTAR);
    const byPull = await getBossUsesByPull(ALTAR.meta.code, encounter, ALTAR.meta, false);
    const seedIds = new Set(ALTAR.seed.map((b) => b.spellId));
    const trackedCasts = ALTAR.events.filter((e) => e.type === 'cast' && seedIds.has(e.abilityGameID!));
    // 184 tracked casts over 4 pulls; the same-name window removes the 52 sibling-id duplicates.
    expect(trackedCasts).toHaveLength(184);
    expect(allMarks(byPull)).toHaveLength(132);
    for (const uses of byPull.values()) {
      const last = new Map<string, number>();
      for (const u of uses) {
        const prev = last.get(u.abilityName);
        if (prev != null) expect(u.offsetMs - prev).toBeGreaterThanOrEqual(1000);
        last.set(u.abilityName, u.offsetMs);
      }
    }
  });
});

describe('getRaidBossAbilities', () => {
  it('names a curated row from masterData without a WCL request', async () => {
    const { source, abilities } = await getRaidBossAbilities(
      EXPLORERS.meta.code,
      encounterOf(EXPLORERS),
      EXPLORERS.meta,
      false,
    );
    expect(upstream).not.toHaveBeenCalled();
    expect(source).toBe('curated');
    expect(abilities.map((a) => a.spellId)).toEqual(EXPLORERS.seed.map((b) => b.spellId));
    // The seed spells it with typographic apostrophes; the damage table matches WCL's spelling.
    expect(EXPLORERS.seed.map((b) => b.name)).toContain('Mor’zahi’s Command');
    expect(abilities.map((a) => a.name)).toContain("Mor'zahi's Command");
    expect(abilities.map((a) => a.name)).not.toContain('Mor’zahi’s Command');
  });

  it('derives an uncurated row from the unfiltered casts', async () => {
    const { source, abilities } = await getRaidBossAbilities(
      ULATEK.meta.code,
      encounterOf(ULATEK),
      ULATEK.meta,
      false,
    );
    expect(ULATEK.withheldSeedSize).toBeGreaterThan(0);
    expect(source).toBe('derived');
    expect(abilities.length).toBeGreaterThan(0);
    const live = new Map(ULATEK.meta.abilities.map((a) => [a.gameID, a.name]));
    for (const a of abilities) expect(a.name).toBe(live.get(a.spellId));
  });
});
