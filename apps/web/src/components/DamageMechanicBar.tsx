import type { DamageMechanic } from '@raid/core';
import { SpellIcon } from './SpellIcon.js';
import { fmtAmount } from '../format.js';

interface Props {
  /** The encounter's damage mechanics, ranked by total (from the server). */
  mechanics: DamageMechanic[];
  /** Mechanic ids currently shown on the timeline. */
  selected: Set<number>;
  /** Toggle a single mechanic on/off. */
  onToggle: (abilityId: number) => void;
  /** Show/hide every mechanic at once (the "Damage" group label). */
  onToggleAll: (abilityIds: number[], makeVisible: boolean) => void;
}

/**
 * The M3.1 mechanic picker — which damage-taken mechanics to plot. A sibling of the boss-ability bar
 * (comments.md #11), reusing its grayscale chrome, but each chip carries the mechanic's name too
 * (damage icons are less recognizable than cooldowns) plus a tooltip with total + victims. Mechanics
 * arrive ranked by total; the marquee ones are pre-selected by the caller.
 */
export function DamageMechanicBar({ mechanics, selected, onToggle, onToggleAll }: Props) {
  const ids = mechanics.map((m) => m.abilityId);
  const anyOn = ids.some((id) => selected.has(id));

  return (
    <div className="boss-bar dmg-bar">
      <button
        className={`boss-bar-label${anyOn ? '' : ' is-off'}`}
        onClick={() => onToggleAll(ids, !anyOn)}
        title={anyOn ? 'Hide all mechanics' : 'Show all mechanics'}
      >
        Damage
      </button>

      <div className="boss-bar-icons dmg-bar-icons">
        {mechanics.map((m) => {
          const off = !selected.has(m.abilityId);
          const players = m.victimCount === 1 ? 'player' : 'players';
          return (
            <button
              key={m.abilityId}
              className={`ph-ability dmg-chip${off ? ' is-off' : ''}`}
              onClick={() => onToggle(m.abilityId)}
              title={`${m.name} · ${fmtAmount(m.total)} to ${m.victimCount} ${players}`}
              aria-label={m.name}
            >
              <SpellIcon slug={m.icon} size={22} fallbackColor="#4a4a52" />
              <span className="dmg-chip-name">{m.name}</span>
            </button>
          );
        })}
      </div>
    </div>
  );
}
