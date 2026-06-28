import type { SpellCandidate, SpellTooltip } from '@raid/core';
import { getCache, setCache } from '../cache/db.js';

/**
 * Spell identity lookup against a trusted external database (Wowhead) — the source the
 * "add ability" search uses. We never source spell ids/names from assistant memory (spec §7):
 *  - by id   → Wowhead's tooltip JSON endpoint (`{ name, icon, tooltip }`)
 *  - by name → Wowhead's search page, parsing its spell-typed `WH.Gatherer.addData(6, …)` block
 * Results are cached in SQLite (spell identity is immutable within a patch; clears are cheap).
 */

const UA =
  'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) raid-analyst/0.1';

async function fetchText(url: string): Promise<string> {
  const res = await fetch(url, { headers: { 'User-Agent': UA, Accept: '*/*' } });
  if (!res.ok) throw new Error(`Wowhead request failed: ${res.status} ${res.statusText}`);
  return res.text();
}

/** Strip Wowhead's tooltip/description markup down to a short plain-text blurb. */
function stripHtml(s: unknown): string | undefined {
  if (typeof s !== 'string' || !s) return undefined;
  const text = s
    .replace(/<[^>]*>/g, ' ')
    .replace(/&amp;/g, '&')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&#39;/g, "'")
    .replace(/&quot;/g, '"')
    .replace(/\s+/g, ' ')
    .trim();
  if (!text) return undefined;
  return text.length > 160 ? text.slice(0, 157) + '…' : text;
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

/** Extract the spell-typed (`type 6`) Gatherer data object from a Wowhead search page. */
function parseSearchSpells(html: string): SpellCandidate[] {
  const marker = 'WH.Gatherer.addData(6, 1, ';
  const at = html.indexOf(marker);
  if (at < 0) return [];
  const objStart = html.indexOf('{', at);
  if (objStart < 0) return [];

  // Brace-match the JSON object argument, respecting string literals.
  let depth = 0;
  let inStr = false;
  let esc = false;
  let end = -1;
  for (let i = objStart; i < html.length; i++) {
    const ch = html[i];
    if (inStr) {
      if (esc) esc = false;
      else if (ch === '\\') esc = true;
      else if (ch === '"') inStr = false;
      continue;
    }
    if (ch === '"') inStr = true;
    else if (ch === '{') depth++;
    else if (ch === '}' && --depth === 0) {
      end = i + 1;
      break;
    }
  }
  if (end < 0) return [];

  let obj: Record<string, { name_enus?: string; icon?: string; description_enus?: string }>;
  try {
    obj = JSON.parse(html.slice(objStart, end));
  } catch {
    return [];
  }

  // Wowhead exposes internal/placeholder spells (e.g. "[DNT]", "[PH]", "ZZold") — drop them.
  const JUNK = /\[(DNT|PH|NYI|TEST)\]|^ZZ|\bUNUSED\b/i;
  const out: SpellCandidate[] = [];
  for (const [idStr, v] of Object.entries(obj)) {
    const id = Number(idStr);
    const name = v?.name_enus;
    if (!Number.isFinite(id) || !name || JUNK.test(name)) continue;
    out.push({ id, name, icon: v?.icon || undefined, description: stripHtml(v?.description_enus) });
  }
  return out;
}

/** Rank candidates by how closely they match the typed query. */
function rankByQuery(spells: SpellCandidate[], q: string): SpellCandidate[] {
  const ql = q.toLowerCase();
  const score = (n: string) => {
    const nl = n.toLowerCase();
    if (nl === ql) return 0;
    if (nl.startsWith(ql)) return 1;
    if (nl.includes(ql)) return 2;
    return 3;
  };
  return [...spells].sort(
    (a, b) => score(a.name) - score(b.name) || a.name.length - b.name.length || a.name.localeCompare(b.name),
  );
}

/**
 * Search for a spell to add. A numeric query is treated as a spell id (single result);
 * a textual query returns ranked name matches. Capped + cached.
 */
export async function searchSpells(q: string): Promise<SpellCandidate[]> {
  const query = q.trim();
  if (!query) return [];

  // Pure-number query → direct id lookup.
  if (/^\d+$/.test(query)) {
    const spell = await lookupSpell(Number(query));
    return spell ? [spell] : [];
  }

  const key = `wh:search:${query.toLowerCase()}`;
  const cached = getCache(key);
  if (cached != null) return JSON.parse(cached) as SpellCandidate[];

  const html = await fetchText(`https://www.wowhead.com/search?q=${encodeURIComponent(query)}`);
  const ranked = rankByQuery(parseSearchSpells(html), query).slice(0, 30);
  setCache(key, JSON.stringify(ranked));
  return ranked;
}
