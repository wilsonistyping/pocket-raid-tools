import { describe, it, expect, beforeEach, vi } from 'vitest';
import { readFileSync, mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

/**
 * The two-stage own-run flow and the pinned row (docs/SPEC-MPLUS-COMPARE.md §3, §5).
 *
 * The contract that fails quietly here is SPEC: ReportMeta drops it for spec-swappers, and the two
 * available spec id spaces are not comparable. Everything below compares spec by NAME.
 */

process.env.CACHE_DB_PATH = join(mkdtempSync(join(tmpdir(), 'prt-own-')), 'test.sqlite');

vi.mock('../../src/wcl/client.js', () => ({
  wclRequest: vi.fn(),
  isCached: vi.fn(() => false),
}));

const { wclRequest } = await import('../../src/wcl/client.js');
const { getOwnRuns, getOwnRunPlayers, buildPinnedRow, playerMatchesSpec } = await import(
  '../../src/services/mplusCompare.js'
);
const { MPLUS_SEASON_QUERY, MPLUS_CLASSES_QUERY, REPORT_QUERY, AFFIXES_QUERY, PLAYER_DETAILS_QUERY, EVENTS_BY_ACTOR_QUERY } =
  await import('../../src/wcl/queries.js');

const fixtures = fileURLToPath(new URL('../fixtures/wcl/', import.meta.url));
const load = <T>(n: string): T => JSON.parse(readFileSync(`${fixtures}${n}.json`, 'utf8')) as T;

const seasonZones = load<{ zones: unknown[] }>('season-zones');
const classes = load<{ classes: unknown[] }>('classes');
const report = load<Record<string, unknown>>('report-query');
const playerDetails = load<Record<string, unknown>>('playerDetails-combatantInfo');
const casts = load<Array<{ sourceID: number }>>('casts-fight-scoped');

const CODE = 'FIXTURECODE00';
const FIGHT = 4;
const DUNGEON = 10658;
const mock = vi.mocked(wclRequest);

function stub(details: unknown = playerDetails) {
  mock.mockImplementation(async (query: string, variables: Record<string, unknown>) => {
    if (query === MPLUS_SEASON_QUERY) return { worldData: { zones: seasonZones.zones } };
    if (query === MPLUS_CLASSES_QUERY) return { gameData: { classes: classes.classes } };
    if (query === REPORT_QUERY) return { reportData: { report } };
    if (query === AFFIXES_QUERY) return { gameData: { affixes: [{ id: 9, name: 'Tyrannical', icon: 'a.jpg' }] } };
    if (query === PLAYER_DETAILS_QUERY) return { reportData: { report: { playerDetails: details } } };
    if (query === EVENTS_BY_ACTOR_QUERY) {
      // The captured casts are sourceID-scoped to actor 1 (the Phase 0b probe's victim), so they
      // are re-stamped onto whichever actor is asked for. WCL scopes server-side, so "the events
      // for sourceID X" is exactly what a real response contains.
      const data =
        variables.dataType === 'Deaths' ? [] : casts.map((e) => ({ ...e, sourceID: variables.sourceID }));
      return { reportData: { report: { events: { data, nextPageTimestamp: null } } } };
    }
    throw new Error(`unstubbed: ${query.slice(0, 40)}`);
  });
}

beforeEach(() => {
  mock.mockReset();
  stub();
});

const pinned = {
  code: CODE,
  fightID: FIGHT,
  actorId: 4, // Aeliniel, DemonHunter-Havoc in the fixture
  dungeon: DUNGEON,
  className: 'DemonHunter',
  specName: 'Havoc',
};

describe('playerMatchesSpec: two paths, two normalisations', () => {
  it('matches a single-word spec by name', () => {
    expect(playerMatchesSpec({ specs: [{ spec: 'Havoc' }], icon: 'DemonHunter-Havoc' }, { className: 'DemonHunter', specName: 'Havoc' })).toBe(true);
    expect(playerMatchesSpec({ specs: [{ spec: 'Vengeance' }], icon: 'DemonHunter-Vengeance' }, { className: 'DemonHunter', specName: 'Havoc' })).toBe(false);
  });

  it('matches a MULTIWORD spec via both paths, which need different normalisation', () => {
    // The Havoc fixture cannot expose this: "Beast Mastery" has a space, "BeastMastery" does not.
    const want = { className: 'Hunter', specName: 'Beast Mastery' };
    // specs[].spec is the display name: compare as-is.
    expect(playerMatchesSpec({ specs: [{ spec: 'Beast Mastery' }], icon: 'Hunter-BeastMastery' }, want)).toBe(true);
    // The icon token is space-less: compare against the picker name with whitespace stripped.
    expect(playerMatchesSpec({ icon: 'Hunter-BeastMastery' }, want)).toBe(true);
    // And it must not match a different Hunter spec.
    expect(playerMatchesSpec({ icon: 'Hunter-Marksmanship' }, want)).toBe(false);
  });

  it('rejects a different class even when the spec name matches', () => {
    expect(playerMatchesSpec({ specs: [{ spec: 'Frost' }], icon: 'Mage-Frost' }, { className: 'DeathKnight', specName: 'Frost' })).toBe(false);
  });

  it('FAILS CLOSED when class is unverifiable: a bare spec name is not enough', () => {
    // "Frost" with no icon must not validate as DeathKnight/Frost (it could be a Mage). Without a
    // verifiable class, matching on spec alone would bind the wrong player.
    expect(playerMatchesSpec({ specs: [{ spec: 'Frost' }] }, { className: 'DeathKnight', specName: 'Frost' })).toBe(false);
    expect(playerMatchesSpec({ specs: [{ spec: 'Havoc' }], icon: 'Havoc' }, { className: 'DemonHunter', specName: 'Havoc' })).toBe(false); // icon has no class part
  });
});

describe('getOwnRuns (stage 1)', () => {
  it('lists the report keystone runs chronologically, without paying for player scope', async () => {
    const runs = await getOwnRuns(CODE);
    expect(runs.length).toBeGreaterThanOrEqual(2); // the fixture holds two runs of one dungeon
    expect(runs.map((r) => r.startTime)).toEqual([...runs.map((r) => r.startTime)].sort((a, b) => a - b));
    for (const r of runs) expect(r.dungeon.encounterID).toBe(DUNGEON);
    // Stage 1 deliberately has no spec, and pays nothing for it.
    expect(mock.mock.calls.filter(([q]) => q === PLAYER_DETAILS_QUERY)).toHaveLength(0);
  });
});

describe('getOwnRunPlayers (stage 2)', () => {
  it('returns EVERY player with a fight-scoped class and spec NAME, filtering nothing', async () => {
    const players = await getOwnRunPlayers(CODE, FIGHT);
    expect(players).toHaveLength(5); // the whole group, not just the selected spec
    const havoc = players.find((p) => p.spec === 'Havoc')!;
    expect(havoc.class).toBe('DemonHunter');
    expect(havoc.actorId).toBe(4);
    // Specs come back as NAMES, so they compare to the picker with no id mapping at all.
    expect(players.map((p) => p.spec).sort()).toEqual(['Arms', 'Brewmaster', 'Havoc', 'Restoration', 'Subtlety']);
  });

  it('is fight-scoped, which is what makes a spec-swapper resolvable', async () => {
    await getOwnRunPlayers(CODE, FIGHT);
    const [, vars] = mock.mock.calls.find(([q]) => q === PLAYER_DETAILS_QUERY)!;
    expect((vars as { fightIDs: number[] }).fightIDs).toEqual([FIGHT]); // one fight, not the report
  });
});

describe('buildPinnedRow', () => {
  it('builds a pinned entry with NO rank and NO amount', async () => {
    const entry = await buildPinnedRow(pinned);
    expect(entry.source.kind).toBe('pinned');
    expect(entry.source).not.toHaveProperty('ranking'); // an own run is usually unranked
    expect(entry.rowId).toBe('FIXTURECODE00:4:4');
    expect(entry.player.actorId).toBe(4);
    expect(entry.run.segments.length).toBeGreaterThan(0);
    expect(entry.run.keystone.level).toBe(23);
  });

  it('renders only the pinned player, never the group', async () => {
    const entry = await buildPinnedRow(pinned);
    expect(entry.player.actorId).toBe(4);
    expect(entry.player.uses.length).toBeGreaterThan(0);
  });

  it('rejects a fight that is not a run of the selected dungeon', async () => {
    await expect(buildPinnedRow({ ...pinned, fightID: 999 })).rejects.toThrow(/not a run of/i);
  });

  it('rejects an actor who did not take part in the fight', async () => {
    await expect(buildPinnedRow({ ...pinned, actorId: 99 })).rejects.toThrow(/did not take part/i);
  });

  it('rejects an actor whose FIGHT-SCOPED spec does not match the selection', async () => {
    // Actor 1 is the Restoration Shaman, not a Havoc DH.
    await expect(buildPinnedRow({ ...pinned, actorId: 1 })).rejects.toThrow(/not DemonHunter\/Havoc/i);
  });

  it('rejects a dungeon outside the current season', async () => {
    await expect(buildPinnedRow({ ...pinned, dungeon: 1 })).rejects.toThrow(/not in the current season/i);
  });

  it('pins a MULTIWORD spec known only via its icon, end-to-end', async () => {
    // The composition trap: playerMatchesSpec handles a raw "Hunter-BeastMastery" icon, but if
    // buildPinnedRow first reduced it to spec "BeastMastery" and reconstructed a specs[] value, the
    // exact compare against "Beast Mastery" would reject it. This drives the WHOLE path with a
    // player that has NO specs[] and only the icon.
    const iconOnly = {
      data: {
        playerDetails: {
          dps: [{ id: 4, name: 'Aeliniel', server: 'Ravenhold', region: 'EU', icon: 'Hunter-BeastMastery' }],
        },
      },
    };
    stub(iconOnly);
    const entry = await buildPinnedRow({
      code: CODE,
      fightID: FIGHT,
      actorId: 4,
      dungeon: DUNGEON,
      className: 'Hunter',
      specName: 'Beast Mastery',
    });
    expect(entry.rowId).toBe('FIXTURECODE00:4:4');
    expect(entry.source.kind).toBe('pinned');
  });

  it('validates spec from the FIGHT, so a spec-swapper still pins', async () => {
    // ReportMeta would resolve this player to "multi" and drop their spec entirely (report.ts:118),
    // which is precisely why validation reads fight-scoped playerDetails instead.
    const swapper = {
      data: {
        playerDetails: {
          dps: [
            { id: 4, name: 'Aeliniel', server: 'Ravenhold', region: 'EU', icon: 'DemonHunter-Havoc', specs: [{ spec: 'Havoc', count: 1 }] },
          ],
        },
      },
    };
    stub(swapper);
    await expect(buildPinnedRow(pinned)).resolves.toMatchObject({ rowId: 'FIXTURECODE00:4:4' });
  });
});
