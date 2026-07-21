import { getCache, setCache } from '../cache/db.js';

/**
 * Creature -> model display id join from Mythic Dungeon Tools (github.com/Nnoggie/MythicDungeonTools),
 * the community-maintained M+ route addon. Its per-dungeon data files carry a `displayId` for every
 * routed enemy, which keys the Wowhead model-viewer portrait thumb — the only per-creature art
 * source for mobs WCL leaves on the generic "NPC" placeholder (returning-dungeon trash, mostly).
 * A versioned community dataset per the taxonomy convention: fetched live, never from model memory.
 *
 * Everything here is best-effort: any fetch/parse failure resolves to "no data" and the UI keeps
 * its letter-badge fallback. Results are cached in SQLite; misses expire so a dungeon MDT adds
 * later (new season) heals on its own.
 */

const UA =
  'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) prt/0.1';
const REPO = 'Nnoggie/MythicDungeonTools';
const TREE_TTL_MS = 7 * 24 * 60 * 60 * 1000;
const MISS_TTL_MS = 24 * 60 * 60 * 1000;

async function fetchText(url: string): Promise<string> {
  const res = await fetch(url, {
    headers: { 'User-Agent': UA, Accept: '*/*' },
    signal: AbortSignal.timeout(10_000),
  });
  if (!res.ok) throw new Error(`MDT request failed: ${res.status} ${res.statusText}`);
  return res.text();
}

interface Stamped<T> {
  at: number; // epoch ms
  value: T;
}

function readStamped<T>(key: string, ttlMs: number): T | undefined {
  const raw = getCache(key);
  if (raw == null) return undefined;
  try {
    const v = JSON.parse(raw) as Stamped<T>;
    if (typeof v?.at !== 'number' || Date.now() - v.at >= ttlMs) return undefined;
    return v.value;
  } catch {
    return undefined;
  }
}

function writeStamped(key: string, value: unknown): void {
  setCache(key, JSON.stringify({ at: Date.now(), value }));
}

/**
 * "Algeth'ar Academy" -> "algetharacademy": MDT file basenames are the dungeon name minus
 * punctuation; also the join key for `MdtDisplayIds.byName` (callers must use the same form).
 */
export function normalizeName(name: string): string {
  return name.toLowerCase().replace(/[^a-z0-9]/g, '');
}

/** All .lua data file paths in the MDT repo (e.g. "Midnight/Skyreach.lua"), cached for a week. */
async function getDataFilePaths(): Promise<string[]> {
  const key = 'mdt:tree';
  const hit = readStamped<string[]>(key, TREE_TTL_MS);
  if (hit) return hit;
  const body = await fetchText(`https://api.github.com/repos/${REPO}/git/trees/master?recursive=1`);
  const tree = JSON.parse(body) as { tree?: Array<{ path?: string; type?: string }> };
  const paths = (tree.tree ?? [])
    .filter((e) => e.type === 'blob' && /^[^/]+\/[^/]+\.lua$/.test(e.path ?? ''))
    .map((e) => e.path!);
  if (!paths.length) throw new Error('MDT tree listing came back empty');
  writeStamped(key, paths);
  return paths;
}

/** The parsed enemy data of one MDT dungeon file. */
export interface MdtDisplayIds {
  /** Creature id -> display id. */
  byId: Record<number, number>;
  /**
   * Normalized enemy name -> display id, the fallback join: Blizzard ships duplicate creature-id
   * variants of one mob, and WCL can log a variant MDT does not route — the name still matches.
   */
  byName: Record<string, number>;
}

/**
 * Parse an MDT dungeon file's enemies. The serializer emits each enemy as `["name"]`, then
 * `["id"]`, then `["displayId"]` (with other scalar fields between), so a line scan pairing the
 * display id with the most recent name/id is faithful; both are consumed on use so an enemy
 * without a displayId can't mis-pair with the next one.
 */
function parseDisplayIds(lua: string): MdtDisplayIds {
  const byId: Record<number, number> = {};
  const byName: Record<string, number> = {};
  let currentId: number | undefined;
  let currentName: string | undefined;
  for (const line of lua.split('\n')) {
    const name = line.match(/\["name"\]\s*=\s*"([^"]+)"/);
    if (name) {
      currentName = normalizeName(name[1]!);
      continue;
    }
    const id = line.match(/\["id"\]\s*=\s*(\d+)/);
    if (id) {
      currentId = Number(id[1]);
      continue;
    }
    const disp = line.match(/\["displayId"\]\s*=\s*(\d+)/);
    if (disp) {
      const d = Number(disp[1]);
      if (currentId != null && byId[currentId] == null) byId[currentId] = d;
      if (currentName && byName[currentName] == null) byName[currentName] = d;
      currentId = undefined;
      currentName = undefined;
    }
  }
  return { byId, byName };
}

/**
 * Creature id -> display id for one dungeon, by its report name ("Skyreach"). Cached per dungeon;
 * undefined when MDT has no matching data file (non-M+ dungeon, or a brand-new season MDT hasn't
 * shipped yet — the miss expires so it heals).
 */
export async function getDungeonDisplayIds(
  dungeonName: string,
): Promise<MdtDisplayIds | undefined> {
  // v2: value shape gained the byName fallback; the new key orphans v1 rows (harmless, evicted).
  const key = `mdt:displayids:v2:${normalizeName(dungeonName)}`;
  const hit = readStamped<MdtDisplayIds | null>(key, MISS_TTL_MS);
  // A cached hit never expires in practice (display ids are patch-static); reusing the miss TTL
  // for both keeps the read simple and a weekly-ish refetch of a small file is harmless.
  if (hit !== undefined && hit !== null) return hit;
  if (hit === null) return undefined;
  try {
    const paths = await getDataFilePaths();
    const want = normalizeName(dungeonName);
    const path = paths.find((p) => normalizeName(p.split('/')[1]!.replace(/\.lua$/, '')) === want);
    if (!path) {
      writeStamped(key, null);
      return undefined;
    }
    const lua = await fetchText(`https://raw.githubusercontent.com/${REPO}/master/${path}`);
    const map = parseDisplayIds(lua);
    if (!Object.keys(map.byId).length) {
      writeStamped(key, null);
      return undefined;
    }
    writeStamped(key, map);
    return map;
  } catch {
    // Network/parse failure: report it as "no data" but cache nothing, so the next request retries.
    return undefined;
  }
}
