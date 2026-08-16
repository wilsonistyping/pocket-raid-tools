import { SpellIcon } from './SpellIcon.js';
import { useSpellTooltip } from './SpellTooltip.js';
import { ICON, COLOR } from '../tokens.js';

/** One distinct boss mechanic in the filter bar: identity + when it first appears (sort key). */
export interface BossAbilityChip {
  abilityId: number;
  abilityName: string;
  icon?: string;
  /** Earliest cast offset (ms) seen for this ability — orders the chips chronologically. */
  firstMs: number;
}

interface Props {
  /** Distinct boss mechanics for the encounter. */
  abilities: BossAbilityChip[];
  /** Ids currently hidden from the boss row. */
  hidden: Set<number>;
  /** Toggle a single mechanic's visibility on the boss row. */
  onToggle: (abilityId: number) => void;
  /** Show/hide every mechanic at once (the "Boss" group label). */
  onToggleAll: (abilityIds: number[], makeVisible: boolean) => void;
  /** Right-click a chip → the boss-scoped isolate/filter-out menu. */
  onAbilityMenu?: (abilityId: number, name: string, x: number, y: number) => void;
}

/**
 * A compact (≈70%-height) sibling of the player header for the *boss's* kit (comments.md #11):
 * each mechanic is an icon toggle (filter) with a Wowhead tooltip. Chips are ordered by first
 * cast so they read in the order they happen. Grayscale chrome, icons carry identity.
 */
export function BossAbilityBar({ abilities, hidden, onToggle, onToggleAll, onAbilityMenu }: Props) {
  const { anchorProps, tooltip } = useSpellTooltip();

  const sorted = [...abilities].sort(
    (a, b) => a.firstMs - b.firstMs || a.abilityName.localeCompare(b.abilityName),
  );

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
              onContextMenu={
                onAbilityMenu
                  ? (e) => {
                      e.preventDefault();
                      onAbilityMenu(a.abilityId, a.abilityName, e.clientX, e.clientY);
                    }
                  : undefined
              }
              {...anchorProps(a.abilityId)}
              aria-label={a.abilityName}
            >
              <SpellIcon slug={a.icon} size={ICON.md} fallbackColor={COLOR.iconFallback} />
            </button>
          );
        })}
      </div>

      {tooltip}
    </div>
  );
}
