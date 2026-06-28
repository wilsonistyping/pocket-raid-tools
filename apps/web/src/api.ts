import type { EncounterCooldownTimeline, ReportMeta, AbilityDef } from '@raid/core';

const BASE = (import.meta.env.VITE_API_BASE as string | undefined) ?? 'http://localhost:8787';

async function get<T>(path: string): Promise<T> {
  let res: Response;
  try {
    res = await fetch(`${BASE}${path}`);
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

export const api = {
  report: (code: string) => get<ReportMeta>(`/api/reports/${encodeURIComponent(code)}`),
  encounterCooldowns: (code: string, encounterID: number, opts: { fresh?: boolean } = {}) =>
    get<EncounterCooldownTimeline>(
      `/api/reports/${encodeURIComponent(code)}/encounters/${encounterID}/cooldowns${
        opts.fresh ? '?fresh=1' : ''
      }`,
    ),
  abilities: () => get<AbilityDef[]>('/api/abilities'),
};
