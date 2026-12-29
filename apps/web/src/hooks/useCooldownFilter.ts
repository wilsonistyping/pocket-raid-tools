import { useCallback, useEffect, useMemo, useState } from 'react';
import { DEFAULT_HIDDEN_CATEGORIES, type Role } from '@raid/core';
import { PULL_TABS, type PullTab } from '../components/SpellFilter.js';
import type { TrackedAbility } from '../components/PlayerHeader.js';

interface Selection {
  actorId?: number | null;
  tab?: PullTab;
  groups?: Partial<Record<PullTab, boolean>>;
  overrides: Map<number, boolean>;
  isolated?: boolean;
}

/** Pull has one active tab. Player starts with one category but can mix spells from any group. */
export function useCooldownFilter(
  abilities: TrackedAbility[],
  player?: { actorId: number | null; role?: Role; taxReady: boolean },
) {
  const actorId = player?.actorId;
  const [selection, setSelection] = useState<Selection>(() => ({ actorId, overrides: new Map() }));
  const samePlayer = selection.actorId === actorId;
  const preferred = selection.tab ?? (player && player.role !== 'tank' ? 'cooldowns' : 'defensive');
  // Only casts establish availability. Hiding the last spell is a valid selection.
  const tabs = useMemo(() => PULL_TABS.map(({ key, lanes }) => ({
    key, casts: abilities.filter((a) => lanes.includes(a.lane)),
  })).filter((t) => t.casts.length > 0), [abilities]);
  const active = tabs.some((t) => t.key === preferred) ? preferred : tabs[0]?.key;

  // Remember the first populated category across snapshots. A pull without the preferred
  // category uses a temporary fallback. Only the category carries across player changes.
  const ready = !player || player.taxReady;
  useEffect(() => {
    if (samePlayer && (selection.tab || !ready || !active)) return;
    setSelection({ actorId, tab: ready && active ? active : selection.tab, overrides: new Map() });
  }, [actorId, samePlayer, selection.tab, ready, active]);

  const choices = samePlayer ? selection : undefined;
  const { shown, hidden, hiddenCount } = useMemo(() => {
    const shown = new Set<number>();
    const hidden = new Set<number>();
    let hiddenCount = 0;
    for (const tab of tabs) {
      const inTab = tab.key === active;
      const group = choices?.groups?.[tab.key];
      for (const { abilityId, category } of tab.casts) {
        const visible = choices?.overrides.get(abilityId) ?? group ??
          (inTab && !choices?.isolated && !DEFAULT_HIDDEN_CATEGORIES.has(category));
        if ((actorId != null || inTab) && visible) shown.add(abilityId);
        else {
          hidden.add(abilityId);
          if (inTab) hiddenCount++;
        }
      }
    }
    return { shown, hidden, hiddenCount };
  }, [tabs, active, actorId, choices]);

  function selectTab(tab: PullTab) {
    setSelection({ actorId, tab, overrides: new Map() });
  }

  const setVisible = useCallback((ids: number[], visible: boolean) => {
    setSelection((prev) => {
      const overrides = new Map(prev.overrides);
      for (const id of ids) overrides.set(id, visible);
      return { ...prev, tab: prev.tab ?? active, overrides };
    });
  }, [active]);

  // A player group can span several lanes, including trinkets first seen after a preview.
  function setPlayerGroup(ids: number[], visible: boolean) {
    const group = tabs.find((t) => t.casts.some((a) => a.abilityId === ids[0]));
    if (!group) return;
    setSelection((prev) => {
      const overrides = new Map(prev.overrides);
      for (const id of ids) overrides.delete(id);
      const groups = { ...prev.groups, [group.key]: visible };
      return { ...prev, tab: prev.tab ?? active, overrides, groups };
    });
  }

  const isolate = useCallback((ids: number[]) => {
    setSelection({ actorId, tab: active, overrides: new Map(ids.map((id) => [id, true])), isolated: true });
  }, [actorId, active]);

  return { tab: active ?? null, selectTab, shown, hidden, hiddenCount, setVisible, setPlayerGroup, isolate };
}
