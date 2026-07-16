import { wclRequest } from '../wcl/client.js';
import { MPLUS_SEASON_QUERY, MPLUS_CLASSES_QUERY } from '../wcl/queries.js';

/**
 * Current M+ season discovery (docs/SPEC-MPLUS-COMPARE.md §3).
 *
 * Season/zone/encounter ids change every season, so everything here is discovered at runtime and
 * TTL-cached. Nothing about the pool is ever hardcoded.
 */

/** Rankings mutate and the season rolls over, so this cannot be cached immutably. */
const SEASON_TTL_MS = 24 * 60 * 60 * 1000;

/**
 * The one thing we cannot discover: WCL exposes NO field marking a zone as Mythic+.
 *
 * So difficulty id 10 is a VERIFIED DISCOVERY CONSTANT (2026-07-14: of 42 zones, 14 carry it and 13
 * are frozen, leaving exactly one live season). Matching the difficulty's NAME would be worse, not
 * better: it is "Dungeon", not "Keystone" or "Mythic+".
 *
 * Used ONLY to find the zone. Everything downstream reads the selected zone's own difficulty value,
 * so this constant appears exactly once (spec §3).
 */
const KEYSTONE_DIFFICULTY_ID = 10;

export interface SeasonSpec {
  id: number;
  name: string;
  slug: string;
}
export interface SeasonClass {
  id: number;
  name: string;
  /** Space-less WCL token (DemonHunter), which is what rankings' `className` expects. */
  slug: string;
  specs: SeasonSpec[];
}
export interface MplusSeason {
  zoneId: number;
  name: string;
  /** The zone's OWN difficulty id. Pass this downstream rather than re-hardcoding the constant. */
  difficultyId: number;
  dungeons: Array<{ encounterID: number; name: string }>;
  classes: SeasonClass[];
}

interface ZonesResult {
  worldData: {
    zones: Array<{
      id: number;
      name: string;
      frozen: boolean;
      difficulties: Array<{ id: number; name: string }> | null;
      encounters: Array<{ id: number; name: string }> | null;
    }> | null;
  };
}
interface ClassesResult {
  gameData: { classes: SeasonClass[] | null };
}

export async function getSeason(opts: { fresh?: boolean } = {}): Promise<MplusSeason> {
  const ttlMs = SEASON_TTL_MS;
  const zonesRes = await wclRequest<ZonesResult>(MPLUS_SEASON_QUERY, {}, { ttlMs, refresh: opts.fresh });
  const zones = zonesRes.worldData.zones ?? [];

  const keystoneZones = zones.filter((z) =>
    (z.difficulties ?? []).some((d) => d.id === KEYSTONE_DIFFICULTY_ID),
  );
  const live = keystoneZones.filter((z) => !z.frozen);

  // Fail LOUDLY rather than guessing. If WCL ever ships two live seasons, or renumbers the
  // difficulty, picking one arbitrarily would silently serve boards for the wrong season.
  if (live.length !== 1) {
    throw new Error(
      `Cannot identify the current M+ season: expected exactly 1 unfrozen zone with difficulty ` +
        `${KEYSTONE_DIFFICULTY_ID}, found ${live.length} of ${keystoneZones.length} keystone zones ` +
        `(${zones.length} total). The discovery constant may no longer hold; see ` +
        `docs/SPEC-MPLUS-COMPARE.md §3.`,
    );
  }

  const zone = live[0]!; // length checked above
  // The difficulty that MATCHED the discovery constant, not difficulties[0]. A zone with another
  // difficulty prepended would otherwise discover correctly here but query and validate against the
  // wrong value downstream.
  const difficultyId = (zone.difficulties ?? []).find((d) => d.id === KEYSTONE_DIFFICULTY_ID)?.id;
  if (difficultyId == null) throw new Error(`M+ season zone ${zone.id} has no keystone difficulty`);

  const classesRes = await wclRequest<ClassesResult>(
    MPLUS_CLASSES_QUERY,
    { zone: zone.id },
    { ttlMs, refresh: opts.fresh },
  );

  return {
    zoneId: zone.id,
    name: zone.name,
    difficultyId,
    dungeons: (zone.encounters ?? []).map((e) => ({ encounterID: e.id, name: e.name })),
    classes: classesRes.gameData.classes ?? [],
  };
}

/** Resolve a picker selection, rejecting anything not in the discovered season. */
export function resolveSelection(
  season: MplusSeason,
  sel: { dungeon: number; className: string; specName: string },
): { dungeon: { encounterID: number; name: string }; className: string; specName: string } {
  const dungeon = season.dungeons.find((d) => d.encounterID === sel.dungeon);
  if (!dungeon) {
    throw new Error(`Dungeon ${sel.dungeon} is not in the current season (zone ${season.zoneId})`);
  }
  const cls = season.classes.find((c) => c.slug === sel.className || c.name === sel.className);
  if (!cls) throw new Error(`Unknown class: ${sel.className}`);
  const spec = cls.specs.find((s) => s.slug === sel.specName || s.name === sel.specName);
  if (!spec) throw new Error(`Unknown spec for ${cls.slug}: ${sel.specName}`);
  // Rankings want the space-less class token and the spec NAME.
  return { dungeon, className: cls.slug, specName: spec.name };
}
