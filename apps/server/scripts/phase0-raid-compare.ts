/**
 * Phase 0 verification probe for RAID Compare (extending `docs/SPEC-MPLUS-COMPARE.md` to raid
 * encounters).
 *
 * Question it answers: does WCL's `worldData.encounter(id).characterRankings` return usable rows
 * for a RAID encounter (report code + fightID + character + a bracket), the way it does for a
 * keystone dungeon? Everything downstream (scan, dedupe, resolve, board) depends on that shape.
 *
 * Read-only, direct + uncached (same reasoning as phase0-mplus-compare.ts: rankings are mutable
 * and must never enter the untimed response cache). Every call carries rateLimitData so cost is
 * measured, not estimated.
 *
 * Run: pnpm --filter @raid/server exec tsx scripts/phase0-raid-compare.ts
 * Verification tooling, not feature code.
 */
import { GraphQLClient } from 'graphql-request';
import { writeFileSync, mkdirSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { getAccessToken } from '../src/wcl/auth.js';
import { env } from '../src/env.js';
import { MPLUS_SEASON_QUERY, DUNGEON_RANKINGS_QUERY } from '../src/wcl/queries.js';

const OUT_DIR = fileURLToPath(new URL('../../../data/phase0/', import.meta.url));
const KEYSTONE_DIFFICULTY = 10;

let client: GraphQLClient;
let lastSpent: number | null = null;

interface RateLimit {
  limitPerHour: number;
  pointsSpentThisHour: number;
  pointsResetIn: number;
}

async function q<T>(label: string, query: string, variables: Record<string, unknown> = {}): Promise<T> {
  const withRate = query.replace(
    /}\s*$/,
    '  rateLimitData { limitPerHour pointsSpentThisHour pointsResetIn }\n}',
  );
  const t0 = Date.now();
  const data = (await client.request(withRate, variables)) as T & { rateLimitData: RateLimit };
  const ms = Date.now() - t0;
  const spent = data.rateLimitData.pointsSpentThisHour;
  const delta = lastSpent === null ? null : +(spent - lastSpent).toFixed(3);
  lastSpent = spent;
  console.log(
    `[cost] ${label.padEnd(30)} ${delta === null ? '  (baseline)' : `${String(delta).padStart(8)} pts`}` +
      `  ${String(ms).padStart(5)}ms   spent=${spent.toFixed(1)}/${data.rateLimitData.limitPerHour}`,
  );
  return data;
}

interface Zone {
  id: number;
  name: string;
  frozen: boolean;
  expansion: { id: number; name: string };
  difficulties: { id: number; name: string }[];
  encounters: { id: number; name: string }[];
}

function dump(label: string, value: unknown): void {
  console.log(`\n--- ${label} ---`);
  console.log(JSON.stringify(value, null, 2));
}

async function main(): Promise<void> {
  mkdirSync(OUT_DIR, { recursive: true });
  const token = await getAccessToken();
  client = new GraphQLClient('https://www.warcraftlogs.com/api/v2/client', {
    headers: { authorization: `Bearer ${token}` },
  });

  // 1. Find raid zones: live (not frozen) zones that do NOT carry the keystone difficulty.
  const zoneData = await q<{ worldData: { zones: Zone[] } }>('zones', MPLUS_SEASON_QUERY);
  const zones = zoneData.worldData.zones;
  const raidZones = zones.filter(
    (z) => !z.frozen && !z.difficulties.some((d) => d.id === KEYSTONE_DIFFICULTY) && z.encounters.length > 0,
  );

  console.log(`\n${zones.length} zones total, ${raidZones.length} live non-keystone zones:`);
  for (const z of raidZones) {
    console.log(
      `  zone ${z.id} "${z.name}" (${z.expansion.name}) ` +
        `difficulties=[${z.difficulties.map((d) => `${d.id}:${d.name}`).join(', ')}] ` +
        `encounters=${z.encounters.length}`,
    );
  }

  const raid = raidZones[raidZones.length - 1];
  if (!raid) throw new Error('no live raid zone found');
  dump('selected raid zone', {
    id: raid.id,
    name: raid.name,
    difficulties: raid.difficulties,
    encounters: raid.encounters,
  });

  // 2. Rankings for a raid encounter. Mythic is the highest difficulty id on a raid zone.
  const mythic = raid.difficulties.reduce((a, b) => (b.id > a.id ? b : a));
  const encounter = raid.encounters[0];
  console.log(
    `\nprobing encounter ${encounter.id} "${encounter.name}" at difficulty ${mythic.id} (${mythic.name})`,
  );

  for (const [className, specName] of [
    ['Mage', 'Frost'],
    ['Paladin', 'Holy'],
  ] as const) {
    const page = await q<{
      worldData: { encounter: { id: number; name: string; characterRankings: unknown } };
    }>(`rankings ${className}/${specName}`, DUNGEON_RANKINGS_QUERY, {
      encounterID: encounter.id,
      className,
      specName,
      metric: specName === 'Holy' ? 'hps' : 'dps',
      difficulty: mythic.id,
      page: 1,
    });

    const raw = page.worldData.encounter.characterRankings as Record<string, unknown>;
    const rankings = Array.isArray(raw?.rankings) ? (raw.rankings as Record<string, unknown>[]) : [];
    console.log(
      `  envelope keys: ${Object.keys(raw ?? {}).join(', ')}  |  ${rankings.length} ranking rows`,
    );
    if (rankings.length) {
      console.log(`  row keys: ${Object.keys(rankings[0]).join(', ')}`);
      dump(`${className}/${specName} first 2 rows`, rankings.slice(0, 2));
    }
    writeFileSync(
      `${OUT_DIR}raid-rankings-${className}-${specName}.json`,
      JSON.stringify(raw, null, 2),
    );
  }

  console.log(`\nraw payloads written to ${OUT_DIR}`);
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
