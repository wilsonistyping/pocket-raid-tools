import { useCallback, useMemo, useState } from 'react';
import { DEFAULT_HIDDEN_CATEGORIES, type Role } from '@raid/core';
import { PULL_TABS, type PullTab } from '../components/SpellFilter.js';
import type { TrackedAbility } from '../components/PlayerHeader.js';

interface Selection {
  actorId?: number | null;
  /** Only an explicit choice. An unset tab keeps following the casts as they load. */
  tab?: PullTab;
  groups?: Partial<Record<PullTab, boolean>>;
  overrides: Map<number, boolean>;
  isolated?: boolean;
}

const defaultTabForRole = (role: Role): PullTab => (role === 'tank' ? 'defensive' : 'cooldowns');

/** Pull has one active tab. Player starts with one category but can mix spells from any group. */
export function useCooldownFilter(
  abilities: TrackedAbility[],
  player?: { actorId: number | null; role?: Role },
) {
  const actorId = player?.actorId;
  const [stored, setSelection] = useState<Selection>(() => ({ actorId, overrides: new Map() }));
  // Settled during render, so no commit draws a player through the previous player's choices.
  let selection = stored;
  if (stored.actorId !== actorId) {
    selection = { actorId, overrides: new Map() };
    setSelection(selection);
  }
  // The first player's role picks the category that carries across players. A fallback for someone
  // who never used it stays theirs.
  const [sticky, setSticky] = useState<PullTab>();
  if (!sticky && player?.role && abilities.length > 0) setSticky(defaultTabForRole(player.role));

  const roleTab = player && defaultTabForRole(player.role ?? 'dps');
  const preferred = selection.tab ?? sticky ?? roleTab ?? 'defensive';
  // Only casts establish availability. Hiding the last spell is a valid selection.
  const tabs = useMemo(() => PULL_TABS.map(({ key, lanes }) => ({
    key, casts: abilities.filter((a) => lanes.includes(a.lane)),
  })).filter((t) => t.casts.length > 0), [abilities]);
  // A fallback skips a category whose casts all start hidden, which would open an empty timeline.
  const active = (tabs.find((t) => t.key === preferred) ??
    tabs.find((t) => t.casts.some((a) => !DEFAULT_HIDDEN_CATEGORIES.has(a.category))) ?? tabs[0])?.key;

  const { hidden, hiddenCount } = useMemo(() => {
    const hidden = new Set<number>();
    let hiddenCount = 0;
    for (const tab of tabs) {
      const inTab = tab.key === active;
      const group = selection.groups?.[tab.key];
      for (const { abilityId, category } of tab.casts) {
        const visible = selection.overrides.get(abilityId) ?? group ??
          (inTab && !selection.isolated && !DEFAULT_HIDDEN_CATEGORIES.has(category));
        if ((actorId != null || inTab) && visible) continue;
        hidden.add(abilityId);
        if (inTab) hiddenCount++;
      }
    }
    return { hidden, hiddenCount };
  }, [tabs, active, actorId, selection]);

  function selectTab(tab: PullTab) {
    setSelection({ actorId, tab, overrides: new Map() });
  }

  // A player edit also fixes the category it was made against. A pull edit doesn't: its tab can be
  // a fallback that belongs to this pull alone.
  const pinned = actorId != null ? active : undefined;

  const setVisible = useCallback((ids: number[], visible: boolean) => {
    setSelection((prev) => {
      const overrides = new Map(prev.overrides);
      for (const id of ids) overrides.set(id, visible);
      return { ...prev, tab: prev.tab ?? pinned, overrides };
    });
  }, [pinned]);

  // A player group can span several lanes, including trinkets first seen after a preview.
  function setPlayerGroup(ids: number[], visible: boolean) {
    const group = tabs.find((t) => t.casts.some((a) => a.abilityId === ids[0]));
    if (!group) return;
    setSelection((prev) => {
      const overrides = new Map(prev.overrides);
      for (const id of ids) overrides.delete(id);
      const groups = { ...prev.groups, [group.key]: visible };
      return { ...prev, tab: prev.tab ?? pinned, overrides, groups };
    });
  }

  const isolate = useCallback((ids: number[]) => {
    setSelection({ actorId, tab: active, overrides: new Map(ids.map((id) => [id, true])), isolated: true });
  }, [actorId, active]);

  return { tab: active ?? null, selectTab, hidden, hiddenCount, setVisible, setPlayerGroup, isolate };
}
