import type { AbilityCategory, LaneKind } from '@raid/core';
import { CATEGORY_TO_LANE } from '@raid/core';

/** Presentation metadata for each ability category (color + label). */
export const CATEGORY_META: Record<AbilityCategory, { label: string; color: string }> = {
  immunity: { label: 'Immunity', color: '#f5c542' },
  defensive_personal: { label: 'Personal defensive', color: '#4a90e2' },
  defensive_external: { label: 'External defensive', color: '#28b5a8' },
  raid_cd: { label: 'Raid cooldown', color: '#9b59b6' },
  major_dps: { label: 'Major DPS CD', color: '#e8552d' },
  movement: { label: 'Movement', color: '#5fb878' },
  interrupt: { label: 'Interrupt', color: '#e056a0' },
  dispel: { label: 'Dispel', color: '#3fb6d3' },
  utility: { label: 'Utility', color: '#9aa0aa' },
  custom: { label: 'Custom', color: '#9aa0aa' },
  other: { label: 'Other', color: '#6b7280' },
};

export const ALL_CATEGORIES = Object.keys(CATEGORY_META) as AbilityCategory[];

export const LANES: Array<{ kind: LaneKind; label: string; categories: AbilityCategory[] }> = [
  { kind: 'defensive', label: 'Defensive', categories: [] },
  { kind: 'offensive', label: 'Offensive', categories: [] },
  { kind: 'interrupt', label: 'Interrupt', categories: [] },
  { kind: 'utility', label: 'Utility', categories: [] },
  { kind: 'custom', label: 'Custom', categories: [] },
];

// Fill each lane's categories from the shared mapping.
for (const cat of ALL_CATEGORIES) {
  const lane = LANES.find((l) => l.kind === CATEGORY_TO_LANE[cat]);
  lane?.categories.push(cat);
}
