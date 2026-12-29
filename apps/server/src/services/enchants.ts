import { markUpstream } from '../builtResponses.js';
import { getCache, setCache } from '../cache/db.js';

/**
 * Enchant id → display name for the M4.0 gear table: Raidbots' public enchantments.json (a
 * versioned community dataset, the approved source per CLAUDE.md — WCL only reports the
 * permanentEnchant id). Same caching shape as the talents dataset: SQLite with a TTL so patch
 * changes flow through within a day, plus an in-process memo for the request path.
 */

const DATASET_URL = 'https://www.raidbots.com/static/data/live/enchantments.json';
const CACHE_KEY = 'raidbots:enchantments:live';
const TTL_MS = 24 * 60 * 60 * 1000;

interface RaidbotsEnchant {
  id: number;
  /** e.g. "Enchant Helm - Empowered Rune of Avoidance 2" (crafting-quality suffix included). */
  displayName?: string;
  baseDisplayName?: string;
}

interface StoredDataset {
  fetchedAt: number;
  enchants: RaidbotsEnchant[];
}

let memo: { fetchedAt: number; byId: Map<number, string> } | null = null;
let inFlight: Promise<Map<number, string> | null> | null = null;

function index(stored: StoredDataset): Map<number, string> {
  return new Map(
    stored.enchants
      .filter((e) => e.displayName || e.baseDisplayName)
      .map((e) => [e.id, (e.displayName ?? e.baseDisplayName)!]),
  );
}

async function loadDataset(): Promise<Map<number, string> | null> {
  const now = Date.now();
  if (memo && now - memo.fetchedAt < TTL_MS) return memo.byId;
  markUpstream();
  inFlight ??= readDataset(now).finally(() => {
    inFlight = null;
  });
  return inFlight;
}

async function readDataset(now: number): Promise<Map<number, string> | null> {
  const cached = getCache(CACHE_KEY);
  if (cached) {
    try {
      const stored = JSON.parse(cached) as StoredDataset;
      if (now - stored.fetchedAt < TTL_MS) {
        memo = { fetchedAt: stored.fetchedAt, byId: index(stored) };
        return memo.byId;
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
    if (!res.ok) throw new Error(`enchantments.json ${res.status}`);
    const enchants = (await res.json()) as RaidbotsEnchant[];
    if (!Array.isArray(enchants) || !enchants.length) {
      throw new Error('enchantments.json: unexpected shape');
    }
    const stored: StoredDataset = { fetchedAt: now, enchants };
    setCache(CACHE_KEY, JSON.stringify(stored));
    memo = { fetchedAt: now, byId: index(stored) };
    return memo.byId;
  } catch {
    // Network failure: fall back to a stale cache rather than dropping enchant names entirely.
    if (cached) {
      try {
        const stored = JSON.parse(cached) as StoredDataset;
        memo = { fetchedAt: now, byId: index(stored) }; // don't re-hit the network every request
        return memo.byId;
      } catch {
        /* fall through */
      }
    }
    return null;
  }
}

/** Display name for a permanentEnchant id; undefined when the dataset misses (UI shows nothing). */
export async function getEnchantNames(ids: number[]): Promise<Map<number, string>> {
  const out = new Map<number, string>();
  if (!ids.length) return out;
  const byId = await loadDataset();
  if (!byId) return out;
  for (const id of ids) {
    const name = byId.get(id);
    if (name) out.set(id, name);
  }
  return out;
}
