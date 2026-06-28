import type { AbilityCategory, LaneKind } from '@raid/core';
import { SpellIcon } from './SpellIcon.js';
import { CATEGORY_META } from '../categories.js';
import { classColor, classIconSlug, classLabel } from '../wow.js';
import type { RosterMember } from './RosterSidebar.js';

export interface TrackedAbility {
  abilityId: number;
  abilityName: string;
  category: AbilityCategory;
  lane: LaneKind;
  icon?: string;
}

interface Props {
  member: RosterMember;
  /** Distinct abilities this player used across the encounter. */
  abilities: TrackedAbility[];
  hiddenAbilities: Set<number>;
  onToggleAbility: (abilityId: number) => void;
}

const LANE_ORDER: Array<{ kind: LaneKind; label: string }> = [
  { kind: 'defensive', label: 'Defensive' },
  { kind: 'offensive', label: 'Offensive' },
  { kind: 'utility', label: 'Utility' },
];

const ROLE_LABEL: Record<string, string> = { tank: 'Tank', healer: 'Healer', dps: 'DPS' };

/**
 * Consistency-style selected-player header: identity + the player's tracked kit grouped by
 * lane. Each ability icon doubles as a per-ability filter (dimmed = hidden on the timeline).
 */
export function PlayerHeader({ member, abilities, hiddenAbilities, onToggleAbility }: Props) {
  const color = classColor(member.class);
  return (
    <div className="player-header">
      <div className="ph-identity">
        <SpellIcon slug={classIconSlug(member.class)} size={40} title={member.class} fallbackColor={color} />
        <div className="ph-name-block">
          <div className="ph-name" style={{ color }}>
            {member.name}
          </div>
          <div className="ph-sub">
            {member.role ? ROLE_LABEL[member.role] : ''}
            {member.role && member.class ? ' · ' : ''}
            {classLabel(member.class)}
          </div>
        </div>
      </div>

      <div className="ph-lanes">
        {LANE_ORDER.map(({ kind, label }) => {
          const inLane = abilities.filter((a) => a.lane === kind);
          if (inLane.length === 0) return null;
          return (
            <div className="ph-lane" key={kind}>
              <span className="ph-lane-label">{label}</span>
              <div className="ph-lane-icons">
                {inLane.map((a) => {
                  const hidden = hiddenAbilities.has(a.abilityId);
                  return (
                    <button
                      key={a.abilityId}
                      className={`ph-ability${hidden ? ' is-off' : ''}`}
                      onClick={() => onToggleAbility(a.abilityId)}
                      title={`${a.abilityName}${hidden ? ' (hidden)' : ''}`}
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
    </div>
  );
}
