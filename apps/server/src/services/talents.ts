import { buildPlayerTalents } from '@raid/core';
import type { PlayerTalents, RaidbotsSpec, ReportAbility, WclTalentSelection } from '@raid/core';
import { markUpstream } from '../builtResponses.js';
import { getCache, setCache } from '../cache/db.js';

/**
 * Trait-tree dataset for the M4.0 talent render: Raidbots' public talents.json (a versioned
 * community dataset — the approved source for tree structure per CLAUDE.md; WCL only reports
 * node/entry ids + ranks). Cached in SQLite with a TTL so a patch's tree changes flow through
 * within a day, plus an in-process memo for the request path.
 */

const DATASET_URL = 'https://www.raidbots.com/static/data/live/talents.json';
const CACHE_KEY = 'raidbots:talents:live';
const TTL_MS = 24 * 60 * 60 * 1000;

interface StoredDataset {
  fetchedAt: number;
  specs: RaidbotsSpec[];
}

let memo: StoredDataset | null = null;
let inFlight: Promise<RaidbotsSpec[] | null> | null = null;

async function loadDataset(): Promise<RaidbotsSpec[] | null> {
  const now = Date.now();
  if (memo && now - memo.fetchedAt < TTL_MS) return memo.specs;
  markUpstream();
  inFlight ??= readDataset(now).finally(() => {
    inFlight = null;
  });
  return inFlight;
}

async function readDataset(now: number): Promise<RaidbotsSpec[] | null> {
  const cached = getCache(CACHE_KEY);
  if (cached) {
    try {
      const stored = JSON.parse(cached) as StoredDataset;
      if (now - stored.fetchedAt < TTL_MS) {
        memo = stored;
        return stored.specs;
      }
    } catch {
      /* corrupt cache → refetch */
    }
  }

  try {
    const res = await fetch(DATASET_URL, {
      headers: { Accept: 'application/json' },
      signal: AbortSignal.timeout(15_000),
    });
    if (!res.ok) throw new Error(`talents.json ${res.status}`);
    const specs = (await res.json()) as RaidbotsSpec[];
    if (!Array.isArray(specs) || !specs.length) throw new Error('talents.json: unexpected shape');
    memo = { fetchedAt: now, specs };
    setCache(CACHE_KEY, JSON.stringify(memo));
    return specs;
  } catch {
    // Network failure: fall back to a stale cache rather than dropping the band entirely.
    if (cached) {
      try {
        const stored = JSON.parse(cached) as StoredDataset;
        memo = { ...stored, fetchedAt: now }; // don't re-hit the network every request
        return stored.specs;
      } catch {
        /* fall through */
      }
    }
    return null;
  }
}

/**
 * Take each talent's icon from the report where it has one. Some of the dataset's icon names miss
 * the icon CDN: it writes "void_blast" for "void-blast", and it trails renames on patch day. WCL's
 * names are the CDN's, so match by spell id, then by file name with the separators ignored.
 */
function useReportIcons(talents: PlayerTalents, abilities: ReportAbility[]): void {
  const byId = new Map<number, string>();
  const byName = new Map<string, string>();
  const plain = (icon: string) => icon.toLowerCase().replace(/[-_]+/g, '_');
  for (const { gameID, icon } of abilities) {
    if (!icon) continue;
    byId.set(gameID, icon);
    byName.set(plain(icon), icon);
  }
  const resolve = (entry: { spellId?: number; icon?: string }) => {
    entry.icon =
      byId.get(entry.spellId ?? 0) ?? (entry.icon && byName.get(plain(entry.icon))) ?? entry.icon;
  };
  for (const tree of [talents.classTree, talents.specTree, talents.heroTree]) {
    for (const node of tree?.nodes ?? []) {
      resolve(node);
      node.choices?.forEach(resolve);
    }
  }
}

/**
 * Map a player's WCL talent selections onto the dataset tree for their spec. Best-effort: any
 * miss (no dataset, unknown specID, version mismatch) returns undefined and the UI omits the
 * talents band — never a fabricated tree.
 */
export async function getPlayerTalents(
  specID: number | undefined,
  selections: WclTalentSelection[] | undefined,
  abilities: ReportAbility[],
): Promise<PlayerTalents | undefined> {
  if (!specID || !selections?.length) return undefined;
  const specs = await loadDataset();
  const spec = specs?.find((s) => s.specId === specID);
  if (!spec) return undefined;
  const talents = buildPlayerTalents(spec, selections);
  if (talents) useReportIcons(talents, abilities);
  return talents;
}
