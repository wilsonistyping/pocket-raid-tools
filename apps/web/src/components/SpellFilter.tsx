import { useRef, useState, type ReactNode } from 'react';
import type { LaneKind } from '@raid/core';
import { UTILITY_SUBTYPES } from '@raid/core';
import { SpellIcon } from './SpellIcon.js';
import { useSpellTooltip } from './SpellTooltip.js';
import { CATEGORY_META } from '../categories.js';
import { classColor, classLabel, playerIconSlug, specLabel } from '../wow.js';
import type { TrackedAbility } from './PlayerHeader.js';
import { useLongPress } from '../hooks/useLongPress.js';
import { useBreakpoint, usePointerKind } from '../responsive.js';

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
  /** Right-click a class/group marker → isolate/filter-out the whole group. */
  onLaneMenu?: (abilityIds: number[], label: string, x: number, y: number) => void;
  /** "Full kit" toggle (#29): when wired, a checkbox docks at the trailing edge of the controls row
      so the control that augments this filter sits with it. Omit to hide the toggle entirely. */
  showUnused?: boolean;
  onToggleUnused?: (value: boolean) => void;
  /** Single-select category tab strip: each category is a tab and exactly one is shown at a time.
      `activeTab`/`onSelectTab` drive which one (see `PULL_TABS`; a tab may span several lanes —
      those get an All/lane segment). The active tab's ability icons render inline on the controls
      row (desktop) — the icons are the fine-grained filter, no extra disclosure. */
  activeTab?: PullTab | null;
  onSelectTab?: (key: PullTab) => void;
  /**
   * Touch-sheet variant (rendered inside the FilterSlot sheet): the category tabs stay on the
   * collapsed bar, so the sheet holds only what the bar can't — the lane segment, the "Show all
   * abilities" toggle, and the class/spec ability toggles, always expanded.
   */
  sheetVariant?: boolean;
  /**
   * Bar-embed variant (touch by-player): render only the controls row — segment, inline icon
   * strip, kit toggle — as a second bar row under the collapsed bar's own tab strip. A single
   * player's per-tab kit is small enough to stay directly tappable, so no sheet, no disclosure
   * (#user: minimize menus; overview-first).
   */
  inlineOnly?: boolean;
  /**
   * By-player mode (#user): a single player's kit is small enough to render whole, so the inline
   * strip shows EVERY category's icons (grouped under small category glyphs) instead of only the
   * active tab's, and the tab strip becomes a set of independent show/hide toggles for whole
   * categories. Per-icon toggling still works across all categories at once. The by-pull view
   * keeps single-select tabs — that's where the categorization earns its keep.
   */
  allTabs?: boolean;
}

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
  // Toolbox (kicks + tactical utility live here). Deliberately NOT an ellipsis: "⋯" reads as
  // "more options", and this is a top-level category, not a menu (#user).
  misc: tabIcon(
    <>
      <path d="M2.5 6.5h11v7h-11Z" />
      <path d="M6 6.5V4.5h4v2" />
      <path d="M2.5 9.5h11" />
    </>,
  ),
  // Plus.
  custom: tabIcon(<path d="M8 3.5v9M3.5 8h9" />),
};

/**
 * The category tab strip, shared by the by-pull and by-player views and by their collapsed filter
 * bars on touch tiers. Icon + label; the bar variant (`className="filter-bar-tabs"`) collapses
 * inactive tabs to icon-only so the strip holds one row on a phone. Tabs with no abilities in
 * scope are dropped.
 *
 * Two modes:
 * - **Single-select** (by-pull): exactly one tab is active; an active tab absent from scope falls
 *   back to the first present one (mirroring the timeline's effective state).
 * - **Multi-visibility** (by-player, pass `hidden`): a single player's kit is small enough to show
 *   whole, so each tab reflects and bulk-toggles its own category's visibility — any number can be
 *   on at once (#user: the categorization matters for by-pull; by-player fits in one row).
 */
export function CategoryTabs({
  abilities,
  active,
  onSelect,
  className,
  hidden,
}: {
  abilities: TrackedAbility[];
  active: PullTab | null;
  onSelect?: (key: PullTab) => void;
  className?: string;
  /** Presence switches the strip to multi-visibility mode: tab on-state derives from this set. */
  hidden?: Set<number>;
}) {
  const tabs = PULL_TABS.filter((t) => abilities.some((a) => t.lanes.includes(a.lane)));
  const activeKey = hidden ? null : (tabs.find((t) => t.key === active) ?? tabs[0])?.key;
  const isOn = (t: (typeof PULL_TABS)[number]) =>
    hidden
      ? abilities.some((a) => t.lanes.includes(a.lane) && !hidden.has(a.abilityId))
      : activeKey === t.key;
  return (
    <div className={`ph-lane-tabs${className ? ` ${className}` : ''}`} role="tablist">
      {tabs.map((t) => (
        <button
          key={t.key}
          role="tab"
          aria-selected={isOn(t)}
          className={isOn(t) ? 'is-active' : ''}
          onClick={() => onSelect?.(t.key)}
          title={hidden ? `${isOn(t) ? 'Hide' : 'Show'} ${t.label}` : `Show ${t.label}`}
        >
          {TAB_ICONS[t.key]}
          <span className="ph-tab-label">{t.label}</span>
        </button>
      ))}
    </div>
  );
}

/** A class (or shared) sub-group within a lane, for the class-grouped ability toggles. */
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

/** A spec sub-group within a class group, for the sheet's spec disclosure level (#39). */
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
 * a top-level toggle, so enabling e.g. "Dispels" flips every dispel across all classes. Abilities
 * sort by class then name.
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
 * Lorrgs-style "spell selection" filter behind single-select category tabs: the active tab's real
 * ability icons render inline on the controls row, grouped by a small class icon (or sub-type
 * micro-label) that bulk-toggles its group. The icons themselves are the fine-grained filter —
 * click to show/hide, shift-click to batch, right-click to isolate — and their dimmed state keeps
 * the filter always visible. No hidden disclosure, no color chips, no pills.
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
  activeTab = null,
  onSelectTab,
  sheetVariant = false,
  inlineOnly = false,
  allTabs = false,
}: Props) {
  const { anchorProps, tooltip } = useSpellTooltip();
  // Long-press on an ability icon = the right-click filter menu on coarse pointers
  // (RESPONSIVE.md #4.6). Delegated from the layout root.
  const pointerKind = usePointerKind();
  // Dense-timeline parity: the bar-embedded inline strip sits directly above 16px cast markers on
  // the phone tier, so its toggles step down with them (hit area stays the invisible 40px box).
  const tier = useBreakpoint();
  const rootRef = useRef<HTMLDivElement>(null);
  useLongPress(
    rootRef,
    '.ph-ability[data-ability-id]',
    (el, x, y) => onAbilityMenu?.(Number(el.dataset.abilityId), el.dataset.abilityName ?? '', x, y),
    pointerKind === 'coarse' && !!onAbilityMenu,
  );
  // Which class groups are broken out into their spec sub-groups (#39), in the sheet variant.
  // Keyed by class group key; only the active tab's groups render, so keys can't collide.
  const [expandedClasses, setExpandedClasses] = useState<Set<string>>(new Set());

  // "Show all abilities" toggle (#29, renamed + default-off in #48), docked at the trailing edge of
  // the controls row it augments. A bordered chrome button with a drawn check cell (#51) so it
  // reads like its segment neighbor, not a stray native form control.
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

  function toggleClassExpanded(key: string) {
    setExpandedClasses((prev) => {
      const next = new Set(prev);
      next.has(key) ? next.delete(key) : next.add(key);
      return next;
    });
  }

  /** One ability icon toggle (shared by the inline strip and the sheet). */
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

  /**
   * The class/spec-grouped detail rows for the touch sheet. Utility groups by tactical sub-type;
   * every other lane by class, with an optional per-spec breakdown (#39).
   */
  const renderLaneGroups = (kind: LaneKind, label: string, inLane: TrackedAbility[], iconSize = 26) => {
    const bySubtype = kind === 'utility';
    const groups = bySubtype ? groupBySubtype(inLane) : groupByClass(inLane);
    return groups.map((g) => {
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
  const segments = (active?.segments ?? []).filter((s) => active!.inTab.some((a) => a.lane === s.key));
  const laneIds = (lane: LaneKind) => active!.inTab.filter((a) => a.lane === lane).map((a) => a.abilityId);
  const onLanes = segments.filter((s) => laneIds(s.key).some((id) => !hidden.has(id)));
  const segment: string = onLanes.length === 1 ? onLanes[0]!.key : 'all';
  const setSegment = (seg: string) => {
    for (const s of segments) onToggleLane(laneIds(s.key), seg === 'all' || seg === s.key);
  };

  const segControl = segments.length > 1 && (
    <div className="ph-seg" role="group" aria-label={`${active!.label} lanes`}>
      {[{ key: 'all', label: 'All', hint: `All ${active!.label}` }, ...segments].map((s) => (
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
  const activeKind: LaneKind | null = active ? (active.key === 'misc' ? 'utility' : active.lanes[0]!) : null;

  /**
   * The inline ability strip (desktop): the active tab's icons in one wrapping row, grouped by a
   * small class icon (or sub-type micro-label). The marker bulk-toggles its group (right-click to
   * isolate); a lone group needs no marker — the tab already names it.
   */
  const renderInline = () => {
    if (!active) return null;
    const bySubtype = activeKind === 'utility';
    const groups = bySubtype ? groupBySubtype(active.inTab) : groupByClass(active.inTab);
    return (
      <div className="ph-inline">
        {groups.map((g) => {
          const gVisible = g.ids.some((id) => !hidden.has(id));
          const groupName = bySubtype ? g.label : `${g.label} ${active.label}`;
          return (
            <span className="ph-inline-group" key={g.key}>
              {groups.length > 1 && (
                <button
                  className={`ph-inline-head${gVisible ? '' : ' is-off'}`}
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
                  aria-label={`Toggle ${groupName}`}
                >
                  {g.icon ? (
                    <SpellIcon slug={g.icon} size={15} fallbackColor={g.color} />
                  ) : (
                    <span className="ph-inline-head-label">{g.label}</span>
                  )}
                </button>
              )}
              {g.abilities.map((a) => renderIcon(a, tier === 'phone' ? 18 : 22))}
            </span>
          );
        })}
      </div>
    );
  };

  /**
   * By-player inline strip (`allTabs`): every category's icons at once, each group headed by its
   * small category glyph, which bulk-toggles (and right-click isolates) the whole category. Hidden
   * icons stay listed dimmed, so any icon from any category is one click away — no tab switching
   * needed to compose a bespoke mix (#user).
   */
  const renderInlineAll = () => (
    <div className="ph-inline">
      {tabs.map((t) => {
        const ids = t.inTab.map((a) => a.abilityId);
        const tVisible = ids.some((id) => !hidden.has(id));
        return (
          <span className="ph-inline-group" key={t.key}>
            <button
              className={`ph-inline-head${tVisible ? '' : ' is-off'}`}
              onClick={() => onToggleLane(ids, !tVisible)}
              onContextMenu={
                onLaneMenu
                  ? (e) => {
                      e.preventDefault();
                      onLaneMenu(ids, t.label, e.clientX, e.clientY);
                    }
                  : undefined
              }
              title={`${tVisible ? 'Hide' : 'Show'} ${t.label} · right-click to show only these`}
              aria-label={`Toggle ${t.label}`}
            >
              {TAB_ICONS[t.key]}
            </button>
            {t.inTab.map((a) => renderIcon(a, tier === 'phone' ? 18 : 22))}
          </span>
        );
      })}
    </div>
  );

  // By-player mode: the whole kit inline, tabs as multi-visibility toggles; no All/lane segment
  // (every lane is already directly visible and per-icon togglable).
  if (allTabs) {
    return (
      <div className={`ph-lanes is-tabbed${inlineOnly ? ' is-inline-bar' : ''}`} ref={rootRef}>
        {!inlineOnly && (
          <CategoryTabs abilities={abilities} active={null} hidden={hidden} onSelect={onSelectTab} />
        )}
        <div className="ph-lane-controls">
          {renderInlineAll()}
          {kitToggle}
        </div>
        {tooltip}
      </div>
    );
  }

  // Sheet variant: no tab strip (it lives on the collapsed bar) — the segment, the kit toggle, and
  // the always-open class/spec toggle rows stack with room to tap.
  if (sheetVariant) {
    return (
      <div className="ph-lanes is-tabbed is-sheet" ref={rootRef}>
        <div className="ph-lane-controls">
          {segControl}
          {kitToggle}
        </div>
        {active && (
          <div className="ph-lane-detail">{renderLaneGroups(activeKind!, active.label, active.inTab, 24)}</div>
        )}
        {tooltip}
      </div>
    );
  }

  return (
    <div className={`ph-lanes is-tabbed${inlineOnly ? ' is-inline-bar' : ''}`} ref={rootRef}>
      {/* The bar-embed variant docks under the collapsed bar's own tab strip, so it skips its own. */}
      {!inlineOnly && <CategoryTabs abilities={abilities} active={activeTab} onSelect={onSelectTab} />}
      {/* Controls row, below (and lower in hierarchy than) the category tabs: the multi-lane
          All/lane segment, then the active tab's inline ability strip — the filter itself, always
          visible — with the kit toggle docked at the trailing edge. */}
      <div className="ph-lane-controls">
        {segControl}
        {renderInline()}
        {kitToggle}
      </div>
      {tooltip}
    </div>
  );
}
