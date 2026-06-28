import type { LaneKind } from '@raid/core';
import { SpellIcon } from './SpellIcon.js';
import { CATEGORY_META } from '../categories.js';
import type { TrackedAbility } from './PlayerHeader.js';

interface Props {
  /** Distinct abilities in scope (a player's kit, or a pull's casts), grouped by lane. */
  abilities: TrackedAbility[];
  hidden: Set<number>;
  onToggleAbility: (abilityId: number) => void;
  /** Toggle every ability in a lane on/off at once. */
  onToggleLane: (abilityIds: number[], makeVisible: boolean) => void;
}

const LANE_ORDER: Array<{ kind: LaneKind; label: string }> = [
  { kind: 'defensive', label: 'Defensive' },
  { kind: 'offensive', label: 'Offensive' },
  { kind: 'utility', label: 'Utility' },
];

/**
 * Lorrgs-style "spell selection" filter: real ability icons grouped by lane, each a toggle
 * with a tooltip; the lane label toggles the whole group. No color chips, no pills.
 */
export function SpellFilter({ abilities, hidden, onToggleAbility, onToggleLane }: Props) {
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
              title={anyVisible ? `Hide all ${label}` : `Show all ${label}`}
            >
              {label}
            </button>
            <div className="ph-lane-icons">
              {inLane.map((a) => {
                const off = hidden.has(a.abilityId);
                return (
                  <button
                    key={a.abilityId}
                    className={`ph-ability${off ? ' is-off' : ''}`}
                    onClick={() => onToggleAbility(a.abilityId)}
                    title={`${a.abilityName}${off ? ' (hidden)' : ''}`}
                  >
                    <SpellIcon
                      slug={a.icon}
                      size={26}
                      title={a.abilityName}
                      fallbackColor={CATEGORY_META[a.category].color}
                    />
                  </button>
                );
              })}
            </div>
          </div>
        );
      })}
    </div>
  );
}
