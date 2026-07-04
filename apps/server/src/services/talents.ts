import { buildPlayerTalents } from '@raid/core';
import type { PlayerTalents, RaidbotsSpec, WclTalentSelection } from '@raid/core';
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

async function loadDataset(): Promise<RaidbotsSpec[] | null> {
  const now = Date.now();
  if (memo && now - memo.fetchedAt < TTL_MS) return memo.specs;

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
    const res = await fetch(DATASET_URL, { headers: { Accept: 'application/json' } });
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
 * Map a player's WCL talent selections onto the dataset tree for their spec. Best-effort: any
 * miss (no dataset, unknown specID, version mismatch) returns undefined and the UI omits the
 * talents band — never a fabricated tree.
 */
export async function getPlayerTalents(
  specID: number | undefined,
  selections: WclTalentSelection[] | undefined,
): Promise<PlayerTalents | undefined> {
  if (!specID || !selections?.length) return undefined;
  const specs = await loadDataset();
  const spec = specs?.find((s) => s.specId === specID);
  if (!spec) return undefined;
  return buildPlayerTalents(spec, selections);
}
