import type { CompareBoard, CompareEntry, MplusSeasonInfo, ReportMeta } from '@raid/core';

/** Shared fixtures for the drill-in + restoration App tests (desktop + phone), so the two cannot drift. */

export const SEASON: MplusSeasonInfo = {
  zoneId: 47, name: 'Mythic+ Season 1', difficultyId: 10,
  dungeons: [{ encounterID: 10658, name: 'Pit of Saron' }],
  classes: [{ id: 12, name: 'Demon Hunter', slug: 'DemonHunter', specs: [{ id: 1, name: 'Havoc', slug: 'Havoc' }] }],
};

export const TAX = [
  { id: 191427, name: 'Metamorphosis', category: 'major_dps', class: 'DemonHunter', spec: 'Havoc', icon: 'a' },
  { id: 198589, name: 'Blur', category: 'defensive_personal', class: 'DemonHunter', icon: 'b' },
];

const seg = (id: number, boss: boolean, s: number, e: number) =>
  ({ id, name: boss ? 'Ick' : 'Trash', boss, encounterID: boss ? 999 : 0, kill: boss, startMs: s, endMs: e, enemyActorIds: [] });
const blur = { pullId: 14, actorId: 4, abilityId: 198589, abilityName: 'Blur', category: 'defensive_personal' as const, lane: 'defensive' as const, offsetMs: 1000, icon: 'b' };

export const BOARD: CompareBoard = {
  dungeon: { encounterID: 10658, name: 'Pit of Saron' },
  class: 'DemonHunter', spec: 'Havoc', metric: 'dps',
  season: { zoneId: 47, name: 'Mythic+ Season 1', difficultyId: 10 },
  entries: [{
    rowId: 'RUNRPT01:14:4',
    source: { kind: 'ranked', ranking: { code: 'RUNRPT01', fightID: 14, rank: 1, keyLevel: 23, character: { name: 'Tyz', server: 'S', region: 'EU', class: 'DemonHunter', spec: 'Havoc' }, amount: 250000, metric: 'dps', startTime: 1 } },
    run: { code: 'RUNRPT01', fightID: 14, dungeon: { encounterID: 10658, name: 'Pit of Saron' }, keystone: { level: 23, affixes: [], result: 'timed' }, segments: [seg(1, true, 0, 120000), seg(2, false, 150000, 200000)], durationMs: 1_700_000 },
    player: { actorId: 4, name: 'Tyz', class: 'DemonHunter', spec: 'Havoc', uses: [blur], deaths: [] },
  }],
  scan: { loaded: 1, skipped: [], rowsScanned: 100, candidatesResolved: 1, predictedPointsSpent: 25, hasMorePages: false, stoppedBy: 'exhausted' },
};

export const PIN: CompareEntry = {
  rowId: 'MINE0000:9:4', source: { kind: 'pinned' },
  run: { code: 'MINE0000', fightID: 9, dungeon: { encounterID: 10658, name: 'Pit of Saron' }, keystone: { level: 20, affixes: [], result: 'timed' }, segments: [seg(1, true, 0, 90000)], durationMs: 1_600_000 },
  player: { actorId: 4, name: 'Myself', class: 'DemonHunter', spec: 'Havoc', uses: [blur], deaths: [] },
};

export const REPORT = {
  code: 'RUNRPT01', title: 'Run Report', startTime: 0, endTime: 1, zoneName: 'z', guild: null,
  encounters: [{ encounterID: 10658, name: 'Pit of Saron', kind: 'dungeon', pulls: [{ id: 14 }] }], actors: [],
} as unknown as ReportMeta;

export const COMPARE_URL = '/compare?dungeon=10658&class=DemonHunter&spec=Havoc&metric=dps&pin=MINE0000:9:4';
