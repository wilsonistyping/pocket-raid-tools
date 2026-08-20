import type { MplusSeasonInfo, MplusClassRef } from '@raid/core';
import { wclRequest } from '../wcl/client.js';
import { MPLUS_SEASON_QUERY, MPLUS_CLASSES_QUERY, ZONE_ACTIVITY_QUERY } from '../wcl/queries.js';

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
 * are frozen). Matching the difficulty's NAME would be worse, not better: it is "Dungeon", not
 * "Keystone" or "Mythic+".
 *
 * Used ONLY to find the zone. Everything downstream reads the selected zone's own difficulty value,
 * so this constant appears exactly once (spec §3).
 */
const KEYSTONE_DIFFICULTY_ID = 10;

// The season pickers are a shared contract (packages/core): the web client renders exactly what
// discovery returns.
export type SeasonClass = MplusClassRef;
export type MplusSeason = MplusSeasonInfo;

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
interface ActivityResult {
  reportData: { reports: { data: Array<{ startTime: number }> | null } | null };
}

/**
 * The most recent report start time in a zone, or null when the zone has none.
 *
 * `reports()` comes back unordered (zone 55 returned 07:02, 12:03, 10:50 on 2026-08-20), so this
 * takes the max of the page instead of trusting row order.
 */
async function lastActivity(zoneId: number, opts: { ttlMs: number; fresh?: boolean }): Promise<number | null> {
  const res = await wclRequest<ActivityResult>(
    ZONE_ACTIVITY_QUERY,
    { zone: zoneId },
    { ttlMs: opts.ttlMs, refresh: opts.fresh },
  );
  const rows = res.reportData.reports?.data ?? [];
  if (!rows.length) return null;
  return Math.max(...rows.map((r) => r.startTime));
}

/**
 * Pick the live season when WCL leaves several keystone zones unfrozen.
 *
 * WCL does NOT freeze a season's zone the moment the next season opens. On 2026-08-20 both zone 55
 * (Mythic+ Season 2, logs from that morning) and zone 47 (Season 1, nothing newer than 2026-08-10)
 * were unfrozen, so the old "exactly one unfrozen" rule failed loudly through the whole rollover
 * window. It is a steady-state invariant, not a permanent one.
 *
 * Decide on evidence rather than on zone id: the live season is the one people are still logging.
 * Zone ids do happen to increase per season, but that is an assumption about WCL's id allocation,
 * while "which zone got a log most recently" is the actual question being asked.
 *
 * Costs one cheap query per candidate, and only during a rollover; the single-candidate case
 * short-circuits before any of this.
 */
async function pickLiveZone<T extends { id: number; name: string }>(
  candidates: T[],
  opts: { ttlMs: number; fresh?: boolean },
): Promise<T> {
  const scored = await Promise.all(
    candidates.map(async (z) => ({ zone: z, at: await lastActivity(z.id, opts) })),
  );
  const active = scored.filter((s): s is { zone: T; at: number } => s.at != null);
  if (!active.length) {
    throw new Error(
      `Cannot identify the current M+ season: ${candidates.length} unfrozen keystone zones ` +
        `(${candidates.map((z) => `${z.id} ${z.name}`).join(', ')}) and none of them has a single ` +
        `logged report to break the tie. See docs/SPEC-MPLUS-COMPARE.md §3.`,
    );
  }
  active.sort((a, b) => b.at - a.at);
  return active[0]!.zone;
}

export async function getSeason(opts: { fresh?: boolean } = {}): Promise<MplusSeason> {
  const ttlMs = SEASON_TTL_MS;
  const zonesRes = await wclRequest<ZonesResult>(MPLUS_SEASON_QUERY, {}, { ttlMs, refresh: opts.fresh });
  const zones = zonesRes.worldData.zones ?? [];

  const keystoneZones = zones.filter((z) =>
    (z.difficulties ?? []).some((d) => d.id === KEYSTONE_DIFFICULTY_ID),
  );
  const live = keystoneZones.filter((z) => !z.frozen);

  // Zero unfrozen zones means the discovery constant itself stopped holding (a renumbered
  // difficulty, or WCL freezing everything). Nothing to disambiguate, so still fail LOUDLY.
  if (live.length === 0) {
    throw new Error(
      `Cannot identify the current M+ season: found NO unfrozen zone with difficulty ` +
        `${KEYSTONE_DIFFICULTY_ID}, out of ${keystoneZones.length} keystone zones ` +
        `(${zones.length} total). The discovery constant may no longer hold; see ` +
        `docs/SPEC-MPLUS-COMPARE.md §3.`,
    );
  }

  // More than one is the normal season-rollover window, not an anomaly; break the tie on activity.
  const zone = live.length === 1 ? live[0]! : await pickLiveZone(live, { ttlMs, fresh: opts.fresh });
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
