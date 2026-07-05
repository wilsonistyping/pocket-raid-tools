import type { ItemTooltip, SpellCandidate, SpellTooltip } from '@raid/core';
import { getCache, setCache } from '../cache/db.js';

/**
 * Spell identity lookup against a trusted external database (Wowhead) — by id, via Wowhead's
 * tooltip JSON endpoint (`{ name, icon, tooltip }`). We never source spell ids/names from
 * assistant memory (spec §7). Results are cached in SQLite (spell identity is immutable within a
 * patch; clears are cheap).
 */

const UA =
  'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) prtl/0.1';

async function fetchText(url: string): Promise<string> {
  const res = await fetch(url, {
    headers: { 'User-Agent': UA, Accept: '*/*' },
    signal: AbortSignal.timeout(10_000),
  });
  if (!res.ok) throw new Error(`Wowhead request failed: ${res.status} ${res.statusText}`);
  return res.text();
}

/** Resolve one spell by id via Wowhead's tooltip endpoint. Cached; null if not found. */
export async function lookupSpell(id: number): Promise<SpellCandidate | null> {
  const key = `wh:spell:${id}`;
  const cached = getCache(key);
  if (cached != null) {
    const v = JSON.parse(cached) as SpellCandidate | null;
    return v;
  }
  let result: SpellCandidate | null = null;
  try {
    const body = await fetchText(`https://nether.wowhead.com/tooltip/spell/${id}?dataEnv=1&locale=0`);
    const data = JSON.parse(body) as { name?: string; icon?: string; tooltip?: string };
    if (data?.name) {
      result = { id, name: data.name, icon: data.icon || undefined };
    }
  } catch {
    // network/parse failure → treat as not found, but don't cache the miss
    return null;
  }
  setCache(key, JSON.stringify(result));
  return result;
}

/**
 * Resolve an item's identity + rich Wowhead tooltip HTML by item id (M4.0 gear table). WCL gear
 * carries only id/ilvl/icon — the NAME comes from here (trusted external DB, never model memory).
 * `bonusIds` select the exact item variant Wowhead renders (difficulty/track). Cached per
 * id+bonus combination; null if not found.
 */
export async function lookupItemTooltip(id: number, bonusIds: number[] = []): Promise<ItemTooltip | null> {
  const bonus = [...bonusIds].sort((a, b) => a - b).join(':');
  const key = `wh:item:${id}:${bonus}`;
  const cached = getCache(key);
  if (cached != null) return JSON.parse(cached) as ItemTooltip | null;
  let result: ItemTooltip | null = null;
  try {
    const qs = bonus ? `&bonus=${bonus}` : '';
    const body = await fetchText(`https://nether.wowhead.com/tooltip/item/${id}?dataEnv=1&locale=0${qs}`);
    const data = JSON.parse(body) as { name?: string; quality?: number; icon?: string; tooltip?: string };
    if (data?.name && data.tooltip) {
      result = { id, name: data.name, quality: data.quality, icon: data.icon || undefined, tooltip: data.tooltip };
    }
  } catch {
    // network/parse failure → treat as not found, but don't cache the miss
    return null;
  }
  setCache(key, JSON.stringify(result));
  return result;
}

/**
 * Resolve a spell's rich Wowhead tooltip HTML by id (comments.md #14). Same endpoint as
 * {@link lookupSpell}, but keeps the `tooltip` markup for the interactive filter-lane tooltip.
 * Cached; null if not found.
 */
export async function lookupSpellTooltip(id: number): Promise<SpellTooltip | null> {
  const key = `wh:tooltip:${id}`;
  const cached = getCache(key);
  if (cached != null) return JSON.parse(cached) as SpellTooltip | null;
  let result: SpellTooltip | null = null;
  try {
    const body = await fetchText(`https://nether.wowhead.com/tooltip/spell/${id}?dataEnv=1&locale=0`);
    const data = JSON.parse(body) as { name?: string; icon?: string; tooltip?: string };
    if (data?.name && data.tooltip) {
      result = { id, name: data.name, icon: data.icon || undefined, tooltip: data.tooltip };
    }
  } catch {
    // network/parse failure → treat as not found, but don't cache the miss
    return null;
  }
  setCache(key, JSON.stringify(result));
  return result;
}
