import type { LaneKind } from '@raid/core';
import { SpellIcon } from './SpellIcon.js';
import { useSpellTooltip } from './SpellTooltip.js';
import { CATEGORY_META } from '../categories.js';
import type { TrackedAbility } from './PlayerHeader.js';

interface Props {
  /** Distinct abilities in scope (a player's kit, or a pull's casts), grouped by lane. */
  abilities: TrackedAbility[];
  hidden: Set<number>;
  onToggleAbility: (abilityId: number) => void;
  /** Toggle every ability in a lane on/off at once. */
  onToggleLane: (abilityIds: number[], makeVisible: boolean) => void;
  /** Abilities picked for a batch operation (shift-click). */
  selected?: Set<number>;
  /** Shift-click an icon → toggle its membership in the batch selection. */
  onToggleSelect?: (abilityId: number) => void;
  /** Right-click an icon → open the isolate/filter-out menu. */
  onAbilityMenu?: (abilityId: number, name: string, x: number, y: number) => void;
  /** Right-click a lane label → isolate/filter-out the whole lane. */
  onLaneMenu?: (abilityIds: number[], label: string, x: number, y: number) => void;
}

const LANE_ORDER: Array<{ kind: LaneKind; label: string }> = [
  { kind: 'defensive', label: 'Defensive' },
  { kind: 'offensive', label: 'Cooldowns' },
  { kind: 'interrupt', label: 'Interrupt' },
  { kind: 'utility', label: 'Utility' },
  { kind: 'custom', label: 'Custom added' },
];

/**
 * Lorrgs-style "spell selection" filter: real ability icons grouped by lane, each a toggle
 * with a tooltip; the lane label toggles the whole group. No color chips, no pills.
 */
export function SpellFilter({
  abilities,
  hidden,
  onToggleAbility,
  onToggleLane,
  selected,
  onToggleSelect,
  onAbilityMenu,
  onLaneMenu,
}: Props) {
  const { anchorProps, tooltip } = useSpellTooltip();

  return (
    <div className="ph-lanes">
      {LANE_ORDER.map(({ kind, label }) => {
        const inLane = abilities.filter((a) => a.lane === kind);
        if (inLane.length === 0) return null;
        const ids = inLane.map((a) => a.abilityId);
        const anyVisible = ids.some((id) => !hidden.has(id));
        return (
          <div className="ph-lane" key={kind}>
            <button
              className={`ph-lane-label${anyVisible ? '' : ' is-off'}`}
              onClick={() => onToggleLane(ids, !anyVisible)}
              onContextMenu={
                onLaneMenu
                  ? (e) => {
                      e.preventDefault();
                      onLaneMenu(ids, label, e.clientX, e.clientY);
                    }
                  : undefined
              }
              title={`${anyVisible ? `Hide all ${label}` : `Show all ${label}`} · right-click to isolate`}
            >
              {label}
            </button>
            <div className="ph-lane-icons">
              {inLane.map((a) => {
                const off = hidden.has(a.abilityId);
                const picked = selected?.has(a.abilityId) ?? false;
                return (
                  <button
                    key={a.abilityId}
                    className={`ph-ability${off ? ' is-off' : ''}${picked ? ' is-picked' : ''}${
                      a.used === false ? ' is-unused' : ''
                    }`}
                    onClick={(e) =>
                      e.shiftKey && onToggleSelect
                        ? onToggleSelect(a.abilityId)
                        : onToggleAbility(a.abilityId)
                    }
                    onContextMenu={
                      onAbilityMenu
                        ? (e) => {
                            e.preventDefault();
                            onAbilityMenu(a.abilityId, a.abilityName, e.clientX, e.clientY);
                          }
                        : undefined
                    }
                    // Hover shows the interactive Wowhead tooltip (comments.md #14).
                    {...anchorProps(a.abilityId)}
                    aria-label={a.abilityName}
                  >
                    <SpellIcon
                      slug={a.icon}
                      size={26}
                      fallbackColor={CATEGORY_META[a.category].color}
                    />
                  </button>
                );
              })}
            </div>
          </div>
        );
      })}
      {tooltip}
    </div>
  );
}
