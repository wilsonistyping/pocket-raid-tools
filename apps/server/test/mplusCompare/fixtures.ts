import { readFileSync } from 'node:fs';

export function load<T>(name: string): T {
  const file = new URL(`../fixtures/wcl/${name}.json`, import.meta.url);
  return JSON.parse(readFileSync(file, 'utf8')) as T;
}

export function loadOwnRunFixtures() {
  return {
    seasonZones: load<{ zones: unknown[] }>('season-zones'),
    classes: load<{ classes: unknown[] }>('classes'),
    report: load<Record<string, unknown>>('report-query'),
    playerDetails: load<Record<string, unknown>>('playerDetails-combatantInfo'),
    casts: load<Array<{ sourceID: number }>>('casts-fight-scoped'),
  };
}
