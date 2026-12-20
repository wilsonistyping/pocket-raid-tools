import type { Role } from '@raid/core';
import { SpellIcon } from './SpellIcon.js';
import { useBreakpoint } from '../responsive.js';
import { classColor, classLabel, classOrder, playerIconSlug, specLabel, ROLE_GROUPS } from '../wow.js';

export interface RosterMember {
  actorId: number;
  name: string;
  class?: string;
  /** Spec name when single-spec this report; undefined for multi-spec (class-icon fallback). */
  spec?: string;
  /** Hero-talent tree token (from WCL talents); undefined when undetected. */
  heroSpec?: string;
  role?: Role;
}

/** "Blood Death Knight" / "Death Knight" (no spec) for tooltips. */
function playerLabel(cls?: string, spec?: string): string {
  return [specLabel(spec), classLabel(cls)].filter(Boolean).join(' ');
}

interface Props {
  members: RosterMember[];
  selectedActorId: number | null;
  /** `null` selects the "Everyone" entry (only offered when `allOption` is set). */
  onSelect: (actorId: number | null) => void;
  /** Render a leading "Everyone" entry (Deaths section) — selecting it passes `null`. */
  allOption?: boolean;
  /** Raid analysis can render before the optional role query has succeeded. */
  raidAnalysis?: boolean;
}

/**
 * Consistency-style roster: grouped Tanks / Healers / DPS, class-colored names with class
 * icons. Selecting a player drives the across-pulls timeline. In the Deaths section an
 * `allOption` "Everyone" entry sits on top so the list can fall back to the whole raid.
 */
export function RosterSidebar({ members, selectedActorId, onSelect, allOption, raidAnalysis }: Props) {
  // Dense-timeline parity: on phone the roster drops down over 16px-icon timeline labels, so its
  // class icons match them (20px in the desktop rail and the tablet sheet).
  const tier = useBreakpoint();
  const groups = raidAnalysis ? [...ROLE_GROUPS, { role: undefined, label: 'Role unknown' }] : ROLE_GROUPS;
  return (
    <aside className="roster">
      {allOption && (
        <div className="roster-group">
          <button
            className={`roster-row roster-all${selectedActorId == null ? ' is-active' : ''}`}
            onClick={() => onSelect(null)}
            title="Show deaths for the whole raid"
          >
            <span className="roster-all-ic" aria-hidden>
              ≡
            </span>
            <span className="roster-name">Everyone</span>
          </button>
        </div>
      )}
      {groups.map((group) => {
        const inGroup = members
          .filter((m) => m.role === group.role)
          .sort(
            (a, b) =>
              classOrder(a.class).localeCompare(classOrder(b.class)) ||
              (a.spec ?? '').localeCompare(b.spec ?? '') ||
              a.name.localeCompare(b.name),
          );
        if (inGroup.length === 0) return null;
        return (
          <div className="roster-group" key={group.role ?? 'unknown'}>
            <div className="roster-group-label">{group.label}</div>
            {inGroup.map((m) => {
              const color = classColor(m.class);
              const active = m.actorId === selectedActorId;
              return (
                <button
                  key={m.actorId}
                  aria-label={raidAnalysis ? m.name : undefined}
                  className={`roster-row${active ? ' is-active' : ''}`}
                  style={active ? { borderLeftColor: color } : undefined}
                  onClick={() => onSelect(m.actorId)}
                  title={`${m.name} · ${playerLabel(m.class, m.spec)}`}
                >
                  <SpellIcon
                    slug={playerIconSlug(m.class, m.spec)}
                    size={tier === 'phone' ? 16 : 20}
                    title={playerLabel(m.class, m.spec)}
                    fallbackColor={color}
                  />
                  <span className="roster-name" style={{ color }}>
                    {m.name}
                  </span>
                </button>
              );
            })}
          </div>
        );
      })}
      {members.length === 0 && <div className="roster-empty">No players</div>}
    </aside>
  );
}
