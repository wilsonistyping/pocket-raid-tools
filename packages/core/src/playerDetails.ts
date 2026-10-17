import type { Role } from './types.js';

/**
 * One row of WCL's `playerDetails` JSON. A player who changed role during the queried fights
 * appears ONCE PER ROLE BUCKET, and each row's `specs` lists only the specs played in that role.
 * Verified 2026-10-16 on QxhvCpGFWrPL64Rg: a Preservation healer who ran one Augmentation key is
 * listed under `healers` (`specs: [{ spec: 'Preservation', count: 43 }]`) AND under `dps`
 * (`specs: [{ spec: 'Augmentation', count: 1 }]`) with the same `id`.
 */
export interface RawPlayerDetailsEntry {
  id: number;
  /** WCL "Class-Spec" string, e.g. "DeathKnight-Blood" (or just the class when spec is unknown). */
  icon?: string;
  /** Specs played in THIS role bucket; `count` is the number of fights. */
  specs?: Array<string | { spec?: string; count?: number }>;
}

export interface RawPlayerDetailsBuckets<E extends RawPlayerDetailsEntry = RawPlayerDetailsEntry> {
  tanks?: E[];
  healers?: E[];
  dps?: E[];
}

export interface ResolvedPlayerDetail<E extends RawPlayerDetailsEntry = RawPlayerDetailsEntry> {
  /** The role the player spent the most fights in (ties go to tank, then healer, then dps). */
  role: Role;
  /**
   * The spec when only one was played across EVERY bucket; undefined for a spec-swapper so the UI
   * falls back to the class icon (comments.md #21).
   */
  spec?: string;
  /** Every row WCL returned for this player, in bucket order. */
  entries: E[];
}

const BUCKETS: Array<[keyof RawPlayerDetailsBuckets, Role]> = [
  ['tanks', 'tank'],
  ['healers', 'healer'],
  ['dps', 'dps'],
];

/** Spec from a WCL "Class-Spec" icon string ("DeathKnight-Blood" -> "Blood"); spaces stripped. */
export function specFromPlayerIcon(icon?: string): string | undefined {
  if (!icon) return undefined;
  const i = icon.indexOf('-');
  return i >= 0 ? icon.slice(i + 1).replace(/\s+/g, '') : undefined;
}

function specName(s: string | { spec?: string }): string | undefined {
  return (typeof s === 'string' ? s : s?.spec)?.replace(/\s+/g, '') || undefined;
}

/** Fights a row covers: the sum of its spec counts, or 1 when WCL gives no counts. */
function fightCount(e: RawPlayerDetailsEntry): number {
  const n = (e.specs ?? []).reduce((sum, s) => sum + (typeof s === 'string' ? 0 : s?.count ?? 0), 0);
  return n > 0 ? n : 1;
}

/**
 * Merge WCL `playerDetails` into one record per player. Reading the buckets one by one and keeping
 * the last row would make every role-swapper a dps player in the spec they played last.
 */
export function resolvePlayerDetails<E extends RawPlayerDetailsEntry>(
  pd: RawPlayerDetailsBuckets<E> | undefined,
): Map<number, ResolvedPlayerDetail<E>> {
  const rows = new Map<number, Array<{ role: Role; entry: E }>>();
  for (const [bucket, role] of BUCKETS) {
    for (const entry of pd?.[bucket] ?? []) {
      const list = rows.get(entry.id) ?? [];
      list.push({ role, entry });
      rows.set(entry.id, list);
    }
  }

  const out = new Map<number, ResolvedPlayerDetail<E>>();
  for (const [id, list] of rows) {
    let best = list[0]!;
    let bestCount = fightCount(best.entry);
    for (const r of list.slice(1)) {
      const n = fightCount(r.entry);
      if (n > bestCount) {
        best = r;
        bestCount = n;
      }
    }
    const distinct = new Set(
      list.flatMap((r) => (r.entry.specs ?? []).map(specName)).filter((s): s is string => !!s),
    );
    const spec =
      distinct.size > 1 ? undefined : distinct.size === 1 ? [...distinct][0] : specFromPlayerIcon(best.entry.icon);
    out.set(id, { role: best.role, spec, entries: list.map((r) => r.entry) });
  }
  return out;
}
