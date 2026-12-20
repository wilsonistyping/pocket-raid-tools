/** Format milliseconds as m:ss (fight-relative time). */
export function mmss(ms: number): string {
  const total = Math.round(ms / 1000);
  const m = Math.floor(total / 60);
  const s = total % 60;
  return `${m}:${s.toString().padStart(2, '0')}`;
}

/** Format milliseconds as m:ss.s, rounded to the tenth first so 59.96 s reads 1:00.0, not 0:60.0. */
export function mmssTenths(ms: number): string {
  const tenths = Math.round(ms / 100);
  const m = Math.floor(tenths / 600);
  const s = (tenths % 600) / 10;
  return `${m}:${s.toFixed(1).padStart(4, '0')}`;
}

/** Signed m:ss around an anchor, e.g. -30_000 -> "-0:30", 70_000 -> "1:10" (phase-aligned axis). */
export function relMmss(ms: number): string {
  return ms < 0 ? `-${mmss(-ms)}` : mmss(ms);
}

/** Compact boss HP, always rounded down: 92.84 -> "92", 7.46 -> "7.4", 0.629 -> "0.62".
 * Keep two significant figures below 10%; use the same value for progress color buckets. */
export function pct2sf(p: number): string {
  if (p >= 10) return `${Math.floor(p)}`;
  if (p <= 0 || !Number.isFinite(p)) return `${p}`;
  const scale = 10 ** (1 - Math.floor(Math.log10(p)));
  const scaled = p * scale;
  // Absorb floating-point noise (e.g. 0.29 * 100 is just below 29).
  return `${Number((Math.floor(scaled + Number.EPSILON * scaled) / scale).toPrecision(2))}`;
}

/**
 * The boss-HP % to show for a pull: WCL's `bossPercentage` (the boss's actual health when the
 * fight ended — what the WCL site prints per pull) when present, falling back to the
 * phase-weighted `fightPercentage` for payloads built before the field existed. The two diverge
 * on multi-phase fights (e.g. a boss that resets to 100% in its final phase).
 */
export function healthPct(p: { bossPercentage?: number | null; fightPercentage: number | null }): number | null {
  return p.bossPercentage ?? p.fightPercentage;
}

/**
 * The % that sets a pull's color: WCL's phase-weighted `fightPercentage` (how much of the whole
 * fight remained), so a low boss HP in an early phase does not read as a near-kill.
 */
export function progressPct(p: { bossPercentage?: number | null; fightPercentage: number | null }): number | null {
  return p.fightPercentage ?? p.bossPercentage ?? null;
}

/** Compact damage/number formatting, e.g. 2_959_571 -> "3.0M", 249_018 -> "249k" (M3.1 marks). */
export function fmtAmount(n: number): string {
  if (n >= 1_000_000) return `${(n / 1_000_000).toFixed(1)}M`;
  if (n >= 1_000) return `${Math.round(n / 1_000)}k`;
  return `${Math.round(n)}`;
}

/** Wall-clock time of an epoch-ms instant, e.g. "5:52 PM" (the overview's per-pull timestamp). */
export function wallClock(epochMs: number): string {
  return new Date(epochMs).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' });
}

/**
 * Compact relative age of an epoch-ms instant, e.g. "just now", "3h ago", "2d ago" (recents list).
 * Falls back to a short date past a week so an old report reads as a date, not "57d ago".
 */
export function relativeTime(epochMs: number, now: number = Date.now()): string {
  const sec = Math.max(0, Math.round((now - epochMs) / 1000));
  if (sec < 45) return 'just now';
  const min = Math.round(sec / 60);
  if (min < 60) return `${min}m ago`;
  const hr = Math.round(min / 60);
  if (hr < 24) return `${hr}h ago`;
  const day = Math.round(hr / 24);
  if (day <= 7) return `${day}d ago`;
  return new Date(epochMs).toLocaleDateString([], { month: 'short', day: 'numeric' });
}

/**
 * Pull the bare report code out of whatever the user pasted — a full Warcraft Logs URL
 * (any subdomain, with or without #fight/?type fragments or a trailing slash) or just the
 * code itself. e.g. "https://www.warcraftlogs.com/reports/7vhndJXHDPxrqYLV#fight=3" -> "7vhndJXHDPxrqYLV".
 */
export function parseReportCode(input: string): string {
  const s = input.trim();
  const wcl = s.match(/reports\/([A-Za-z0-9]+)/)?.[1];
  if (wcl) return wcl;
  // One of our own deep links (comments.md #52), e.g. "https://host/QLY48Jq3tHmPXg1G".
  return s.match(/^https?:\/\/[^/]+\/([A-Za-z0-9]+)\/?$/)?.[1] ?? s;
}

/**
 * Own-run reference from a pasted report: the code PLUS an optional `#fight=` preselection (§6).
 * WCL deep links carry the fight in the fragment ("…/reports/ABC#fight=3"); this preserves it so the
 * own-run flow can preselect that run. Deliberately SEPARATE from `parseReportCode`, which ignores
 * the fragment — report-code parsing everywhere else must stay unchanged. Only a positive integer
 * fight preselects; `#fight=last` and junk yield just the code.
 */
export function parseReportRef(input: string): { code: string; fightID?: number } {
  const code = parseReportCode(input);
  // The fight value must be ALL digits and DELIMITED (a `&` or the end): "#fight=3junk" and
  // "?fight=3.5" must NOT preselect fight 3, and "#fight=last" must not preselect at all. The tail
  // anchor is what stops `\d+` from greedily accepting a numeric prefix of a junk value.
  const m = input.match(/[#?&]fight=([0-9]+)(?:&|$)/);
  const fightID = m ? Number(m[1]) : NaN;
  return Number.isSafeInteger(fightID) && fightID > 0 ? { code, fightID } : { code };
}

/**
 * Report code from an app deep-link path (comments.md #52), e.g. "/QLY48Jq3tHmPXg1G" ->
 * "QLY48Jq3tHmPXg1G". Null for "/" and anything that doesn't look like a WCL code.
 */
export function parseReportPath(pathname: string): string | null {
  return pathname.match(/^\/([A-Za-z0-9]{10,})\/?$/)?.[1] ?? null;
}

/** A parsed app deep link: which page of a report the URL addresses (comments.md #52, M4.0). */
export interface AppRoute {
  code: string;
  view: 'overview' | 'player' | 'encounter';
  /** Player-summary actor, or the by-player selection inside an encounter. */
  actorId?: number;
  encounterID?: number;
  /** WCL difficulty of the encounter group; absent on links from before groups split by it. */
  difficulty?: number;
  /** By-pull selection (WCL fight id) inside an encounter. */
  pullId?: number;
  section?: 'deaths' | 'damage';
  /** A recognized raid section with a rejected target. Never infer a player or pull from it. */
  invalidTarget?: boolean;
  deathKey?: string;
  /** Omitted selects the defaults. An empty list explicitly clears every mechanic. */
  abilityIds?: number[];
}

function canonicalAbilities(ids: number[]): number[] {
  return [...new Set(ids)].sort((a, b) => a - b);
}

function parseAnalysisPath(base: AppRoute, tail: string): AppRoute | null {
  const death = tail.match(/^deaths(?:\/player\/([1-9]\d*))?(?:\/death\/([1-9]\d*:[1-9]\d*:(?:0|[1-9]\d*)))?$/);
  if (death) {
    const actorId = death[1] ? Number(death[1]) : undefined;
    const deathKey = death[2];
    const parts = deathKey?.split(':').map(Number);
    if (actorId != null && !Number.isSafeInteger(actorId)) return null;
    if (parts && (!parts.every(Number.isSafeInteger) || (actorId != null && parts[1] !== actorId))) return null;
    return { ...base, section: 'deaths', actorId, deathKey };
  }
  const damage = tail.match(/^damage(?:\/(pull|player)\/([1-9]\d*))?(?:\/abilities\/(none|[1-9]\d*(?:,[1-9]\d*)*))?$/);
  if (!damage) return null;
  const id = damage[2] ? Number(damage[2]) : undefined;
  const ids = damage[3] === 'none' ? [] : damage[3]?.split(',').map(Number);
  if (id != null && !Number.isSafeInteger(id)) return null;
  if (ids && !ids.every(Number.isSafeInteger)) return null;
  return {
    ...base,
    section: 'damage',
    actorId: damage[1] === 'player' ? id : undefined,
    pullId: damage[1] === 'pull' ? id : undefined,
    abilityIds: ids && canonicalAbilities(ids),
  };
}

/** URL slugs for the raid difficulties; any other difficulty id is written as its number. */
const DIFFICULTY_SLUG: Record<number, string> = { 3: 'normal', 4: 'heroic', 5: 'mythic' };
const SLUG_DIFFICULTY: Record<string, number> = { normal: 3, heroic: 4, mythic: 5 };

function difficultySlug(difficulty: number): string {
  return DIFFICULTY_SLUG[difficulty] ?? String(difficulty);
}

/**
 * App deep-link path → route. Shapes:
 *   /<code>                                  → overview
 *   /<code>/player/<actorId>                 → player summary (M4.0)
 *   /<code>/encounter/<encId>/<diff>                → encounter (by-player default)
 *   /<code>/encounter/<encId>/<diff>/player/<id>    → encounter by-player, that player selected
 *   /<code>/encounter/<encId>/<diff>/pull/<fightId> → encounter by-pull, that pull selected
 *   …/deaths[/player/<id>][/death/<fight>:<actor>:<offset>]
 *   …/damage[/player/<id>|/pull/<fightId>][/abilities/<ids>|none]
 * `<diff>` is `normal|heroic|mythic` or a WCL difficulty id. It is optional on parse (older
 * links). A raid fight identifies its own difficulty. Other links default to the highest pulled.
 * Null for "/" and anything else.
 */
export function parseAppPath(pathname: string, options?: { recoverAnalysis?: boolean }): AppRoute | null {
  const code = parseReportPath(pathname);
  if (code) return { code, view: 'overview' };
  let m = pathname.match(/^\/([A-Za-z0-9]{10,})\/player\/(\d+)\/?$/);
  if (m) return { code: m[1]!, view: 'player', actorId: Number(m[2]) };
  m = pathname.match(
    /^\/([A-Za-z0-9]{10,})\/encounter\/(\d+)(?:\/(normal|heroic|mythic|\d+))?(?:\/(?:(player|pull)\/(\d+)|((?:deaths|damage).*?)))?\/?$/,
  );
  if (m) {
    const diff = m[3];
    const route: AppRoute = {
      code: m[1]!,
      view: 'encounter',
      encounterID: Number(m[2]),
      difficulty: diff == null ? undefined : (SLUG_DIFFICULTY[diff] ?? Number(diff)),
      actorId: m[4] === 'player' ? Number(m[5]) : undefined,
      pullId: m[4] === 'pull' ? Number(m[5]) : undefined,
    };
    if (!m[6]) return route;
    if (!Number.isSafeInteger(route.encounterID) || route.encounterID! <= 0) return null;
    if (route.difficulty != null && (!Number.isSafeInteger(route.difficulty) || route.difficulty <= 0)) return null;
    const parsed = parseAnalysisPath(route, m[6]);
    if (!parsed && options?.recoverAnalysis) {
      const section = m[6].split('/')[0];
      if (section === 'deaths' || section === 'damage') return { ...route, section, invalidTarget: true };
    }
    return parsed;
  }
  return null;
}

/**
 * The Keystone Compare route (docs/SPEC-MPLUS-COMPARE.md §6). A separate namespace from the
 * report deep links: `/compare?dungeon&class&spec&metric&n` (+ `pin=code:fightID:actorId`). All
 * fields optional, so a bare `/compare` opens the empty pickers. `compare` is 7 chars, so it can
 * never collide with a report code (`parseReportPath` needs 10+).
 */
export interface CompareRoute {
  dungeon?: number;
  className?: string;
  specName?: string;
  metric?: 'dps' | 'hps';
  n?: number;
  /** `code:fightID:actorId` of a pinned own-run row. */
  pin?: string;
}

export function isComparePath(pathname: string): boolean {
  return pathname === '/compare' || pathname === '/compare/';
}

/** A pinned own-run selection: which fight of which report, and which actor in it. */
export interface PinRef {
  code: string;
  fightID: number;
  actorId: number;
}

/** Serialize a pin selection to the `pin=` route token. Report codes are alphanumeric, so the colon
 *  join is unambiguous. */
export function makePin(p: PinRef): string {
  return `${p.code}:${p.fightID}:${p.actorId}`;
}

/** A report code is alphanumeric (WCL's own alphabet); no `:`, `.`, whitespace or punctuation. */
const PIN_CODE_RE = /^[A-Za-z0-9]+$/;
/** A pin's fight/actor id is a full-string run of digits — NOT `Number`, which would accept "14.0",
 *  "1e2", " 14", and overflow. Range/positivity is then checked with Number.isSafeInteger. */
const PIN_INT_RE = /^[0-9]+$/;

/**
 * Parse a `pin=` token, or null when malformed. A hand-edited or stale URL must degrade to "no pin"
 * (the ranked board still loads) and never trigger a paid pin validation on junk. STRICT: exactly
 * three parts, an alphanumeric code, and fight/actor that are full-string decimal, safe, positive
 * integers. Rejects decimals ("14.0"), exponents ("1e2"), whitespace (" :14:4", "BAD CODE:14:4"),
 * punctuation, and overflow.
 */
export function parsePin(pin: string): PinRef | null {
  const parts = pin.split(':');
  if (parts.length !== 3) return null;
  const [code, f, a] = parts as [string, string, string];
  if (!PIN_CODE_RE.test(code) || !PIN_INT_RE.test(f) || !PIN_INT_RE.test(a)) return null;
  const fightID = Number(f);
  const actorId = Number(a);
  if (!Number.isSafeInteger(fightID) || fightID <= 0 || !Number.isSafeInteger(actorId) || actorId <= 0) {
    return null;
  }
  return { code, fightID, actorId };
}

/** Board size bounds, mirrored from the server's MAX_N so the URL cannot claim an unbuildable board. */
export const COMPARE_MIN_N = 1;
export const COMPARE_MAX_N = 25;

export function parseCompareRoute(search: string): CompareRoute {
  const p = new URLSearchParams(search);
  const num = (v: string | null) => (v != null && /^\d+$/.test(v) ? Number(v) : undefined);
  const metric = p.get('metric');
  // Reject an out-of-range or non-integer n HERE rather than silently clamping downstream, so the
  // address never claims a board size the app will not honor.
  const rawN = num(p.get('n'));
  const n = rawN != null && rawN >= COMPARE_MIN_N && rawN <= COMPARE_MAX_N ? rawN : undefined;
  return {
    dungeon: num(p.get('dungeon')),
    className: p.get('class') ?? undefined,
    specName: p.get('spec') ?? undefined,
    metric: metric === 'dps' || metric === 'hps' ? metric : undefined,
    n,
    pin: p.get('pin') ?? undefined,
  };
}

export function compareRoutePath(r: CompareRoute): string {
  const p = new URLSearchParams();
  if (r.dungeon != null) p.set('dungeon', String(r.dungeon));
  if (r.className) p.set('class', r.className);
  if (r.specName) p.set('spec', r.specName);
  if (r.metric) p.set('metric', r.metric);
  if (r.n != null) p.set('n', String(r.n));
  if (r.pin) p.set('pin', r.pin);
  const qs = p.toString();
  return `/compare${qs ? `?${qs}` : ''}`;
}

/** The canonical path for a route (the inverse of {@link parseAppPath}). */
export function routePath(r: AppRoute): string {
  if (r.view === 'player' && r.actorId != null) return `/${r.code}/player/${r.actorId}`;
  if (r.view === 'encounter' && r.encounterID != null) {
    const diff = r.difficulty != null ? `/${difficultySlug(r.difficulty)}` : '';
    const base = `/${r.code}/encounter/${r.encounterID}${diff}`;
    if (r.section === 'deaths') {
      const player = r.actorId == null ? '' : `/player/${r.actorId}`;
      return `${base}/deaths${player}${r.deathKey ? `/death/${r.deathKey}` : ''}`;
    }
    if (r.section === 'damage') {
      const lens = r.actorId != null ? `/player/${r.actorId}` : r.pullId != null ? `/pull/${r.pullId}` : '';
      const abilities = r.abilityIds ? `/abilities/${canonicalAbilities(r.abilityIds).join(',') || 'none'}` : '';
      return `${base}/damage${lens}${abilities}`;
    }
    if (r.pullId != null) return `${base}/pull/${r.pullId}`;
    if (r.actorId != null) return `${base}/player/${r.actorId}`;
    return base;
  }
  return `/${r.code}`;
}
