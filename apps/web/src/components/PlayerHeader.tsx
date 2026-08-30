import type { AbilityCategory, LaneKind } from '@raid/core';
import { SpellIcon } from './SpellIcon.js';
import { SpellFilter } from './SpellFilter.js';
import { classColor, classLabel, playerIconSlug, specLabel } from '../wow.js';
import type { RosterMember } from './RosterSidebar.js';
import { ICON } from '../tokens.js';

export interface TrackedAbility {
  abilityId: number;
  abilityName: string;
  category: AbilityCategory;
  lane: LaneKind;
  icon?: string;
  /** False for abilities tracked for this class but not cast this encounter; these are filtered
      out before rendering (never dimmed — on or off only). */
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
  /** Makes the identity block a link to the player's report-wide summary page (M4.0). */
  onIdentityClick?: () => void;
}

const ROLE_LABEL: Record<string, string> = { tank: 'Tank', healer: 'Healer', dps: 'DPS' };

/**
 * Consistency-style selected-player header: identity + the player's whole tracked kit inline
 * (one player's kit is small enough to fit — #user), Lorrgs-style: each category group carries a
 * text micro-label that bulk show/hides it independently (no tab strip). Per-ability toggles work
 * across all categories at once.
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
  onIdentityClick,
}: Props) {
  const color = classColor(member.class);
  // e.g. "Blood Death Knight" (or just "Death Knight" when the player ran multiple specs).
  const specClass = [specLabel(member.spec), classLabel(member.class)].filter(Boolean).join(' ');
  const sub = [member.role ? ROLE_LABEL[member.role] : '', specClass].filter(Boolean).join(' · ');
  const identity = (
    <>
      <SpellIcon slug={playerIconSlug(member.class, member.spec)} size={ICON.xxl} title={specClass} fallbackColor={color} />
      <div className="ph-name-block">
        <div className="ph-name" style={{ color }}>
          {member.name}
        </div>
        <div className="ph-sub">{sub}</div>
      </div>
    </>
  );
  return (
    <div className="player-header">
      {onIdentityClick ? (
        <button
          type="button"
          className="ph-identity ph-identity--link"
          onClick={onIdentityClick}
          title={`${member.name} — player summary`}
        >
          {identity}
        </button>
      ) : (
        <div className="ph-identity">{identity}</div>
      )}

      <SpellFilter
        abilities={abilities}
        hidden={hiddenAbilities}
        onToggleAbility={onToggleAbility}
        onToggleLane={onToggleLane}
        selected={selected}
        onToggleSelect={onToggleSelect}
        onAbilityMenu={onAbilityMenu}
        onLaneMenu={onLaneMenu}
        allTabs
      />
    </div>
  );
}
