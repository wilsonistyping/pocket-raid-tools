import type {
  EncounterCooldownTimeline,
  EncounterDeaths,
  DeathReport,
  ReportMeta,
  RecentReport,
  Guild,
  GuildReportsPage,
  AbilityDef,
  SpellCandidate,
  SpellTooltip,
} from '@raid/core';

const BASE = (import.meta.env.VITE_API_BASE as string | undefined) ?? 'http://localhost:8787';

async function request<T>(path: string, init?: RequestInit): Promise<T> {
  let res: Response;
  try {
    res = await fetch(`${BASE}${path}`, init);
  } catch {
    throw new Error(`Could not reach the server at ${BASE}. Is it running (pnpm dev:server)?`);
  }
  if (!res.ok) {
    let message = `${res.status} ${res.statusText}`;
    try {
      const body = (await res.json()) as { error?: string };
      if (body?.error) message = body.error;
    } catch {
      /* non-JSON error body */
    }
    throw new Error(message);
  }
  return (await res.json()) as T;
}

const get = <T>(path: string) => request<T>(path);

function send<T>(method: string, path: string, body?: unknown): Promise<T> {
  return request<T>(path, {
    method,
    headers: body !== undefined ? { 'Content-Type': 'application/json' } : undefined,
    body: body !== undefined ? JSON.stringify(body) : undefined,
  });
}

export const api = {
  report: (code: string) => get<ReportMeta>(`/api/reports/${encodeURIComponent(code)}`),
  encounterCooldowns: (code: string, encounterID: number, opts: { fresh?: boolean } = {}) =>
    get<EncounterCooldownTimeline>(
      `/api/reports/${encodeURIComponent(code)}/encounters/${encounterID}/cooldowns${
        opts.fresh ? '?fresh=1' : ''
      }`,
    ),
  // M2 deaths — list tier (all deaths) and detail tier (one death, by key).
  encounterDeaths: (code: string, encounterID: number, opts: { fresh?: boolean } = {}) =>
    get<EncounterDeaths>(
      `/api/reports/${encodeURIComponent(code)}/encounters/${encounterID}/deaths${
        opts.fresh ? '?fresh=1' : ''
      }`,
    ),
  deathDetail: (code: string, encounterID: number, key: string, opts: { fresh?: boolean } = {}) =>
    get<DeathReport>(
      `/api/reports/${encodeURIComponent(code)}/encounters/${encounterID}/deaths/${encodeURIComponent(
        key,
      )}${opts.fresh ? '?fresh=1' : ''}`,
    ),
  // History of opened reports (comments.md #18).
  recent: () => get<RecentReport[]>('/api/recent'),
  deleteRecent: (code: string) =>
    send<{ deleted: boolean }>('DELETE', `/api/recent/${encodeURIComponent(code)}`),
  // Guilds captured from opened reports, and a guild's public reports (paginated).
  guilds: () => get<Guild[]>('/api/guilds'),
  guildReports: (id: number, page = 1) =>
    get<GuildReportsPage>(`/api/guilds/${id}/reports?page=${page}`),
  // Look up any guild by name + realm + region; throws "No guild …" on a miss.
  lookupGuild: (name: string, server: string, region: string) =>
    get<Guild>(
      `/api/guilds/lookup?name=${encodeURIComponent(name)}&server=${encodeURIComponent(
        server,
      )}&region=${encodeURIComponent(region)}`,
    ),
  deleteGuild: (id: number) => send<{ deleted: boolean }>('DELETE', `/api/guilds/${id}`),
  abilities: () => get<AbilityDef[]>('/api/abilities'),
  // M1.5 taxonomy editor: search a trusted spell DB (Wowhead) by name or id, then add.
  searchSpells: (q: string) => get<SpellCandidate[]>(`/api/spells/search?q=${encodeURIComponent(q)}`),
  // Rich Wowhead tooltip HTML for the interactive filter-lane tooltip (comments.md #14).
  spellTooltip: (id: number) => get<SpellTooltip>(`/api/spells/${id}/tooltip`),
  saveAbility: (def: AbilityDef) => send<AbilityDef>('PUT', `/api/abilities/${def.id}`, def),
  deleteAbility: (id: number) => send<{ deleted: boolean }>('DELETE', `/api/abilities/${id}`),
};
