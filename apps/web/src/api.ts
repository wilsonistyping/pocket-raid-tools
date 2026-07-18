import type {
  EncounterCooldownTimeline,
  EncounterDeaths,
  DeathReport,
  EncounterDamageTimeline,
  DamageMechanic,
  EncounterKicks,
  ReportMeta,
  Guild,
  GuildReportsPage,
  AbilityDef,
  SpellTooltip,
  ItemTooltip,
  PlayerSummary,
  MplusSeasonInfo,
  CompareBoard,
  CompareEntry,
  CompareMetric,
  RankingMeta,
  SkippedRow,
} from '@raid/core';
import { getAccessKey } from './accessKey.js';

/** A dungeon+spec selection, the shared shape for the compare and rankings endpoints. */
export interface CompareQuery {
  dungeon: number;
  className: string;
  specName: string;
  metric: CompareMetric;
  n?: number;
}
export interface PinnedRunQuery {
  code: string;
  fightID: number;
  actorId: number;
  dungeon: number;
  className: string;
  specName: string;
}
/** One keystone run in a pasted own log (own-run stage 1). Mirrors the server's OwnRun. */
export interface OwnRun {
  fightID: number;
  dungeon: { encounterID: number; name: string };
  keyLevel?: number;
  durationMs: number;
  startTime: number;
}
/** A candidate player in a chosen own run (own-run stage 2), with fight-scoped class/spec. */
export interface OwnRunPlayer {
  actorId: number;
  name: string;
  class?: string;
  spec?: string;
  server?: string;
  region?: string;
}

function compareParams(q: CompareQuery): string {
  const params = new URLSearchParams({
    dungeon: String(q.dungeon),
    class: q.className,
    spec: q.specName,
    metric: q.metric,
  });
  if (q.n != null) params.set('n', String(q.n));
  return params.toString();
}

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

/** Fired when the server rejects our access key (401); App shows the key-entry gate. */
export const UNAUTHORIZED_EVENT = 'prt:unauthorized';

async function request<T>(path: string, init?: RequestInit): Promise<T> {
  let res: Response;
  const accessKey = getAccessKey();
  const headers = accessKey ? { ...init?.headers, 'x-prt-key': accessKey } : init?.headers;
  try {
    // Bounded so a hung cell connection surfaces as a retryable error instead of an infinite
    // spinner; generous enough for a cold build of a large report. AbortSignal.any preserves a
    // CALLER'S signal (the compare board aborts a superseded load) alongside our timeout — the raw
    // `signal:` would otherwise overwrite it.
    const signal = init?.signal
      ? AbortSignal.any([init.signal, AbortSignal.timeout(60_000)])
      : AbortSignal.timeout(60_000);
    res = await fetch(`${BASE}${path}`, { ...init, headers, signal });
  } catch (err) {
    // A deliberate caller abort is not a connectivity failure; surface it as-is so the caller's
    // stale-response guard can swallow it rather than flashing "could not reach the server".
    if (err instanceof DOMException && err.name === 'AbortError' && init?.signal?.aborted) throw err;
    throw new Error(
      import.meta.env.DEV
        ? `Could not reach the server at ${BASE || 'this origin'}. Is it running (pnpm dev:server)?`
        : 'Could not reach the server. Check your connection and try again.',
    );
  }
  if (res.status === 401) {
    // Locked deployment and our key is missing/wrong: raise the gate, keep the thrown error terse
    // (the gate overlays whatever error banner this lands in).
    window.dispatchEvent(new Event(UNAUTHORIZED_EVENT));
    throw new Error('This deployment requires an access key.');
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

const get = <T>(path: string, signal?: AbortSignal) => request<T>(path, signal ? { signal } : undefined);

export const api = {
  report: (code: string, opts: { fresh?: boolean; revalidate?: boolean } = {}) => {
    const params = new URLSearchParams();
    if (opts.fresh) params.set('fresh', '1');
    else if (opts.revalidate) params.set('revalidate', '1');
    const qs = params.toString();
    return get<ReportMeta>(`/api/reports/${encodeURIComponent(code)}${qs ? `?${qs}` : ''}`);
  },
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
  // A guild's public reports (paginated). Report/guild HISTORY is browser-local: see history.ts.
  guildReports: (id: number, page = 1) =>
    get<GuildReportsPage>(`/api/guilds/${id}/reports?page=${page}`),
  // Look up any guild by name + realm + region; throws "No guild …" on a miss.
  lookupGuild: (name: string, server: string, region: string) =>
    get<Guild>(
      `/api/guilds/lookup?name=${encodeURIComponent(name)}&server=${encodeURIComponent(
        server,
      )}&region=${encodeURIComponent(region)}`,
    ),
  // M4.0: the report-wide Player Summary (no fresh param by design — finished-report rollup).
  playerSummary: (code: string, actorId: number) =>
    get<PlayerSummary>(`/api/reports/${encodeURIComponent(code)}/players/${actorId}/summary`),
  // M+ Keystone Compare (docs/SPEC-MPLUS-COMPARE.md). The board fan-out can take seconds, so its
  // loads pass a caller `signal` and the client's stale-response guard aborts a superseded one.
  mplusSeason: (signal?: AbortSignal) => get<MplusSeasonInfo>('/api/mplus/season', signal),
  mplusCompare: (q: CompareQuery, signal?: AbortSignal) =>
    get<CompareBoard>(`/api/mplus/compare?${compareParams(q)}`, signal),
  mplusRankings: (q: CompareQuery & { page?: number }, signal?: AbortSignal) =>
    get<{ rows: RankingMeta[]; skipped: SkippedRow[]; hasMorePages: boolean; season: { zoneId: number; name: string; difficultyId: number } }>(
      `/api/mplus/rankings?${compareParams(q)}${q.page ? `&page=${q.page}` : ''}`,
      signal,
    ),
  mplusOwnRuns: (code: string, signal?: AbortSignal) =>
    get<OwnRun[]>(`/api/mplus/own-run?code=${encodeURIComponent(code)}`, signal),
  mplusOwnRunPlayers: (code: string, fightID: number, signal?: AbortSignal) =>
    get<OwnRunPlayer[]>(
      `/api/mplus/own-run/players?code=${encodeURIComponent(code)}&fightID=${fightID}`,
      signal,
    ),
  mplusPinnedRun: (p: PinnedRunQuery, signal?: AbortSignal) => {
    const params = new URLSearchParams({
      code: p.code,
      fightID: String(p.fightID),
      actorId: String(p.actorId),
      dungeon: String(p.dungeon),
      class: p.className,
      spec: p.specName,
    });
    return get<CompareEntry>(`/api/mplus/pinned-run?${params.toString()}`, signal);
  },
  abilities: () => get<AbilityDef[]>('/api/abilities'),
  // Rich Wowhead tooltip HTML for the interactive filter-lane tooltip (comments.md #14).
  spellTooltip: (id: number) => get<SpellTooltip>(`/api/spells/${id}/tooltip`),
  // Item identity + Wowhead tooltip for the M4.0 gear table; bonus ids pick the exact variant.
  itemTooltip: (id: number, bonusIds: number[] = []) =>
    get<ItemTooltip>(
      `/api/items/${id}/tooltip${bonusIds.length ? `?bonus=${bonusIds.join(':')}` : ''}`,
    ),
};
