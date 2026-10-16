import type { AbilityCategory, LaneKind } from '@raid/core';
import { CATEGORY_TO_LANE } from '@raid/core';

/** Presentation metadata for each ability category (fallback badge color + label). */
export const CATEGORY_META: Record<AbilityCategory, { label: string; color: string }> = {
  immunity: { label: 'Immunity', color: '#f5c542' },
  defensive_personal: { label: 'Personal defensive', color: '#4a90e2' },
  defensive_external: { label: 'External', color: '#28b5a8' },
  raid_dr: { label: 'Raid DR', color: '#8e7cc3' },
  healer_cd: { label: 'Healer cooldown', color: '#43c59e' },
  major_dps: { label: 'DPS cooldown', color: '#e8552d' },
  consumable: { label: 'Consumable', color: '#b9935a' },
  trinket: { label: 'Trinket', color: '#8a8f99' },
  movement: { label: 'Movement', color: '#5fb878' },
  raid_movement: { label: 'Raid Movement', color: '#3f8f63' },
  interrupt: { label: 'Kicks', color: '#e056a0' },
  dispel: { label: 'Dispel', color: '#3fb6d3' },
  crowd_control: { label: 'Crowd Control', color: '#c98bd9' },
  taunt: { label: 'Taunt', color: '#c77b4a' },
  battle_rez: { label: 'Battle Rez', color: '#d9c26b' },
  lust: { label: 'Lust', color: '#e07b3c' },
  rotational: { label: 'Rotational', color: '#7d8590' },
  utility: { label: 'Utility', color: '#9aa0aa' },
  custom: { label: 'Custom', color: '#9aa0aa' },
  other: { label: 'Other', color: '#6b7280' },
};

export const ALL_CATEGORIES = Object.keys(CATEGORY_META) as AbilityCategory[];

export const LANES: Array<{ kind: LaneKind; label: string; categories: AbilityCategory[] }> = [
  { kind: 'defensive', label: 'Defensive', categories: [] },
  { kind: 'external', label: 'Externals', categories: [] },
  { kind: 'raid_dr', label: 'Raid DR', categories: [] },
  { kind: 'healer', label: 'Healer CDs', categories: [] },
  { kind: 'offensive', label: 'DPS CDs', categories: [] },
  { kind: 'consumable', label: 'Consumables', categories: [] },
  { kind: 'trinket', label: 'Trinkets', categories: [] },
  { kind: 'interrupt', label: 'Kicks', categories: [] },
  { kind: 'utility', label: 'Utility', categories: [] },
  { kind: 'custom', label: 'Custom', categories: [] },
];

// Fill each lane's categories from the shared mapping.
for (const cat of ALL_CATEGORIES) {
  const lane = LANES.find((l) => l.kind === CATEGORY_TO_LANE[cat]);
  lane?.categories.push(cat);
}
