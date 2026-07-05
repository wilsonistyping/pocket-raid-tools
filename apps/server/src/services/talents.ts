import { buildPlayerTalents } from '@raid/core';
import type { PlayerTalents, RaidbotsSpec, TalentTreeView, WclTalentSelection } from '@raid/core';
import { getCache, setCache } from '../cache/db.js';
import { lookupSpell } from './spelldb.js';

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
 * Some Raidbots icon slugs miss the Wowhead CDN: the dataset normalizes game icon names to
 * underscores while the CDN keeps hyphens (e.g. dataset "spell_priest_power_word" vs the CDN's
 * "spell_priest_power-word"), which renders as the letter-fallback badge. Icons are identity
 * data, so re-resolve every node's icon by spell id through the trusted spell DB (Wowhead,
 * SQLite-cached — one lookup per spell per patch, shared with the tooltip path) and keep the
 * dataset slug only where the lookup comes up empty.
 */
async function resolveIcons(talents: PlayerTalents): Promise<void> {
  const trees = [talents.classTree, talents.specTree, talents.heroTree].filter(
    (t): t is TalentTreeView => !!t,
  );
  const ids = new Set<number>();
  for (const tree of trees) {
    for (const n of tree.nodes) {
      if (n.spellId != null) ids.add(n.spellId);
      for (const c of n.choices ?? []) if (c.spellId != null) ids.add(c.spellId);
    }
  }
  const iconById = new Map<number, string>();
  const queue = [...ids];
  await Promise.all(
    Array.from({ length: 8 }, async () => {
      for (let id = queue.pop(); id != null; id = queue.pop()) {
        const spell = await lookupSpell(id);
        if (spell?.icon) iconById.set(id, spell.icon);
      }
    }),
  );
  for (const tree of trees) {
    for (const n of tree.nodes) {
      if (n.spellId != null) n.icon = iconById.get(n.spellId) ?? n.icon;
      for (const c of n.choices ?? []) {
        if (c.spellId != null) c.icon = iconById.get(c.spellId) ?? c.icon;
      }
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
): Promise<PlayerTalents | undefined> {
  if (!specID || !selections?.length) return undefined;
  const specs = await loadDataset();
  const spec = specs?.find((s) => s.specId === specID);
  if (!spec) return undefined;
  const talents = buildPlayerTalents(spec, selections);
  if (talents) await resolveIcons(talents);
  return talents;
}
