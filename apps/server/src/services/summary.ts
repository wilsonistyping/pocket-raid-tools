import { buildPlayerSummary } from '@raid/core';
import type {
  EncounterGroup,
  PlayerEncounterInput,
  PlayerGearItem,
  PlayerLoadout,
  PlayerLoadoutSummary,
  PlayerStatBlock,
  PlayerSummary,
  ReportAbility,
  WclDamageTakenEntry,
  WclEvent,
  WclTalentSelection,
} from '@raid/core';
import { getEnchantNames } from './enchants.js';
import { getPlayerTalents } from './talents.js';
import { wclRequest } from '../wcl/client.js';
import { DAMAGE_TAKEN_TABLE_QUERY } from '../wcl/queries.js';
import { loadAbilityMap } from '../cache/db.js';
import { getReportMeta } from './report.js';
import { fetchEvents, getRoleMap, getEncounterCooldowns } from './cooldowns.js';
import { getEncounterDeaths } from './deaths.js';

interface DamageTableResult {
  reportData: {
    report: { table: { data?: { entries?: WclDamageTakenEntry[] } } | null } | null;
  };
}

/** Raw `combatantinfo` event fields we read (probed live 2026-07-03; loosely typed like WclEvent). */
interface CombatantInfoEvent extends WclEvent {
  specID?: number;
  /** Selected talents as { id: entryId, rank, nodeID } — mapped to trees via the dataset. */
  talentTree?: WclTalentSelection[];
  gear?: Array<{
    id: number;
    quality?: number;
    icon?: string;
    itemLevel?: number;
    permanentEnchant?: number;
    bonusIDs?: number[];
    gems?: Array<{ id: number }>;
    setID?: number;
  }>;
  strength?: number;
  agility?: number;
  intellect?: number;
  stamina?: number;
  critMelee?: number;
  critRanged?: number;
  critSpell?: number;
  hasteMelee?: number;
  hasteRanged?: number;
  hasteSpell?: number;
  mastery?: number;
  versatilityDamageDone?: number;
  leech?: number;
  avoidance?: number;
  speed?: number;
}

/** Drop the file extension from a WCL icon name to get a Wowhead CDN slug. */
function iconSlug(icon?: string): string | undefined {
  if (!icon) return undefined;
  return icon.replace(/\.(jpg|jpeg|png|gif)$/i, '');
}

/**
 * Map a raw combatantinfo event to the §1a loadout snapshot. Primary stat and crit/haste variants
 * are picked as the max of their per-flavor fields — the geared stat dwarfs the off-stats, so the
 * pick is data-driven rather than a per-class table from model memory.
 */
function toLoadout(
  e: CombatantInfoEvent,
  pullNumber: number,
  encounterID: number,
  encounterName: string,
): PlayerLoadout {
  const str = e.strength ?? 0;
  const agi = e.agility ?? 0;
  const int = e.intellect ?? 0;
  const primary = Math.max(str, agi, int);
  const primaryLabel: PlayerStatBlock['primaryLabel'] =
    primary === int ? 'Intellect' : primary === agi ? 'Agility' : 'Strength';

  const gear: PlayerGearItem[] = (e.gear ?? [])
    .map((g, slot) => ({
      id: g.id,
      slot,
      itemLevel: g.itemLevel ?? 0,
      quality: g.quality,
      icon: iconSlug(g.icon),
      enchantId: g.permanentEnchant,
      gemIds: g.gems?.length ? g.gems.map((gem) => gem.id) : undefined,
      bonusIds: g.bonusIDs?.length ? g.bonusIDs : undefined,
      setId: g.setID,
    }))
    .filter((g) => g.id > 0);

  // Shirts/tabards report ilvl <= 1 and would drag the mean; WCL excludes them too.
  const ranked = gear.filter((g) => g.itemLevel > 1);
  const avgItemLevel = ranked.length
    ? Math.round((ranked.reduce((n, g) => n + g.itemLevel, 0) / ranked.length) * 10) / 10
    : 0;

  return {
    pullNumber,
    encounterID,
    encounterName,
    avgItemLevel,
    stats: {
      primary,
      primaryLabel,
      stamina: e.stamina ?? 0,
      crit: Math.max(e.critMelee ?? 0, e.critRanged ?? 0, e.critSpell ?? 0),
      haste: Math.max(e.hasteMelee ?? 0, e.hasteRanged ?? 0, e.hasteSpell ?? 0),
      mastery: e.mastery ?? 0,
      versatility: e.versatilityDamageDone ?? 0,
      leech: e.leech ?? 0,
      avoidance: e.avoidance ?? 0,
      speed: e.speed ?? 0,
    },
    gear,
  };
}

type PullSnapshots = Map<number, { equipped?: CombatantInfoEvent; partial?: CombatantInfoEvent }>;

/** Read the whole encounter so every player and the death analysis share the same cache key. */
async function snapshotsByPull(code: string, actorId: number, encounter: EncounterGroup, fresh: boolean) {
  const fightIDs = encounter.pulls.map((f) => f.id);
  const start = encounter.pulls[0]!.startTime;
  const end = Math.max(...encounter.pulls.map((f) => f.endTime));
  const events = await fetchEvents(code, fightIDs, start, end, 'CombatantInfo', null, fresh) as CombatantInfoEvent[];
  const snapshots: PullSnapshots = new Map();
  for (const event of events) {
    if (event.sourceID !== actorId) continue;
    const id = event.fight ?? encounter.pulls.find((p) =>
      p.startTime <= event.timestamp && event.timestamp <= p.endTime)?.id;
    if (id == null) continue;
    const byKind = snapshots.get(id) ?? {};
    const kind = event.gear?.some((item) => item.id > 0) ? 'equipped' : 'partial';
    const previous = byKind[kind];
    if (!previous || event.timestamp >= previous.timestamp) byKind[kind] = event;
    snapshots.set(id, byKind);
  }
  return snapshots;
}

/** A raid can return to a boss, so search attended pulls in report order, newest first. */
async function getLoadout(
  code: string,
  actorId: number,
  attended: EncounterGroup[],
  abilities: ReportAbility[],
  fresh: boolean,
): Promise<PlayerLoadout | undefined> {
  const pulls = attended.flatMap((encounter) =>
    encounter.pulls.map((pull, index) => ({ encounter, pull, pullNumber: index + 1 })),
  ).filter(({ pull }) => pull.friendlyPlayers?.includes(actorId))
    .sort((a, b) => b.pull.startTime - a.pull.startTime);

  const snapshots = new Map<EncounterGroup, PullSnapshots>();
  let selected: { event: CombatantInfoEvent; encounter: EncounterGroup; pullNumber: number } | undefined;
  for (const { encounter, pull, pullNumber } of pulls) {
    let byPull = snapshots.get(encounter);
    if (!byPull) {
      byPull = await snapshotsByPull(code, actorId, encounter, fresh);
      snapshots.set(encounter, byPull);
    }
    const snapshot = byPull.get(pull.id);
    if (snapshot?.equipped) {
      selected = { event: snapshot.equipped, encounter, pullNumber };
      break;
    }
    // Keep stats and talents when no attended pull has gear.
    if (snapshot?.partial) selected ??= { event: snapshot.partial, encounter, pullNumber };
  }
  if (!selected) return undefined;

  const { event, encounter, pullNumber } = selected;
  const loadout = toLoadout(event, pullNumber, encounter.encounterID, encounter.name);
  const enchantIds = loadout.gear.map((g) => g.enchantId).filter((id): id is number => id != null);
  const [talents, enchantNames] = await Promise.all([
    getPlayerTalents(event.specID, event.talentTree, abilities),
    getEnchantNames(enchantIds),
  ]);
  loadout.talents = talents;
  for (const g of loadout.gear) {
    if (g.enchantId != null) g.enchantName = enchantNames.get(g.enchantId);
  }
  return loadout;
}

/** The player's victim entry from the M3 DamageTaken table (cache-shared with the mechanics view). */
async function getDamageEntry(
  code: string,
  encounter: EncounterGroup,
  actorId: number,
  fresh: boolean,
): Promise<WclDamageTakenEntry | undefined> {
  const fightIDs = encounter.pulls.map((f) => f.id);
  const start = Math.min(...encounter.pulls.map((f) => f.startTime));
  const end = Math.max(...encounter.pulls.map((f) => f.endTime));
  const res = await wclRequest<DamageTableResult>(
    DAMAGE_TAKEN_TABLE_QUERY,
    { code, start, end, fightIDs },
    { refresh: fresh },
  );
  return (res.reportData.report?.table?.data?.entries ?? []).find((v) => v.id === actorId);
}

/**
 * M4.0: the report-wide Player Summary (docs/SPEC-PLAYER-SUMMARY.md). Composes the cached
 * per-encounter payloads the individual views already fetch — cooldown timeline, death list,
 * DamageTaken table — plus the CombatantInfo loadout snapshot (§1a). The player page skips
 * the encounter payloads. Both modes read finished reports without a `fresh` option (§3).
 */
export function getPlayerSummary(
  code: string, actorId: number, opts?: { loadoutOnly: false },
): Promise<PlayerSummary>;
export function getPlayerSummary(
  code: string, actorId: number, opts: { loadoutOnly: boolean },
): Promise<PlayerLoadoutSummary>;
export async function getPlayerSummary(
  code: string, actorId: number, { loadoutOnly = false } = {},
): Promise<PlayerSummary | PlayerLoadoutSummary> {
  const fresh = false;
  // Keep the full summary's request order, including on reports without upload counters.
  const meta = await getReportMeta(code, { includeAffixes: !loadoutOnly });
  const actor = meta.actors.find((a) => a.id === actorId && a.type === 'Player');
  if (!actor) throw new Error(`Player ${actorId} not found in report ${code}`);

  const attended = meta.encounters.filter((e) =>
    e.pulls.some((p) => (p.friendlyPlayers ?? []).includes(actorId)),
  );

  const allFightIDs = meta.encounters.flatMap((e) => e.pulls.map((f) => f.id));
  const [roleMap, loadout, encounterInputs] = await Promise.all([
    // Role uses grouped encounters, while report-wide spec also covers trash in the original order.
    getRoleMap(code, allFightIDs, fresh),
    getLoadout(code, actorId, attended, meta.abilities, fresh),
    loadoutOnly ? undefined : Promise.all(
      attended.map(async (enc): Promise<PlayerEncounterInput> => {
        const [timeline, deaths, damageEntry] = await Promise.all([
          getEncounterCooldowns(code, enc.encounterID, { difficulty: enc.difficulty ?? undefined }),
          getEncounterDeaths(code, enc.encounterID, { difficulty: enc.difficulty ?? undefined }),
          getDamageEntry(code, enc, actorId, fresh),
        ]);
        return {
          timeline,
          difficulty: enc.difficulty ?? undefined,
          deaths: deaths.deaths,
          damageEntry,
        };
      }),
    ),
  ]);

  const player = {
    name: actor.name,
    class: actor.subType,
    spec: actor.spec,
    heroSpec: actor.heroSpec,
    role: roleMap.get(actorId),
  };
  if (encounterInputs === undefined) return { actorId, ...player, loadout };

  return buildPlayerSummary({
    actor: { id: actor.id, ...player },
    taxonomy: [...loadAbilityMap().values()],
    encounters: encounterInputs,
    loadout,
  });
}
