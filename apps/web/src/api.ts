import type {
  EncounterCooldownTimeline,
  EncounterDeaths,
  DeathReport,
  EncounterDamageTimeline,
  DamageMechanic,
  EncounterKicks,
  ReportMeta,
  RecentReport,
  Guild,
  GuildReportsPage,
  AbilityDef,
  SpellTooltip,
} from '@raid/core';

/** Tier-1 damage-taken response: the mechanic picker list for an encounter (M3.1). */
export interface DamageMechanicsResponse {
  encounterID: number;
  encounterName: string;
  mechanics: DamageMechanic[];
}

// Dev default reaches the tsx server across origins (Vite on :5173, API on :8787).
// Production builds default to '' (same-origin relative), since the server serves the built app.
const BASE =
  (import.meta.env.VITE_API_BASE as string | undefined) ??
  (import.meta.env.DEV ? 'http://localhost:8787' : '');

async function request<T>(path: string, init?: RequestInit): Promise<T> {
  let res: Response;
  try {
    res = await fetch(`${BASE}${path}`, init);
  } catch {
    throw new Error(
      `Could not reach the server at ${BASE || 'this origin'}. Is it running (pnpm dev:server)?`,
    );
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
  report: (code: string, opts: { fresh?: boolean } = {}) =>
    get<ReportMeta>(`/api/reports/${encodeURIComponent(code)}${opts.fresh ? '?fresh=1' : ''}`),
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
  // M3.1 damage-taken — Tier 1 (mechanic picker) and Tier 2 (per-pull marks for the chosen ids).
  damageMechanics: (code: string, encounterID: number, opts: { fresh?: boolean } = {}) =>
    get<DamageMechanicsResponse>(
      `/api/reports/${encodeURIComponent(code)}/encounters/${encounterID}/damage-taken/mechanics${
        opts.fresh ? '?fresh=1' : ''
      }`,
    ),
  damageTimeline: (
    code: string,
    encounterID: number,
    abilityIds: number[],
    opts: { fresh?: boolean } = {},
  ) => {
    const params = new URLSearchParams();
    if (abilityIds.length) params.set('abilities', abilityIds.join(','));
    if (opts.fresh) params.set('fresh', '1');
    const qs = params.toString();
    return get<EncounterDamageTimeline>(
      `/api/reports/${encodeURIComponent(code)}/encounters/${encounterID}/damage-taken${qs ? `?${qs}` : ''}`,
    );
  },
  // Bespoke L'ura Termination Matrix kick-order view (interrupt order per frame/set/pull).
  encounterKicks: (code: string, encounterID: number, opts: { fresh?: boolean } = {}) =>
    get<EncounterKicks>(
      `/api/reports/${encodeURIComponent(code)}/encounters/${encounterID}/kicks${
        opts.fresh ? '?fresh=1' : ''
      }`,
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
  // Rich Wowhead tooltip HTML for the interactive filter-lane tooltip (comments.md #14).
  spellTooltip: (id: number) => get<SpellTooltip>(`/api/spells/${id}/tooltip`),
};
