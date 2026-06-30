import { useState } from 'react';
import type { LaneKind } from '@raid/core';
import { UTILITY_SUBTYPES } from '@raid/core';
import { SpellIcon } from './SpellIcon.js';
import { useSpellTooltip } from './SpellTooltip.js';
import { CATEGORY_META } from '../categories.js';
import { classColor, classLabel, playerIconSlug, specLabel } from '../wow.js';
import type { TrackedAbility } from './PlayerHeader.js';

interface Props {
  /** Distinct abilities in scope (a player's kit, or a pull's casts), grouped by lane. */
  abilities: TrackedAbility[];
  hidden: Set<number>;
  onToggleAbility: (abilityId: number) => void;
  /** Toggle every ability in a lane (or sub-group) on/off at once. */
  onToggleLane: (abilityIds: number[], makeVisible: boolean) => void;
  /** Abilities picked for a batch operation (shift-click). */
  selected?: Set<number>;
  /** Shift-click an icon → toggle its membership in the batch selection. */
  onToggleSelect?: (abilityId: number) => void;
  /** Right-click an icon → open the isolate/filter-out menu. */
  onAbilityMenu?: (abilityId: number, name: string, x: number, y: number) => void;
  /** Right-click a lane label → isolate/filter-out the whole lane. */
  onLaneMenu?: (abilityIds: number[], label: string, x: number, y: number) => void;
  /** "Full kit" toggle (#29): when wired, a checkbox docks at the trailing edge of the lane row so
      the control that augments this filter sits with it. Omit to hide the toggle entirely. */
  showUnused?: boolean;
  onToggleUnused?: (value: boolean) => void;
  /**
   * Two-level mode (by-pull): the default view is just the lane buttons (the primary show/hide
   * control); expanding a lane reveals its abilities grouped by class for fine-grained toggling.
   * Off (default) = the flat single-player layout used by the player header.
   */
  collapsible?: boolean;
}

const LANE_ORDER: Array<{ kind: LaneKind; label: string }> = [
  { kind: 'defensive', label: 'Defensive' },
  { kind: 'external', label: 'Externals' },
  { kind: 'raid_dr', label: 'Raid DR' },
  { kind: 'healer', label: 'Healer CDs' },
  { kind: 'offensive', label: 'DPS CDs' },
  { kind: 'consumable', label: 'Consumables' },
  { kind: 'interrupt', label: 'Kicks' },
  { kind: 'utility', label: 'Utility' },
  { kind: 'custom', label: 'Custom added' },
];

/** A class (or shared) sub-group within a lane, for the expanded second level. */
interface ClassGroup {
  key: string;
  label: string;
  color: string;
  icon?: string;
  ids: number[];
  abilities: TrackedAbility[];
}

/** Group a lane's abilities by owning class (shared/class-less last), each sorted spec→name. */
function groupByClass(list: TrackedAbility[]): ClassGroup[] {
  const byClass = new Map<string, TrackedAbility[]>();
  for (const a of list) {
    const key = a.class ?? '';
    const arr = byClass.get(key);
    if (arr) arr.push(a);
    else byClass.set(key, [a]);
  }
  const groups = [...byClass.entries()].map(([cls, abilities]) => ({
    key: cls || 'shared',
    label: cls ? classLabel(cls) : 'Shared',
    color: cls ? classColor(cls) : 'var(--muted)',
    icon: cls ? playerIconSlug(cls) : undefined,
    ids: abilities.map((a) => a.abilityId),
    abilities: [...abilities].sort(
      (x, y) => (x.spec ?? '').localeCompare(y.spec ?? '') || x.abilityName.localeCompare(y.abilityName),
    ),
    _cls: cls,
  }));
  // Real classes alphabetically, then the shared group.
  groups.sort((a, b) => (a._cls ? 0 : 1) - (b._cls ? 0 : 1) || a.label.localeCompare(b.label));
  return groups;
}

/** A spec sub-group within a class group, for the third (spec) disclosure level (#39). */
interface SpecGroup {
  key: string;
  label: string;
  ids: number[];
  abilities: TrackedAbility[];
}

/**
 * Split a class group's abilities by spec for the optional spec-level disclosure (#39): a leading
 * "Class-wide" bucket (abilities with no spec) followed by each spec alphabetically. Lets a player
 * filter by spec (e.g. only Holy Paladin's CDs) rather than the whole class.
 */
function splitBySpec(list: TrackedAbility[]): SpecGroup[] {
  const wide = list.filter((a) => !a.spec);
  const bySpec = new Map<string, TrackedAbility[]>();
  for (const a of list) {
    if (!a.spec) continue;
    const arr = bySpec.get(a.spec);
    if (arr) arr.push(a);
    else bySpec.set(a.spec, [a]);
  }
  const groups: SpecGroup[] = [];
  if (wide.length)
    groups.push({ key: '__wide', label: 'Class-wide', ids: wide.map((a) => a.abilityId), abilities: wide });
  for (const spec of [...bySpec.keys()].sort()) {
    const abilities = bySpec.get(spec)!;
    groups.push({ key: spec, label: specLabel(spec), ids: abilities.map((a) => a.abilityId), abilities });
  }
  return groups;
}

/** True when a class group has at least one spec-specific ability worth a spec-level breakdown. */
const hasSpecs = (g: ClassGroup): boolean => g.abilities.some((a) => a.spec);

/**
 * Group the Utility lane by tactical sub-type instead of by class (#32): Crowd Control, Movement,
 * Dispels, Taunts, Misc, in that order. Each becomes a top-level toggle inside the expanded lane, so
 * enabling e.g. "Dispels" flips every dispel across all classes. Abilities sort by class then name.
 */
function groupBySubtype(list: TrackedAbility[]): ClassGroup[] {
  const groups: ClassGroup[] = [];
  for (const { category, label } of UTILITY_SUBTYPES) {
    const members = list.filter((a) =>
      category === 'utility' ? a.category === 'utility' || a.category === 'other' : a.category === category,
    );
    if (members.length === 0) continue;
    groups.push({
      key: category,
      label,
      // Sub-types aren't class identity, so the header stays grayscale chrome (color = data only).
      color: 'var(--muted)',
      ids: members.map((a) => a.abilityId),
      abilities: [...members].sort(
        (x, y) => (x.class ?? '').localeCompare(y.class ?? '') || x.abilityName.localeCompare(y.abilityName),
      ),
    });
  }
  return groups;
}

/**
 * Lorrgs-style "spell selection" filter: real ability icons grouped by lane, each a toggle with a
 * tooltip; the lane label toggles the whole group. In `collapsible` mode the lanes start collapsed
 * to just their four buttons, and expand into class-grouped detail. No color chips, no pills.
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
  showUnused,
  onToggleUnused,
  collapsible = false,
}: Props) {
  const { anchorProps, tooltip } = useSpellTooltip();
  // Accordion: only one lane's detail is open at a time (#41) — opening another closes the prior.
  const [expanded, setExpanded] = useState<LaneKind | null>(null);
  // Which class groups are broken out into their spec sub-groups (#39). Keyed by class group key;
  // only the open lane's groups render, so keys can't collide across lanes.
  const [expandedClasses, setExpandedClasses] = useState<Set<string>>(new Set());

  // Full-kit toggle (#29), docked at the trailing edge of the lane row it augments.
  const kitToggle = onToggleUnused ? (
    <label
      className="kit-toggle"
      title="Show every tracked ability, including ones not cast (off lists only abilities actually used)"
    >
      <input type="checkbox" checked={!!showUnused} onChange={(e) => onToggleUnused(e.target.checked)} />
      Full kit
    </label>
  ) : null;

  function toggleExpanded(kind: LaneKind) {
    setExpanded((prev) => (prev === kind ? null : kind));
  }

  function toggleClassExpanded(key: string) {
    setExpandedClasses((prev) => {
      const next = new Set(prev);
      next.has(key) ? next.delete(key) : next.add(key);
      return next;
    });
  }

  /** One ability icon toggle (shared by the flat and expanded layouts). */
  const renderIcon = (a: TrackedAbility) => {
    const off = hidden.has(a.abilityId);
    const picked = selected?.has(a.abilityId) ?? false;
    // Consumables are folds of many item variants under one generic identity, so a per-id Wowhead
    // tooltip would name a single variant — use a plain tooltip of the generic name instead (#user).
    const isConsumable = a.category === 'consumable';
    return (
      <button
        key={a.abilityId}
        className={`ph-ability${off ? ' is-off' : ''}${picked ? ' is-picked' : ''}`}
        onClick={(e) =>
          e.shiftKey && onToggleSelect ? onToggleSelect(a.abilityId) : onToggleAbility(a.abilityId)
        }
        onContextMenu={
          onAbilityMenu
            ? (e) => {
                e.preventDefault();
                onAbilityMenu(a.abilityId, a.abilityName, e.clientX, e.clientY);
              }
            : undefined
        }
        // Hover shows the interactive Wowhead tooltip (comments.md #14); consumables show their
        // generic name as a plain tooltip instead.
        {...(isConsumable ? { title: a.abilityName } : anchorProps(a.abilityId))}
        aria-label={a.abilityName}
      >
        <SpellIcon slug={a.icon} size={26} fallbackColor={CATEGORY_META[a.category].color} />
      </button>
    );
  };

  const lanes = LANE_ORDER.map(({ kind, label }) => ({
    kind,
    label,
    inLane: abilities.filter((a) => a.lane === kind),
  })).filter((l) => l.inLane.length > 0);

  // ---- Collapsible (by-pull) two-level layout ----------------------------
  if (collapsible) {
    return (
      <div className="ph-lanes is-collapsible">
        <div className="ph-lane-heads">
          {lanes.map(({ kind, label, inLane }) => {
            const ids = inLane.map((a) => a.abilityId);
            const anyVisible = ids.some((id) => !hidden.has(id));
            const isExpanded = expanded === kind;
            return (
              <div className={`ph-lane-head${isExpanded ? ' is-expanded' : ''}`} key={kind}>
                {/* Left box is the show/hide checkbox; the wide name button expands by class (#44). */}
                <button
                  className={`ph-lane-check${anyVisible ? '' : ' is-off'}`}
                  onClick={() => onToggleLane(ids, !anyVisible)}
                  onContextMenu={
                    onLaneMenu
                      ? (e) => {
                          e.preventDefault();
                          onLaneMenu(ids, label, e.clientX, e.clientY);
                        }
                      : undefined
                  }
                  aria-pressed={anyVisible}
                  title={`${anyVisible ? `Hide all ${label}` : `Show all ${label}`} · right-click to show only these`}
                >
                  {anyVisible ? '✓' : ''}
                </button>
                <button
                  className={`ph-lane-btn${anyVisible ? '' : ' is-off'}`}
                  onClick={() => toggleExpanded(kind)}
                  aria-expanded={isExpanded}
                  title={isExpanded ? `Collapse ${label}` : `Expand ${label} (toggle by class)`}
                >
                  <span className="ph-lane-label">{label}</span>
                  <span className="ph-lane-caret">{isExpanded ? '▾' : '▸'}</span>
                </button>
              </div>
            );
          })}
          {kitToggle}
        </div>

        {lanes
          .filter((l) => l.kind === expanded)
          .map(({ kind, label, inLane }) => {
            // The Utility lane groups by tactical sub-type (CC / Movement / Dispels / Taunts / Misc)
            // so a sub-type toggles across all classes (#32); every other lane groups by class.
            const bySubtype = kind === 'utility';
            const groups = bySubtype ? groupBySubtype(inLane) : groupByClass(inLane);
            return (
              <div className="ph-lane-detail" key={kind}>
                {groups.map((g) => {
                  const gVisible = g.ids.some((id) => !hidden.has(id));
                  // Sub-type headers already read as their own group ("Dispels"); class headers append
                  // the lane name ("Monk Utility") for context.
                  const groupName = bySubtype ? g.label : `${g.label} ${label}`;
                  // A class with spec-specific CDs can break out into per-spec toggle rows (#39); the
                  // utility sub-type groups (and class-wide-only classes) stay flat.
                  const canSpec = !bySubtype && hasSpecs(g);
                  const classOpen = canSpec && expandedClasses.has(g.key);
                  return (
                    <div className={`ph-classgroup${classOpen ? ' is-spec-open' : ''}`} key={g.key}>
                      <div className="ph-classgroup-head">
                        {canSpec && (
                          <button
                            className="ph-class-expand"
                            onClick={() => toggleClassExpanded(g.key)}
                            aria-expanded={classOpen}
                            title={classOpen ? `Collapse ${g.label}` : `Break ${g.label} out by spec`}
                          >
                            {classOpen ? '▾' : '▸'}
                          </button>
                        )}
                        <button
                          className={`ph-classgroup-label${gVisible ? '' : ' is-off'}`}
                          style={{ color: g.color }}
                          onClick={() => onToggleLane(g.ids, !gVisible)}
                          onContextMenu={
                            onLaneMenu
                              ? (e) => {
                                  e.preventDefault();
                                  onLaneMenu(g.ids, groupName, e.clientX, e.clientY);
                                }
                              : undefined
                          }
                          title={`${gVisible ? 'Hide' : 'Show'} ${groupName} · right-click to show only these`}
                        >
                          {g.icon && <SpellIcon slug={g.icon} size={16} fallbackColor={g.color} />}
                          <span>{g.label}</span>
                        </button>
                      </div>
                      {classOpen ? (
                        <div className="ph-specgroups">
                          {splitBySpec(g.abilities).map((sg) => {
                            const sgVisible = sg.ids.some((id) => !hidden.has(id));
                            const sgName = `${sg.label} ${g.label}`;
                            return (
                              <div className="ph-specgroup" key={sg.key}>
                                <button
                                  className={`ph-specgroup-label${sgVisible ? '' : ' is-off'}`}
                                  onClick={() => onToggleLane(sg.ids, !sgVisible)}
                                  onContextMenu={
                                    onLaneMenu
                                      ? (e) => {
                                          e.preventDefault();
                                          onLaneMenu(sg.ids, sgName, e.clientX, e.clientY);
                                        }
                                      : undefined
                                  }
                                  title={`${sgVisible ? 'Hide' : 'Show'} ${sgName} · right-click to show only these`}
                                >
                                  {sg.label}
                                </button>
                                <div className="ph-lane-icons">{sg.abilities.map(renderIcon)}</div>
                              </div>
                            );
                          })}
                        </div>
                      ) : (
                        <div className="ph-lane-icons">{g.abilities.map(renderIcon)}</div>
                      )}
                    </div>
                  );
                })}
              </div>
            );
          })}
        {tooltip}
      </div>
    );
  }

  // ---- Flat layout (player header) ---------------------------------------
  return (
    <div className="ph-lanes">
      {lanes.map(({ kind, label, inLane }) => {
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
              title={`${anyVisible ? `Hide all ${label}` : `Show all ${label}`} · right-click to show only these`}
            >
              {label}
            </button>
            <div className="ph-lane-icons">{inLane.map(renderIcon)}</div>
          </div>
        );
      })}
      {kitToggle}
      {tooltip}
    </div>
  );
}
