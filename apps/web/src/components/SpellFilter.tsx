import { useEffect, useRef, useState, type ReactNode } from 'react';
import type { LaneKind } from '@raid/core';
import { UTILITY_SUBTYPES } from '@raid/core';
import { SpellIcon } from './SpellIcon.js';
import { useSpellTooltip } from './SpellTooltip.js';
import { CATEGORY_META } from '../categories.js';
import { classColor, classLabel, playerIconSlug, specLabel } from '../wow.js';
import type { TrackedAbility } from './PlayerHeader.js';
import { useLongPress } from '../hooks/useLongPress.js';
import { usePointerKind } from '../responsive.js';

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
  /**
   * Single-select tab mode (by-pull): instead of multiselect lane checkboxes, each category is a tab
   * and exactly one is shown at a time. `activeTab`/`onSelectTab` drive which one (see `PULL_TABS`;
   * a tab may span several lanes — those get an All/lane segment). Within the active tab the
   * class/spec refinement still works. Takes precedence over `collapsible`.
   */
  tabbed?: boolean;
  activeTab?: PullTab | null;
  onSelectTab?: (key: PullTab) => void;
  /**
   * Touch-sheet variant of the tabbed layout (rendered inside the FilterSlot sheet): the category
   * tabs stay on the collapsed bar, so the sheet holds only what the bar can't — the lane segment,
   * the "Show all abilities" toggle, and the class/spec refinement, always expanded (no Refine
   * disclosure inside a surface that already is the disclosure).
   */
  sheetVariant?: boolean;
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

/** By-pull category tabs (#48: fewer, broader tabs — progressive disclosure over density).
 *  A tab may fold several lanes: **Cooldowns** = Healer + DPS burst, **Externals** = single
 *  target externals + raid-wide DR, **Misc** = kicks + utility (the second layer). Multi-lane tabs
 *  declare `segments` so the lane controls render an All/lane drill-down segment. */
export type PullTab =
  | 'defensive'
  | 'cooldowns'
  | 'consumable'
  | 'external_dr'
  | 'misc'
  | 'custom';

export const PULL_TABS: ReadonlyArray<{
  key: PullTab;
  label: string;
  lanes: LaneKind[];
  /** Per-lane drill-down for multi-lane tabs; an implicit "All" leads the segment. */
  segments?: ReadonlyArray<{ key: LaneKind; label: string; hint: string }>;
}> = [
  { key: 'defensive', label: 'Defensive', lanes: ['defensive'] },
  {
    key: 'cooldowns',
    label: 'Cooldowns',
    lanes: ['healer', 'offensive'],
    segments: [
      { key: 'healer', label: 'Healer', hint: 'Healer cooldowns only' },
      { key: 'offensive', label: 'DPS', hint: 'DPS cooldowns only' },
    ],
  },
  { key: 'consumable', label: 'Consumables', lanes: ['consumable'] },
  {
    key: 'external_dr',
    label: 'Externals',
    lanes: ['external', 'raid_dr'],
    segments: [
      { key: 'external', label: 'Externals', hint: 'Single-target externals only' },
      { key: 'raid_dr', label: 'Raid DR', hint: 'Raid-wide damage reduction only' },
    ],
  },
  {
    key: 'misc',
    label: 'Misc',
    lanes: ['interrupt', 'utility'],
    segments: [
      { key: 'interrupt', label: 'Kicks', hint: 'Interrupts only' },
      { key: 'utility', label: 'Utility', hint: 'Utility only' },
    ],
  },
  { key: 'custom', label: 'Custom added', lanes: ['custom'] },
];

/** Angular grayscale glyphs for the category tabs — inline SVG on currentColor so the strip can
 *  collapse to icon-only on narrow bars (icons over text, DESIGN.md; no color in chrome). */
const tabIcon = (content: ReactNode): ReactNode => (
  <svg
    className="ph-tab-ic"
    width="15"
    height="15"
    viewBox="0 0 16 16"
    aria-hidden="true"
    fill="none"
    stroke="currentColor"
    strokeWidth="1.4"
    strokeLinecap="square"
    strokeLinejoin="miter"
  >
    {content}
  </svg>
);
const TAB_ICONS: Record<PullTab, ReactNode> = {
  // Shield.
  defensive: tabIcon(<path d="M8 1.5 13.5 3.7v4.1L8 14.5 2.5 7.8V3.7Z" />),
  // Hourglass.
  cooldowns: tabIcon(<path d="M3.5 1.5h9v3L9.3 8l3.2 3.5v3h-9v-3L6.7 8 3.5 4.5Z" />),
  // Flask.
  consumable: tabIcon(
    <>
      <path d="M6.3 2v3.5L3 11.2v3.3h10v-3.3L9.7 5.5V2" />
      <path d="M5.2 1.5h5.6" />
    </>,
  ),
  // A shield covering another.
  external_dr: tabIcon(
    <>
      <path d="M5.5 1.5 9.5 3.2v3L5.5 10.5 1.5 6.2v-3Z" />
      <path d="M11 5.5 14.5 7v2.6L11 13.5 7.5 9.6V7Z" fill="currentColor" stroke="none" />
    </>,
  ),
  // Square ellipsis.
  misc: tabIcon(
    <>
      <rect x="2" y="6.75" width="2.5" height="2.5" fill="currentColor" stroke="none" />
      <rect x="6.75" y="6.75" width="2.5" height="2.5" fill="currentColor" stroke="none" />
      <rect x="11.5" y="6.75" width="2.5" height="2.5" fill="currentColor" stroke="none" />
    </>,
  ),
  // Plus.
  custom: tabIcon(<path d="M8 3.5v9M3.5 8h9" />),
};

/**
 * The single-select category tab strip, shared by the by-pull and by-player views (behavior parity)
 * and by their collapsed filter bars on touch tiers. Icon + label; the bar variant
 * (`className="filter-bar-tabs"`) collapses inactive tabs to icon-only so the strip holds one row
 * on a phone. Tabs with no abilities in scope are dropped; an active tab absent from scope falls
 * back to the first present one (mirroring the timeline's effective state).
 */
export function CategoryTabs({
  abilities,
  active,
  onSelect,
  className,
}: {
  abilities: TrackedAbility[];
  active: PullTab | null;
  onSelect?: (key: PullTab) => void;
  className?: string;
}) {
  const tabs = PULL_TABS.filter((t) => abilities.some((a) => t.lanes.includes(a.lane)));
  const activeKey = (tabs.find((t) => t.key === active) ?? tabs[0])?.key;
  return (
    <div className={`ph-lane-tabs${className ? ` ${className}` : ''}`} role="tablist">
      {tabs.map(({ key, label }) => (
        <button
          key={key}
          role="tab"
          aria-selected={activeKey === key}
          className={activeKey === key ? 'is-active' : ''}
          onClick={() => onSelect?.(key)}
          title={`Show ${label}`}
        >
          {TAB_ICONS[key]}
          <span className="ph-tab-label">{label}</span>
        </button>
      ))}
    </div>
  );
}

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
 * Group the Utility lane by tactical sub-type instead of by class (#32): Kicks (only present in the
 * mixed Misc tab, #48), Crowd Control, Movement, Dispels, Taunts, Misc, in that order. Each becomes
 * a top-level toggle inside the expanded lane, so enabling e.g. "Dispels" flips every dispel across
 * all classes. Abilities sort by class then name.
 */
const SUBTYPE_GROUPS = [{ category: 'interrupt', label: 'Kicks' } as const, ...UTILITY_SUBTYPES];
function groupBySubtype(list: TrackedAbility[]): ClassGroup[] {
  const groups: ClassGroup[] = [];
  for (const { category, label } of SUBTYPE_GROUPS) {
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
  tabbed = false,
  activeTab = null,
  onSelectTab,
  sheetVariant = false,
}: Props) {
  const { anchorProps, tooltip } = useSpellTooltip();
  // Long-press on an ability icon = the right-click filter menu on coarse pointers
  // (RESPONSIVE.md #4.6). Delegated from whichever layout root is mounted.
  const pointerKind = usePointerKind();
  const rootRef = useRef<HTMLDivElement>(null);
  useLongPress(
    rootRef,
    '.ph-ability[data-ability-id]',
    (el, x, y) => onAbilityMenu?.(Number(el.dataset.abilityId), el.dataset.abilityName ?? '', x, y),
    pointerKind === 'coarse' && !!onAbilityMenu,
  );
  // Accordion: only one lane's detail is open at a time (#41) — opening another closes the prior.
  const [expanded, setExpanded] = useState<LaneKind | null>(null);
  // Which class groups are broken out into their spec sub-groups (#39). Keyed by class group key;
  // only the open lane's groups render, so keys can't collide across lanes.
  const [expandedClasses, setExpandedClasses] = useState<Set<string>>(new Set());
  // Tabbed mode: the class/spec refinement is hidden by default and opens as a dropdown that overlays
  // the timeline (so it never displaces it). Closed on outside-click / Escape.
  const [refineOpen, setRefineOpen] = useState(false);
  const tabbedRef = useRef<HTMLDivElement>(null);
  // The tabbed layout roots on tabbedRef (it already carries the outside-click ref); mirror the
  // long-press binding there. Only one of the two roots mounts per SpellFilter instance.
  useLongPress(
    tabbedRef,
    '.ph-ability[data-ability-id]',
    (el, x, y) => onAbilityMenu?.(Number(el.dataset.abilityId), el.dataset.abilityName ?? '', x, y),
    pointerKind === 'coarse' && !!onAbilityMenu,
  );
  useEffect(() => {
    if (!refineOpen) return;
    const onDown = (e: MouseEvent) => {
      if (!tabbedRef.current?.contains(e.target as Node)) setRefineOpen(false);
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setRefineOpen(false);
    };
    document.addEventListener('mousedown', onDown);
    document.addEventListener('keydown', onKey);
    return () => {
      document.removeEventListener('mousedown', onDown);
      document.removeEventListener('keydown', onKey);
    };
  }, [refineOpen]);

  // "Show all abilities" toggle (#29, renamed + default-off in #48), docked at the trailing edge of
  // the lane row it augments. A bordered chrome button with a drawn check cell (#51) so it reads
  // like its Refine/segment neighbors, not a stray native form control.
  const kitToggle = onToggleUnused ? (
    <button
      className={`kit-toggle${showUnused ? ' is-on' : ''}`}
      aria-pressed={!!showUnused}
      onClick={() => onToggleUnused(!showUnused)}
      title="Show every tracked ability, including ones not cast (off lists only abilities actually used)"
    >
      <span className="kit-toggle-mark" aria-hidden>
        {showUnused ? '✓' : ''}
      </span>
      Show all abilities
    </button>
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
  const renderIcon = (a: TrackedAbility, size = 26) => {
    const off = hidden.has(a.abilityId);
    const picked = selected?.has(a.abilityId) ?? false;
    // Consumables are folds of many item variants under one generic identity, so a per-id Wowhead
    // tooltip would name a single variant — use a plain tooltip of the generic name instead (#user).
    const isConsumable = a.category === 'consumable';
    return (
      <button
        key={a.abilityId}
        className={`ph-ability${off ? ' is-off' : ''}${picked ? ' is-picked' : ''}`}
        data-ability-id={a.abilityId}
        data-ability-name={a.abilityName}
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
        <SpellIcon slug={a.icon} size={size} fallbackColor={CATEGORY_META[a.category].color} />
      </button>
    );
  };

  const lanes = LANE_ORDER.map(({ kind, label }) => ({
    kind,
    label,
    inLane: abilities.filter((a) => a.lane === kind),
  })).filter((l) => l.inLane.length > 0);

  /**
   * The class/spec-grouped detail rows for one lane (shared by the collapsible accordion and the
   * tabbed layout). Utility groups by tactical sub-type; every other lane by class, with an optional
   * per-spec breakdown.
   */
  const renderLaneGroups = (
    kind: LaneKind,
    label: string,
    inLane: TrackedAbility[],
    live = true,
    iconSize = 26,
  ) => {
    const bySubtype = kind === 'utility';
    const groups = bySubtype ? groupBySubtype(inLane) : groupByClass(inLane);
    return groups.map((g) => {
      const gVisible = g.ids.some((id) => !hidden.has(id));
      // Sub-type headers already read as their own group ("Dispels"); class headers append
      // the lane name ("Monk Utility") for context.
      const groupName = bySubtype ? g.label : `${g.label} ${label}`;
      // A class with spec-specific CDs can break out into per-spec toggle rows (#39); the
      // utility sub-type groups (and class-wide-only classes) stay flat. Only the live tab honors
      // the open state — hidden (height-reserving) tabs render collapsed so they don't grow the box.
      const canSpec = !bySubtype && hasSpecs(g);
      const classOpen = live && canSpec && expandedClasses.has(g.key);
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
                    <div className="ph-lane-icons">{sg.abilities.map((a) => renderIcon(a, iconSize))}</div>
                  </div>
                );
              })}
            </div>
          ) : (
            <div className="ph-lane-icons">{g.abilities.map((a) => renderIcon(a, iconSize))}</div>
          )}
        </div>
      );
    });
  };

  // ---- Tabbed (by-pull) single-select layout -----------------------------
  // One lane shown at a time: the tab strip picks the lane (single-select). The class/spec refinement
  // is hidden by default and opens as a dropdown overlaying the timeline (so it never displaces it).
  if (tabbed) {
    // Build the tab strip from PULL_TABS (a tab may span >1 lane — Cooldowns, Externals, Misc);
    // drop tabs with nothing to show this pull.
    const tabs = PULL_TABS.map((t) => ({
      ...t,
      inTab: abilities.filter((a) => t.lanes.includes(a.lane)),
    })).filter((t) => t.inTab.length > 0);
    const active = tabs.find((t) => t.key === activeTab) ?? tabs[0];

    // Multi-lane drill-down segment (All / lane / lane): derived from which lanes currently have a
    // visible ability, so it tracks the live hidden set; clicking flips lane visibility in bulk.
    // Only lanes actually present this pull get a button; a lone lane needs no segment at all.
    const segments = (active?.segments ?? []).filter((s) =>
      active!.inTab.some((a) => a.lane === s.key),
    );
    const laneIds = (lane: LaneKind) =>
      active!.inTab.filter((a) => a.lane === lane).map((a) => a.abilityId);
    const onLanes = segments.filter((s) => laneIds(s.key).some((id) => !hidden.has(id)));
    const segment: string = onLanes.length === 1 ? onLanes[0]!.key : 'all';
    const setSegment = (seg: string) => {
      for (const s of segments) onToggleLane(laneIds(s.key), seg === 'all' || seg === s.key);
    };

    const segControl = segments.length > 1 && (
      <div className="ph-seg" role="group" aria-label={`${active!.label} lanes`}>
        {[
          { key: 'all', label: 'All', hint: `All ${active!.label}` },
          ...segments,
        ].map((s) => (
          <button
            key={s.key}
            className={segment === s.key ? 'is-active' : ''}
            aria-pressed={segment === s.key}
            onClick={() => setSegment(s.key)}
            title={s.hint}
          >
            {s.label}
          </button>
        ))}
      </div>
    );

    // The kind only steers by-subtype vs by-class grouping: Misc (kicks + utility) groups by
    // tactical sub-type; other multi-lane tabs (Cooldowns, Externals) group by class, mixing
    // their lanes under each class.
    const laneGroups = (iconSize: number) =>
      active &&
      renderLaneGroups(
        active.key === 'misc' ? 'utility' : active.lanes[0]!,
        active.label,
        active.inTab,
        true,
        iconSize,
      );

    // Sheet variant: no tab strip (it lives on the collapsed bar) and no Refine disclosure — the
    // sheet *is* the refinement, so its detail renders open.
    if (sheetVariant) {
      return (
        <div className="ph-lanes is-tabbed is-sheet" ref={tabbedRef}>
          <div className="ph-lane-controls">
            {segControl}
            {kitToggle}
          </div>
          {active && <div className="ph-lane-detail">{laneGroups(24)}</div>}
          {tooltip}
        </div>
      );
    }

    return (
      <div className="ph-lanes is-tabbed" ref={tabbedRef}>
        <CategoryTabs abilities={abilities} active={activeTab} onSelect={onSelectTab} />
        {/* Secondary controls live on their own row below the tabs — they're not categories, so they
            sit at a lower hierarchy. Multi-lane tabs get their All/lane segment here; Refine opens
            the class/spec detail as an overlay (no displacement). */}
        <div className="ph-lane-controls">
          {segControl}
          <button
            className={`ph-refine-toggle${refineOpen ? ' is-open' : ''}`}
            onClick={() => setRefineOpen((v) => !v)}
            aria-expanded={refineOpen}
            title="Filter by class / spec within this category"
          >
            Refine
            <span className="ph-lane-caret">{refineOpen ? '▴' : '▾'}</span>
          </button>
          {kitToggle}
        </div>
        {refineOpen && active && (
          <div className="ph-refine-pop" role="dialog" aria-label={`${active.label} — filter by class`}>
            <div className="ph-lane-detail">{laneGroups(24)}</div>
          </div>
        )}
        {tooltip}
      </div>
    );
  }

  // ---- Collapsible (by-pull) two-level layout ----------------------------
  if (collapsible) {
    return (
      <div className="ph-lanes is-collapsible" ref={rootRef}>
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
          .map(({ kind, label, inLane }) => (
            <div className="ph-lane-detail" key={kind}>
              {renderLaneGroups(kind, label, inLane)}
            </div>
          ))}
        {tooltip}
      </div>
    );
  }

  // ---- Flat layout (player header) ---------------------------------------
  return (
    <div className="ph-lanes" ref={rootRef}>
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
            <div className="ph-lane-icons">{inLane.map((a) => renderIcon(a))}</div>
          </div>
        );
      })}
      {kitToggle}
      {tooltip}
    </div>
  );
}
