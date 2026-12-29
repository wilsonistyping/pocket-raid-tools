import type {
  CooldownFrame,
  EncounterCooldownPreview,
  EncounterCooldownResponse,
  EncounterCooldownTimeline,
  EncounterDeaths,
  DeathReport,
  EncounterDamageTimeline,
  DamageMechanic,
  ReportMeta,
  ReportView,
  Guild,
  GuildReportsPage,
  AbilityDef,
  PlayerLoadoutSummary,
  MplusSeasonInfo,
  CompareBoard,
  CompareEntry,
  CompareMetric,
  RankingMeta,
  SkippedRow,
  ReviewIndex,
  ReviewToolKey,
  ReviewWindow,
} from '@raid/core';
import { getAccessKey } from './accessKey.js';
import { forgetReport, readReport, remember, ReportRefusedError, seeReport, type Sized } from './reportMemory.js';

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

function unreachable(): Error {
  return new Error(
    import.meta.env.DEV
      ? `Could not reach the server at ${BASE || 'this origin'}. Is it running (pnpm dev:server)?`
      : 'Could not reach the server. Check your connection and try again.',
  );
}

async function request(path: string, init?: RequestInit): Promise<Response> {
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
    if (init?.signal?.aborted) throw init.signal.reason ?? err;
    throw unreachable();
  }
  if (res.status === 401) {
    // Locked deployment and our key is missing/wrong: raise the gate, keep the thrown error terse
    // (the gate overlays whatever error banner this lands in).
    window.dispatchEvent(new Event(UNAUTHORIZED_EVENT));
    throw withStatus('This deployment requires an access key.', res);
  }
  if (!res.ok) {
    let message = `${res.status} ${res.statusText}`;
    try {
      const body = (await res.json()) as { error?: string };
      if (body?.error) message = body.error;
    } catch {
      /* non-JSON error body */
    }
    throw withStatus(message, res);
  }
  return res;
}

/** The connection can also drop partway through the body. */
async function readBody<T>(read: () => Promise<T>, signal?: AbortSignal): Promise<T> {
  try {
    return await read();
  } catch (err) {
    if (signal?.aborted) throw signal.reason ?? err;
    throw err instanceof SyntaxError ? err : unreachable();
  }
}

const readJson = <T>(res: Response, signal?: AbortSignal) => readBody<T>(() => res.json(), signal);

async function get<T>(path: string, signal?: AbortSignal): Promise<T> {
  return readJson(await request(path, signal ? { signal } : undefined), signal);
}

async function sized<T>(res: Response, signal?: AbortSignal): Promise<Sized<T>> {
  const text = await readBody(() => res.text(), signal);
  const value = JSON.parse(text) as T & ReportView;
  return { value, size: text.length, snapshot: value.snapshot };
}

/** An answer this tab can use again when the reader comes back to the boss. */
function reusable<T>(code: string | undefined, path: string, opts: AnalysisRequest = {}): Promise<T> {
  return remember(plainPath(path), {
    code, fresh: opts.fresh, poll: checkReport,
    load: async () => sized<T>(await request(path, opts.signal ? { signal: opts.signal } : undefined), opts.signal),
  });
}

/** The parts of an address that change how an answer is delivered, not what it says. */
function plainPath(path: string): string {
  const [base, query] = path.split('?');
  const params = new URLSearchParams(query);
  // `pullId` only picks what a stream sends first.
  if (params.has('stream')) params.delete('pullId');
  for (const name of ['fresh', 'includeReport', 'stream']) params.delete(name);
  return `${base}?${params}`;
}

/**
 * One encounter AT ONE DIFFICULTY. WCL shares the encounterID across difficulties, so the id
 * alone would pool a Heroic kill with Mythic prog; every per-encounter call carries both.
 */
export interface EncounterRef {
  encounterID: number;
  difficulty: number | null;
}

interface AnalysisRequest {
  fresh?: boolean;
  signal?: AbortSignal;
}

function encounterPath(
  code: string,
  enc: EncounterRef,
  tail: string,
  opts: { fresh?: boolean; abilityIds?: number[]; n?: number; includeReport?: boolean; stream?: boolean; pullId?: number; forPull?: number },
): string {
  const params = new URLSearchParams();
  if (enc.difficulty != null) params.set('difficulty', String(enc.difficulty));
  if (opts.abilityIds?.length) params.set('abilities', opts.abilityIds.join(','));
  if (opts.forPull != null) params.set('forPull', String(opts.forPull));
  if (opts.n != null) params.set('n', String(opts.n));
  if (opts.fresh) params.set('fresh', '1');
  if (opts.includeReport) params.set('includeReport', '1');
  if (opts.stream) {
    params.set('stream', '1');
    if (opts.pullId != null) params.set('pullId', String(opts.pullId));
  }
  const qs = params.toString();
  return `/api/reports/${encodeURIComponent(code)}/encounters/${enc.encounterID}/${tail}${qs ? `?${qs}` : ''}`;
}

interface CooldownOptions extends AnalysisRequest {
  includeReport?: boolean;
  pullId?: number;
  onPreview?: (preview: EncounterCooldownPreview) => void;
}

async function encounterCooldowns(code: string, enc: EncounterRef, opts: CooldownOptions = {}): Promise<EncounterCooldownResponse> {
  const path = encounterPath(code, enc, 'cooldowns', { ...opts, stream: !!opts.onPreview && !opts.fresh });
  let report: ReportMeta | undefined;
  const timeline = await remember<EncounterCooldownTimeline>(plainPath(path), {
    code, fresh: opts.fresh, skip: opts.includeReport, poll: checkReport,
    load: async () => {
      const { value, ...held } = await loadCooldowns(path, enc, opts);
      const { report: full, ...rest } = value;
      report = full;
      if (full) seeReport(full);
      return { value: rest, ...held };
    },
  });
  return report ? { ...timeline, report } : timeline;
}

async function loadCooldowns(path: string, enc: EncounterRef, opts: CooldownOptions): Promise<Sized<EncounterCooldownResponse>> {
  const res = await request(path, { signal: opts.signal });
  if (!res.headers.get('content-type')?.startsWith('application/x-ndjson')) return sized(res, opts.signal);

  // A fetch chunk may split a UTF-8 character or contain both frames. A preview alone,
  // even a correctly terminated one, must never count as the finished timeline.
  const interrupted = new Error('Timeline interrupted. Refresh to retry.');
  if (!res.body) throw interrupted;
  const reader = res.body.getReader();
  const decoder = new TextDecoder();
  let pending = '';
  let preview: EncounterCooldownPreview | undefined;
  let complete: Sized<EncounterCooldownResponse> | undefined;
  try {
    for (;;) {
      const { value, done } = await reader.read().catch((err) => {
        if (opts.signal?.aborted) throw opts.signal.reason ?? err;
        throw interrupted;
      });
      if (done) break;
      const lines = decoder.decode(value, { stream: true }).split('\n');
      lines[0] = pending + lines[0];
      pending = lines.pop()!;
      for (const line of lines) {
        let frame: CooldownFrame;
        try {
          frame = JSON.parse(line);
        } catch {
          throw interrupted;
        }
        if (frame?.type === 'error') throw new Error(frame.error);
        if (complete || frame?.timeline?.encounterID !== enc.encounterID || !Array.isArray(frame.timeline.pulls)) {
          throw interrupted;
        }
        if (frame.type === 'preview' && !preview && Array.isArray(frame.timeline.readyPullIds)) {
          preview = frame.timeline;
          opts.onPreview?.(preview);
        } else if (frame.type === 'complete' && preview) {
          const pulls = frame.timeline.pulls;
          if ('readyPullIds' in frame.timeline || pulls.length !== preview.pulls.length ||
              preview.pulls.some((p, i) => p.pullId !== pulls[i]?.pullId)) throw interrupted;
          complete = { value: frame.timeline, size: line.length, snapshot: frame.timeline.snapshot };
        } else {
          throw interrupted;
        }
      }
    }
    if (!complete || pending || decoder.decode()) throw interrupted;
    return complete;
  } finally {
    void reader.cancel().catch(() => {});
  }
}

async function requestReportPoll(
  code: string, query: Record<string, string>, signal?: AbortSignal, catchUp = false,
): Promise<ReportMeta | null> {
  const params = new URLSearchParams(query);
  if (catchUp) params.set('catchUp', '1');
  return reportRead(code, async () => {
    const res = await request(`/api/reports/${encodeURIComponent(code)}?${params}`, { signal, cache: 'no-store' });
    return res.status === 204 ? null : readJson(res, signal);
  });
}

function withStatus(message: string, { status }: Response): Error {
  return Object.assign(new Error(message), { status });
}

function reportRead<T extends ReportMeta | null>(code: string, read: () => Promise<T>): Promise<T> {
  return readReport(code, () => read().catch((err: Error & { status?: number }) => {
    const refused = [401, 403, 404].includes(err.status!) || /^Report not found or not accessible\b/.test(err.message);
    throw refused ? new ReportRefusedError(err.message) : err;
  }));
}

const checkReport = (code: string, snapshot: string, deferred: boolean) =>
  deferred ? api.pollOverview(code, snapshot) : api.pollReport(code, snapshot);

export const api = {
  report: (code: string, opts: AnalysisRequest & { overview?: boolean } = {}) => {
    const params = new URLSearchParams();
    if (opts.fresh) params.set('fresh', '1');
    if (opts.overview) params.set('overview', '1');
    const qs = params.toString();
    if (opts.fresh) forgetReport(code);
    return reportRead(code, () =>
      get<ReportMeta>(`/api/reports/${encodeURIComponent(code)}${qs ? `?${qs}` : ''}`, opts.signal));
  },
  // `catchUp` asks for a copy at most 20 seconds old, after time spent locked or offline.
  pollReport: (code: string, snapshot: string, signal?: AbortSignal, catchUp?: boolean) =>
    requestReportPoll(code, { pollSnapshot: snapshot }, signal, catchUp),
  pollOverview: (code: string, snapshot: string, signal?: AbortSignal, catchUp?: boolean) =>
    requestReportPoll(code, { overview: '1', pollOverviewSnapshot: snapshot }, signal, catchUp),
  encounterCooldowns,
  // M2 deaths — list tier (all deaths) and detail tier (one death, by key).
  encounterDeaths: (code: string, enc: EncounterRef, opts: AnalysisRequest = {}) =>
    reusable<EncounterDeaths>(code, encounterPath(code, enc, 'deaths', opts), opts),
  deathDetail: (code: string, enc: EncounterRef, key: string, opts: AnalysisRequest = {}) =>
    reusable<DeathReport>(code, encounterPath(code, enc, `deaths/${encodeURIComponent(key)}`, opts), opts),
  // M3.1 damage-taken — Tier 1 (mechanic picker) and Tier 2 (per-pull marks for the chosen ids).
  // `forPull` reads only the hits that pull needs; `readyPullIds` in the answer names the complete pulls.
  damageMechanics: (code: string, enc: EncounterRef, opts: AnalysisRequest = {}) =>
    reusable<DamageMechanicsResponse>(code, encounterPath(code, enc, 'damage-taken/mechanics', opts), opts),
  damageTimeline: (
    code: string,
    enc: EncounterRef,
    abilityIds: number[],
    opts: AnalysisRequest & { forPull?: number } = {},
  ) => reusable<EncounterDamageTimeline>(code, encounterPath(code, enc, 'damage-taken', { ...opts, abilityIds }), opts),
  // Assignment review tools (docs/SPEC-ULATEK-REVIEW.md). Both 404 for an encounter or difficulty
  // without registered tools, and while the server gate is off. The server resolves window bounds
  // from anchor events; `n` picks an incident (eggLosses only).
  reviewIndex: (code: string, enc: EncounterRef, opts: { fresh?: boolean } = {}) =>
    get<ReviewIndex>(encounterPath(code, enc, 'review', opts)),
  reviewWindow: (
    code: string,
    enc: EncounterRef,
    pullId: number,
    tool: ReviewToolKey,
    opts: { fresh?: boolean; n?: number } = {},
  ) => get<ReviewWindow>(encounterPath(code, enc, `pulls/${pullId}/review/${tool}`, opts)),
  // A guild's public reports (paginated). Report/guild HISTORY is browser-local: see history.ts.
  guildReports: (id: number, page = 1, signal?: AbortSignal) =>
    get<GuildReportsPage>(`/api/guilds/${id}/reports?page=${page}`, signal),
  // Look up any guild by name + realm + region; throws "No guild …" on a miss.
  lookupGuild: (name: string, server: string, region: string, signal?: AbortSignal) =>
    get<Guild>(
      `/api/guilds/lookup?name=${encodeURIComponent(name)}&server=${encodeURIComponent(
        server,
      )}&region=${encodeURIComponent(region)}`,
      signal,
    ),
  // The player page only needs identity, stats, gear and talents.
  playerSummary: (code: string, actorId: number) =>
    get<PlayerLoadoutSummary>(`/api/reports/${encodeURIComponent(code)}/players/${actorId}/summary?loadout=1`),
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
  abilities: () => reusable<AbilityDef[]>(undefined, '/api/abilities'),
};
