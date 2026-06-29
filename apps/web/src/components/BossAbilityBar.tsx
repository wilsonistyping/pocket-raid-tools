import { SpellIcon } from './SpellIcon.js';
import { useSpellTooltip } from './SpellTooltip.js';

/** One distinct boss mechanic in the filter bar: identity + how often / when it was cast. */
export interface BossAbilityChip {
  abilityId: number;
  abilityName: string;
  icon?: string;
  /** Total casts across the encounter (drives the "Most cast" sort + the count badge). */
  count: number;
  /** Earliest cast offset (ms) seen for this ability (drives the "First cast" sort). */
  firstMs: number;
}

/** How the boss-ability chips are ordered. */
export type BossSort = 'count' | 'name' | 'time';

const SORTS: Array<{ key: BossSort; label: string; title: string }> = [
  { key: 'count', label: 'Most cast', title: 'Sort by number of casts' },
  { key: 'name', label: 'Name', title: 'Sort alphabetically' },
  { key: 'time', label: 'First cast', title: 'Sort by first cast time' },
];

interface Props {
  /** Distinct boss mechanics for the encounter. */
  abilities: BossAbilityChip[];
  /** Ids currently hidden from the boss row. */
  hidden: Set<number>;
  sort: BossSort;
  onSort: (s: BossSort) => void;
  /** Toggle a single mechanic's visibility on the boss row. */
  onToggle: (abilityId: number) => void;
  /** Show/hide every mechanic at once (the "Boss" group label). */
  onToggleAll: (abilityIds: number[], makeVisible: boolean) => void;
}

/**
 * A compact (≈75%-height) sibling of the player header for the *boss's* kit (comments.md #11):
 * each mechanic is an icon toggle (filter) with a Wowhead tooltip, and a small control sorts the
 * chips by cast count / name / first-cast. Grayscale chrome, icons carry identity — no color chips.
 */
export function BossAbilityBar({ abilities, hidden, sort, onSort, onToggle, onToggleAll }: Props) {
  const { anchorProps, tooltip } = useSpellTooltip();

  const sorted = [...abilities].sort((a, b) => {
    if (sort === 'name') return a.abilityName.localeCompare(b.abilityName);
    if (sort === 'time') return a.firstMs - b.firstMs;
    return b.count - a.count || a.abilityName.localeCompare(b.abilityName);
  });

  const ids = abilities.map((a) => a.abilityId);
  const anyVisible = ids.some((id) => !hidden.has(id));

  return (
    <div className="boss-bar">
      <button
        className={`boss-bar-label${anyVisible ? '' : ' is-off'}`}
        onClick={() => onToggleAll(ids, !anyVisible)}
        title={anyVisible ? 'Hide all boss abilities' : 'Show all boss abilities'}
      >
        Boss
      </button>

      <div className="boss-bar-icons">
        {sorted.map((a) => {
          const off = hidden.has(a.abilityId);
          return (
            <button
              key={a.abilityId}
              className={`ph-ability boss-chip${off ? ' is-off' : ''}`}
              onClick={() => onToggle(a.abilityId)}
              {...anchorProps(a.abilityId)}
              aria-label={a.abilityName}
            >
              <SpellIcon slug={a.icon} size={24} fallbackColor="#4a4a52" />
              {a.count > 1 && <span className="boss-chip-count">{a.count}</span>}
            </button>
          );
        })}
      </div>

      <div className="boss-bar-sort" role="group" aria-label="Sort boss abilities">
        {SORTS.map((s) => (
          <button
            key={s.key}
            className={sort === s.key ? 'is-active' : ''}
            onClick={() => onSort(s.key)}
            title={s.title}
          >
            {s.label}
          </button>
        ))}
      </div>

      {tooltip}
    </div>
  );
}
