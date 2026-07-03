import type { AbilityCategory, LaneKind } from '@raid/core';
import { SpellIcon } from './SpellIcon.js';
import { SpellFilter, type PullTab } from './SpellFilter.js';
import { classColor, classLabel, playerIconSlug, specLabel } from '../wow.js';
import type { RosterMember } from './RosterSidebar.js';

export interface TrackedAbility {
  abilityId: number;
  abilityName: string;
  category: AbilityCategory;
  lane: LaneKind;
  icon?: string;
  /** False for abilities tracked for this class but not cast this encounter; the "Show all
      abilities" toggle (#29/#48) decides whether these are listed (never dimmed — on or off only). */
  used?: boolean;
  /** Owning class token (e.g. "Monk"); undefined for shared/racial/item abilities. Drives the
      class grouping in the by-pull filter's expanded (second-level) view. */
  class?: string;
  /** Spec token when the ability is spec-specific; orders abilities within a class group. */
  spec?: string;
}

interface Props {
  member: RosterMember;
  /** Distinct abilities this player used across the encounter. */
  abilities: TrackedAbility[];
  hiddenAbilities: Set<number>;
  onToggleAbility: (abilityId: number) => void;
  onToggleLane: (abilityIds: number[], makeVisible: boolean) => void;
  selected?: Set<number>;
  onToggleSelect?: (abilityId: number) => void;
  onAbilityMenu?: (abilityId: number, name: string, x: number, y: number) => void;
  onLaneMenu?: (abilityIds: number[], label: string, x: number, y: number) => void;
  /** "Show all abilities" toggle (#29/#48), rendered inside the spell-selection filter it augments. */
  showUnused?: boolean;
  onToggleUnused?: (value: boolean) => void;
  /** Single-select category tab (behavior parity with the by-pull view): one category shown at a
      time, the class/spec refinement folded behind Refine. */
  activeTab: PullTab | null;
  onSelectTab: (key: PullTab) => void;
}

const ROLE_LABEL: Record<string, string> = { tank: 'Tank', healer: 'Healer', dps: 'DPS' };

/**
 * Consistency-style selected-player header: identity + the player's tracked kit behind the same
 * single-select category tabs as the by-pull view (filter behavior parity); Refine opens the
 * per-ability toggles within the active category.
 */
export function PlayerHeader({
  member,
  abilities,
  hiddenAbilities,
  onToggleAbility,
  onToggleLane,
  selected,
  onToggleSelect,
  onAbilityMenu,
  onLaneMenu,
  showUnused,
  onToggleUnused,
  activeTab,
  onSelectTab,
}: Props) {
  const color = classColor(member.class);
  // e.g. "Blood Death Knight" (or just "Death Knight" when the player ran multiple specs).
  const specClass = [specLabel(member.spec), classLabel(member.class)].filter(Boolean).join(' ');
  const sub = [member.role ? ROLE_LABEL[member.role] : '', specClass].filter(Boolean).join(' · ');
  return (
    <div className="player-header">
      <div className="ph-identity">
        <SpellIcon slug={playerIconSlug(member.class, member.spec)} size={40} title={specClass} fallbackColor={color} />
        <div className="ph-name-block">
          <div className="ph-name" style={{ color }}>
            {member.name}
          </div>
          <div className="ph-sub">{sub}</div>
        </div>
      </div>

      <SpellFilter
        abilities={abilities}
        hidden={hiddenAbilities}
        onToggleAbility={onToggleAbility}
        onToggleLane={onToggleLane}
        selected={selected}
        onToggleSelect={onToggleSelect}
        onAbilityMenu={onAbilityMenu}
        onLaneMenu={onLaneMenu}
        showUnused={showUnused}
        onToggleUnused={onToggleUnused}
        tabbed
        activeTab={activeTab}
        onSelectTab={onSelectTab}
      />
    </div>
  );
}
