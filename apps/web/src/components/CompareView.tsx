import { useEffect, useMemo, useRef, useState } from 'react';
import type { AbilityDef, CompareBoard, CompareEntry, CompareMetric, CooldownUse, KeystoneResult, KitAbility, LaneKind, MplusSeasonInfo, SegmentMarker } from '@raid/core';
import { characterKey, eligibleKit, kitLanes } from '@raid/core';
import { api, type OwnRun, type OwnRunPlayer } from '../api.js';
import { fmtAmount, mmss, makePin, parsePin, parseReportRef, type CompareRoute, type PinRef } from '../format.js';
import { Timeline, type TimelineBand, type TimelineRow } from './Timeline.js';
import { SpellIcon } from './SpellIcon.js';
import { LANES } from '../categories.js';
import { classColor, keystoneResultColor, keystoneResultLabel, playerIconSlug } from '../wow.js';
import { ICON } from '../tokens.js';

/**
 * Keystone Compare (docs/SPEC-MPLUS-COMPARE.md §6). Step 7: the structure — pickers, discovery,
 * board load, every state. The dense per-run rows are step 8; here the board is summarised.
 *
 * FULLY CONTROLLED: the selection lives in the `route` prop (App owns it and the URL). This view
 * keeps NO copy of it — a copy would drift from back/forward and from a re-click of the nav. Picker
 * changes call `onRoute`, which App applies to both its state and history, re-rendering this view.
 */

interface Props {
  route: CompareRoute;
  onRoute: (route: CompareRoute, mode: 'push' | 'replace') => void;
  /** Drill a board row into the built single-run view (§6): report code, dungeon encounter, fight. */
  onDrillIn?: (code: string, encounterID: number, fightID: number) => void;
}

type Async<T> = { status: 'idle' } | { status: 'loading' } | { status: 'ready'; data: T } | { status: 'error'; error: string };

/** Default board size; a URL `n` overrides within [1, 25]. Sent explicitly so the limiter charge
 *  (candidateCap(n)) matches the board the handler builds. */
const DEFAULT_N = 10;
const MAX_N = 25;
/** Trailing debounce before the expensive board fetch. An aborted board can still spend WCL work
 *  already started, so this is quota protection, not just smoothing. */
const LOAD_DEBOUNCE_MS = 350;

const clampN = (n: number | undefined): number => (n != null && n >= 1 && n <= MAX_N ? Math.trunc(n) : DEFAULT_N);
const errMsg = (e: unknown): string => (e instanceof Error ? e.message : String(e));
/** A caller abort is not a real failure; the guard swallows it. */
const isAbort = (e: unknown): boolean => e instanceof DOMException && e.name === 'AbortError';

export function CompareView({ route, onRoute, onDrillIn }: Props) {
  const [season, setSeason] = useState<Async<MplusSeasonInfo>>({ status: 'idle' });
  const [board, setBoard] = useState<Async<CompareBoard>>({ status: 'idle' });
  // The curated taxonomy: the eligible-kit filter is derived from THIS, not from observed casts, so
  // an unpressed eligible cooldown is still offered (§6). A load FAILURE is surfaced (not swallowed
  // as an empty kit) so it is distinguishable from a legitimately empty kit; the board stays usable.
  const [taxonomy, setTaxonomy] = useState<Async<AbilityDef[]>>({ status: 'idle' });
  const [taxonomyNonce, setTaxonomyNonce] = useState(0);
  // The isolated lane persists across board reloads (a metric/spec change), so "everyone's
  // defensives" survives switching dungeon. Kept here, above the board's mount/unmount.
  const [activeLane, setActiveLane] = useState<LaneKind | null>(null);
  // The pinned own-run row (§6), fetched separately from the server-owned ranked scan and merged in.
  // A FAILURE (the pinned fight no longer matches the dungeon/spec) is surfaced nonfatally so the
  // ranked board still shows and the bad pin can be removed.
  const [pinned, setPinned] = useState<Async<CompareEntry>>({ status: 'idle' });
  // Retry nonces: bumping one re-runs its effect without touching the selection.
  const [seasonNonce, setSeasonNonce] = useState(0);
  const [boardNonce, setBoardNonce] = useState(0);

  // Selection derived from the route prop (single source of truth). No local copy.
  const dungeon = route.dungeon ?? null;
  const className = route.className ?? null;
  const specName = route.specName ?? null;
  const metric: CompareMetric = route.metric ?? 'dps';
  const n = clampN(route.n);
  const complete = dungeon != null && !!className && !!specName;

  // The taxonomy is patch-static; load it once (retryable). A failure shows a nonfatal "filters
  // unavailable" note, so an upstream error is not silently indistinguishable from an empty kit.
  useEffect(() => {
    let live = true;
    setTaxonomy({ status: 'loading' });
    api
      .abilities()
      .then((t) => { if (live) setTaxonomy({ status: 'ready', data: t }); })
      .catch((e) => { if (live) setTaxonomy({ status: 'error', error: errMsg(e) }); });
    return () => { live = false; };
  }, [taxonomyNonce]);

  // Discover the season (retryable).
  useEffect(() => {
    const ac = new AbortController();
    setSeason({ status: 'loading' });
    api
      .mplusSeason(ac.signal)
      .then((data) => setSeason({ status: 'ready', data }))
      .catch((e) => {
        if (!isAbort(e)) setSeason({ status: 'error', error: errMsg(e) });
      });
    return () => ac.abort();
  }, [seasonNonce]);

  const seasonData = season.status === 'ready' ? season.data : null;
  const classes = seasonData?.classes ?? [];
  const specs = useMemo(() => classes.find((c) => c.slug === className)?.specs ?? [], [classes, className]);

  // One monotonic guard for the board. Incrementing it invalidates any in-flight OR pending-debounce
  // load, so a complete → incomplete transition cannot let a late response restore a stale board.
  const seqRef = useRef(0);
  const acRef = useRef<AbortController | null>(null);

  useEffect(() => {
    // Every selection change invalidates the previous load FIRST — before the completeness test —
    // so an incomplete selection actively supersedes a pending complete one.
    const seq = ++seqRef.current;
    acRef.current?.abort();
    acRef.current = null;

    if (!complete) {
      setBoard({ status: 'idle' });
      return;
    }

    setBoard({ status: 'loading' });
    // Debounce the fetch; a rapid picker change cancels this timer before it spends anything.
    const timer = setTimeout(() => {
      const ac = new AbortController();
      acRef.current = ac;
      api
        .mplusCompare({ dungeon: dungeon!, className: className!, specName: specName!, metric, n }, ac.signal)
        .then((data) => {
          if (seq === seqRef.current) setBoard({ status: 'ready', data });
        })
        .catch((e) => {
          if (seq === seqRef.current && !isAbort(e)) setBoard({ status: 'error', error: errMsg(e) });
        });
    }, LOAD_DEBOUNCE_MS);

    return () => {
      clearTimeout(timer);
      acRef.current?.abort();
    };
  }, [dungeon, className, specName, metric, n, boardNonce]);

  // The pinned own-run (§6): fetched separately and merged into the ranked board. It re-validates on
  // a dungeon/class/spec change (the server rejects a pin whose fight is not that dungeon, or whose
  // actor did not play that spec) but NOT on metric (a pinned row carries no rank/amount/metric).
  // Its own monotonic guard, so a stale pin cannot merge into a newer board.
  const pinSeqRef = useRef(0);
  const pinAcRef = useRef<AbortController | null>(null);
  useEffect(() => {
    const seq = ++pinSeqRef.current;
    pinAcRef.current?.abort();
    pinAcRef.current = null;

    const ref = route.pin ? parsePin(route.pin) : null;
    // A pin only resolves against a complete selection — the server validates dungeon + spec.
    if (!ref || !complete) {
      setPinned({ status: 'idle' });
      return;
    }

    setPinned({ status: 'loading' });
    const ac = new AbortController();
    pinAcRef.current = ac;
    api
      .mplusPinnedRun(
        { code: ref.code, fightID: ref.fightID, actorId: ref.actorId, dungeon: dungeon!, className: className!, specName: specName! },
        ac.signal,
      )
      .then((data) => { if (seq === pinSeqRef.current) setPinned({ status: 'ready', data }); })
      .catch((e) => { if (seq === pinSeqRef.current && !isAbort(e)) setPinned({ status: 'error', error: errMsg(e) }); });

    return () => { pinAcRef.current?.abort(); };
  }, [route.pin, dungeon, className, specName, complete]);

  /** Echo a selection change into the route (App updates its state + history). */
  const set = (patch: Partial<CompareRoute>) => onRoute({ ...route, ...patch }, 'replace');

  function pickClass(slug: string) {
    const nextSpecs = classes.find((c) => c.slug === slug)?.specs ?? [];
    // A class change invalidates the spec unless the new class still has it.
    const keepSpec = nextSpecs.some((s) => s.name === specName) ? specName ?? undefined : undefined;
    set({ className: slug || undefined, specName: keepSpec });
  }

  return (
    <div className="compare">
      <header className="compare-head">
        <h1 className="compare-title">Keystone Compare</h1>
        {seasonData && <span className="compare-season">{seasonData.name}</span>}
      </header>

      {season.status === 'loading' && <div className="compare-note">Loading the current season…</div>}
      {season.status === 'error' && (
        <div className="banner error">
          <span>Could not load the M+ season: {season.error}</span>
          <button type="button" className="banner-action" onClick={() => setSeasonNonce((v) => v + 1)}>
            Try again
          </button>
        </div>
      )}

      {seasonData && (
        <div className="compare-pickers" role="group" aria-label="Compare selection">
          <label className="compare-field">
            <span className="compare-label">Dungeon</span>
            <select value={dungeon ?? ''} onChange={(e) => set({ dungeon: e.target.value ? Number(e.target.value) : undefined })}>
              <option value="">Select…</option>
              {seasonData.dungeons.map((d) => (
                <option key={d.encounterID} value={d.encounterID}>{d.name}</option>
              ))}
            </select>
          </label>

          <label className="compare-field">
            <span className="compare-label">Class</span>
            <select value={className ?? ''} onChange={(e) => pickClass(e.target.value)}>
              <option value="">Select…</option>
              {classes.map((c) => (
                <option key={c.slug} value={c.slug}>{c.name}</option>
              ))}
            </select>
          </label>

          <label className="compare-field">
            <span className="compare-label">Spec</span>
            <select value={specName ?? ''} onChange={(e) => set({ specName: e.target.value || undefined })} disabled={!className}>
              <option value="">Select…</option>
              {specs.map((s) => (
                <option key={s.id} value={s.name}>{s.name}</option>
              ))}
            </select>
          </label>

          {/* Metric is data (dps vs hps throughput), so a plain segmented control, not a pill. */}
          <div className="compare-field">
            <span className="compare-label">Rank by</span>
            <div className="compare-metric" role="group" aria-label="Metric">
              {(['dps', 'hps'] as const).map((m) => (
                <button
                  key={m}
                  type="button"
                  className={metric === m ? 'is-active' : ''}
                  aria-pressed={metric === m}
                  onClick={() => set({ metric: m })}
                >
                  {m.toUpperCase()}
                </button>
              ))}
            </div>
          </div>
        </div>
      )}

      {seasonData && !complete && (
        <div className="compare-empty">Pick a dungeon, class, and spec to compare the top parses.</div>
      )}

      {complete && (
        <OwnRunEntry
          dungeon={dungeon!}
          dungeonName={seasonData?.dungeons.find((d) => d.encounterID === dungeon)?.name ?? 'this dungeon'}
          className={className!}
          specName={specName!}
          pinned={pinned.status === 'ready'}
          onPin={(ref) => set({ pin: ref ? makePin(ref) : undefined })}
        />
      )}

      {board.status === 'loading' && <div className="compare-note">Building the board…</div>}
      {board.status === 'error' && (
        <div className="banner error">
          <span>{board.error}</span>
          <button type="button" className="banner-action" onClick={() => setBoardNonce((v) => v + 1)}>
            Try again
          </button>
        </div>
      )}

      {/* Pinned own-run status (nonfatal): the ranked board is unaffected either way. */}
      {pinned.status === 'loading' && board.status === 'ready' && (
        <div className="compare-note">Adding your pinned run…</div>
      )}
      {pinned.status === 'error' && (
        <div className="banner error">
          <span>Pinned run unavailable: {pinned.error}</span>
          <button type="button" className="banner-action" onClick={() => set({ pin: undefined })}>
            Remove
          </button>
        </div>
      )}

      {board.status === 'ready' && (
        <CompareBoardRows
          board={pinned.status === 'ready' ? mergePinnedEntry(board.data, pinned.data) : board.data}
          taxonomy={taxonomy.status === 'ready' ? taxonomy.data : []}
          taxonomyLoading={taxonomy.status === 'idle' || taxonomy.status === 'loading'}
          taxonomyFailed={taxonomy.status === 'error'}
          onRetryTaxonomy={() => setTaxonomyNonce((v) => v + 1)}
          activeLane={activeLane}
          onLane={setActiveLane}
          onDrill={onDrillIn ? (code, fightID) => onDrillIn(code, board.data.dungeon.encounterID, fightID) : undefined}
        />
      )}
    </div>
  );
}

/**
 * The pure row model behind the board (SPEC-MPLUS-COMPARE §6). Extracted from the JSX so the
 * MAPPING is directly testable: order, the result/metric labels, repeat-character disambiguation,
 * and that each row carries the player's own casts/deaths and the run's own segments. Empty-fixture
 * render tests could not protect any of this.
 */
export interface CompareRowModel {
  rowId: string;
  pinned: boolean;
  /** WCL position (display + fallback identity). Absent for a pinned own-run. */
  rank?: number;
  keyLevel: number;
  result: KeystoneResult;
  resultLabel: string;
  resultColor: string;
  metric?: CompareMetric;
  amount?: number;
  name: string;
  cls?: string;
  spec?: string;
  /**
   * Run-start disambiguator for a REPEATED character, when the ranking supplies a start time. Rank
   * is the fallback when timing is unavailable (§6) — so this is undefined for unique characters and
   * for repeats with no startTime, and the row still carries its rank.
   */
  disambig?: string;
  durationMs: number;
  uses: CooldownUse[];
  deaths?: number[];
  segments: SegmentMarker[];
  /** The source run, for drilling into the built single-run view (§6): report code + WCL fight id. */
  code: string;
  fightID: number;
}

/**
 * A local-time run-start stamp for disambiguating a character's repeat attempts. Returns undefined
 * for a value outside JS's date range (the parser only checks `> 0`, so a corrupt WCL field must
 * degrade to rank, not throw a RangeError and destroy a paid board). Rendered in the viewer's local
 * time — no unlabeled UTC.
 */
function runStamp(epochMs: number): string | undefined {
  if (!Number.isFinite(epochMs)) return undefined;
  const d = new Date(epochMs);
  if (Number.isNaN(d.getTime())) return undefined; // out of range -> Invalid Date
  return d.toLocaleString([], { year: 'numeric', month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit' });
}

/**
 * Merge a pinned own-run into the ranked board. The pin sorts to the top (compareRowModels handles
 * that via `pinned`); dedupe is on rowId so a run that is BOTH pinned and ranked shows once, as the
 * pinned row — the user's explicit choice, which also carries the top-of-board accent.
 */
export function mergePinnedEntry(board: CompareBoard, entry: CompareEntry): CompareBoard {
  const rest = board.entries.filter((e) => e.rowId !== entry.rowId);
  return { ...board, entries: [entry, ...rest] };
}

/** Stage 1 filter: only the pasted report's runs OF THE SELECTED DUNGEON are pinnable (the board is
 *  one dungeon; the server rejects a cross-dungeon pin anyway). */
export function runsForDungeon(runs: OwnRun[], dungeon: number): OwnRun[] {
  return runs.filter((r) => r.dungeon.encounterID === dungeon);
}

/** Stage 2 highlight: does this fight-scoped player match the board's class + spec? Spec is compared
 *  whitespace-insensitively (the picker's "Beast Mastery" vs a token "BeastMastery"). The server does
 *  the authoritative check; this only decides which candidates are pinnable. */
export function ownRunPlayerMatches(p: OwnRunPlayer, className: string, specName: string): boolean {
  const norm = (s: string) => s.replace(/\s+/g, '');
  return p.class === className && p.spec != null && norm(p.spec) === norm(specName);
}

export function compareRowModels(board: CompareBoard): CompareRowModel[] {
  // Pinned own-runs sort above ranked rows; within each group WCL's order (rank) holds.
  const rankSort = (rank: number | undefined, pinned: boolean) => (pinned ? -1 : rank ?? Number.MAX_SAFE_INTEGER);
  // Which CHARACTERS appear more than once? Keyed on the realm-aware identity (name alone cannot
  // identify a character — cross-realm namesakes exist), and an incomplete identity (missing realm)
  // is not grouped at all, so it falls back to rank. `player.name` carries no realm; the ranking's
  // character does, so repeat detection uses that.
  const keyCount = new Map<string, number>();
  for (const e of board.entries) {
    if (e.source.kind !== 'ranked') continue;
    const key = characterKey(e.source.ranking.character);
    if (key == null) continue; // incomplete identity: cannot be proven a repeat
    keyCount.set(key, (keyCount.get(key) ?? 0) + 1);
  }

  return [...board.entries]
    .map((e) => {
      const r = e.source.kind === 'ranked' ? e.source.ranking : undefined;
      const k = e.run.keystone;
      const key = r ? characterKey(r.character) : null;
      const repeated = key != null && (keyCount.get(key) ?? 0) > 1;
      return {
        rowId: e.rowId,
        pinned: e.source.kind === 'pinned',
        rank: r?.rank,
        keyLevel: k.level,
        result: k.result,
        resultLabel: keystoneResultLabel(k.result, k.bonus),
        resultColor: keystoneResultColor(k.result),
        metric: r?.metric,
        amount: r?.amount,
        name: e.player.name,
        cls: e.player.class,
        spec: e.player.spec,
        disambig: repeated && r?.startTime != null ? runStamp(r.startTime) : undefined,
        durationMs: e.run.durationMs,
        uses: e.player.uses,
        deaths: e.player.deaths,
        segments: e.run.segments,
        code: e.run.code,
        fightID: e.run.fightID,
      } satisfies CompareRowModel;
    })
    .sort((a, b) => rankSort(a.rank, a.pinned) - rankSort(b.rank, b.pinned));
}

/**
 * Keep only casts in the active lane; `null` (All) keeps everything. Deaths and bands are never
 * lane-filtered. Selecting an eligible lane with zero casts yields an EMPTY row — the non-use
 * finding (§6), which is why the lane set is the KIT, not the observed casts.
 *
 * A cast is matched by its EFFECTIVE (kit) lane, not its raw `CooldownUse.lane`: the raw lane comes
 * from the BASE category with no spec/class override (normalize.ts), so e.g. Holy Divine Toll casts
 * carry `offensive` while the kit places the ability in `healer`. `laneByAbility` (canonical
 * abilityId -> kit lane) reconciles them; a cast not in the kit falls back to its raw lane.
 */
export function filterUsesByLane(uses: CooldownUse[], lane: LaneKind | null, laneByAbility: Map<number, LaneKind>): CooldownUse[] {
  if (lane == null) return uses;
  return uses.filter((u) => (laneByAbility.get(u.abilityId) ?? u.lane) === lane);
}

/**
 * A focus selection identifies ONE run's segment (§6 jump semantics). It is a run-scoped
 * (rowId, segId), never a bare window: the rail expands a run to its own pulls, so the focus always
 * traces back to the run it came from, even though the window it produces is applied to every row.
 */
export interface FocusSel {
  rowId: string;
  segId: number;
}

/**
 * Resolve a focus selection to its elapsed window, or null. The window is that run's segment span in
 * run-start-relative ms; the SAME elapsed window is then applied to every row (Timeline's single
 * global focus), so each other row shows whatever it was doing then — not its own equivalent pull.
 * Returns null when the selection no longer matches a segment (e.g. a stale focus after a reload).
 */
export function focusWindowOf(
  models: CompareRowModel[],
  focus: FocusSel | null,
): { startMs: number; endMs: number } | null {
  if (!focus) return null;
  const seg = models.find((m) => m.rowId === focus.rowId)?.segments.find((s) => s.id === focus.segId);
  return seg ? { startMs: seg.startMs, endMs: seg.endMs } : null;
}

/**
 * Label the focused window in ELAPSED time, never by a pull name (§6): the window is one run's
 * elapsed span shown across every row, so "Ick" would misread as "everyone's Ick". "4:10 to 6:02
 * elapsed" cannot.
 */
export function elapsedRangeLabel(win: { startMs: number; endMs: number }): string {
  return `${mmss(win.startMs)} to ${mmss(win.endMs)} elapsed`;
}

const LANE_LABEL: Record<LaneKind, string> = Object.fromEntries(LANES.map((l) => [l.kind, l.label])) as Record<LaneKind, string>;

/**
 * The board: rows = players, one per run, ALIGNED AT RUN START (startMs 0), each with its own
 * per-pull segment bands, that player's casts, and death markers. Reuses the Timeline substrate.
 * A single-select lane filter isolates one category across ALL rows ("everyone's defensives").
 * Exported for a direct render test.
 */
export function CompareBoardRows({
  board,
  taxonomy = [],
  taxonomyLoading = false,
  taxonomyFailed = false,
  onRetryTaxonomy,
  activeLane = null,
  onLane,
  onDrill,
}: {
  board: CompareBoard;
  /** The curated taxonomy; the eligible kit (hence the lane options) is derived from it, not casts. */
  taxonomy?: AbilityDef[];
  /** True while the taxonomy is still loading (distinct from an empty kit): show a pending note. */
  taxonomyLoading?: boolean;
  /** True when the taxonomy load failed (distinct from a legitimately empty kit): show a retry note. */
  taxonomyFailed?: boolean;
  onRetryTaxonomy?: () => void;
  /** Isolated lane, owned by CompareView so it survives a board reload (a metric/spec change). */
  activeLane?: LaneKind | null;
  onLane?: (lane: LaneKind | null) => void;
  /** Drill a row into the built single-run view (§6): the row's report code + WCL fight id. */
  onDrill?: (code: string, fightID: number) => void;
}) {
  const models = useMemo(() => compareRowModels(board), [board]);
  // The eligible KIT for the board's class/spec — the lane filter is derived from this, so an
  // unpressed eligible lane is still offered and isolating it shows empty rows (the finding). Hero
  // spec is unavailable, so hero-tree abilities are included unscoped (heroTree flag -> disclosure).
  const kit = useMemo(() => (taxonomy.length ? eligibleKit(taxonomy, { className: board.class, specName: board.spec }) : []), [taxonomy, board.class, board.spec]);
  const lanes = useMemo(() => kitLanes(kit), [kit]);
  // Canonical abilityId -> EFFECTIVE (override-applied) lane, so a cast is filtered by where the kit
  // places its ability, not by its raw base-category lane.
  const laneByAbility = useMemo(() => new Map(kit.map((k) => [k.abilityId, k.lane])), [kit]);
  const hasHeroTree = kit.some((k) => k.heroTree);
  // A previously-isolated lane not in this kit reads as All (e.g. after switching to another spec).
  const effectiveLane = activeLane != null && lanes.includes(activeLane) ? activeLane : null;
  const laneKit = effectiveLane ? kit.filter((k) => k.lane === effectiveLane) : [];

  // Segment focus (§6 jump semantics): one run's segment sets ONE global elapsed window across every
  // row; the rail (runs -> pulls) is how you pick it without putting a run's pull names on the shared
  // axis. Local to this component: a focus is meaningless against a different board, and a board
  // reload remounts here and clears it. `expanded` is the single open run in the accordion rail.
  const [focus, setFocus] = useState<FocusSel | null>(null);
  const [expanded, setExpanded] = useState<string | null>(null);
  const focusWindow = focusWindowOf(models, focus);
  // Runs that actually have segments to focus (a run with none contributes no rail entry).
  const railRuns = useMemo(() => models.filter((m) => m.segments.length > 0), [models]);

  const rows: TimelineRow[] = models.map((m) => ({
    id: m.rowId,
    labelMain: (
      <span className="row-player">
        <SpellIcon slug={playerIconSlug(m.cls, m.spec)} size={ICON.xs} title={m.cls} fallbackColor={classColor(m.cls)} />
        <span style={{ color: classColor(m.cls) }}>{m.name}</span>
        <span className="compare-result" style={{ color: m.resultColor }} title={m.resultLabel}>
          {m.resultLabel}
        </span>
      </span>
    ),
    labelSub: (
      <span className="compare-row-meta">
        {m.pinned ? 'pinned' : `#${m.rank}`} · +{m.keyLevel}
        {m.amount != null && m.metric ? ` · ${fmtAmount(m.amount)} ${m.metric.toUpperCase()}` : ''}
        {m.disambig ? ` · ${m.disambig}` : ''}
      </span>
    ),
    durationMs: m.durationMs,
    startMs: 0, // run-start aligned
    uses: filterUsesByLane(m.uses, effectiveLane, laneByAbility),
    deaths: m.deaths,
    bands: m.segments.map((s) => ({
      key: s.id,
      name: s.name,
      startMs: s.startMs,
      endMs: s.endMs,
      trash: !s.boss,
      // Only the FOCUSED run's own segment lights up — other rows show the same elapsed window with
      // no active band, so none is mislabeled as this run's pull.
      active: focus?.rowId === m.rowId && focus.segId === s.id,
    } satisfies TimelineBand)),
    accent: m.pinned ? 'var(--accent)' : undefined,
    // Drill into the built single-run view for this run (§6). Back restores the board (App keeps this
    // view mounted), so no refetch.
    onLabelClick: onDrill ? () => onDrill(m.code, m.fightID) : undefined,
    labelTitle: onDrill ? `Open ${m.name}'s run` : undefined,
  }));

  if (rows.length === 0) return <div className="compare-empty">No usable rows. {scanSummary(board)}</div>;

  const maxMs = Math.max(1, ...board.entries.map((e) => e.run.durationMs));
  return (
    <div className="compare-board">
      <p className="compare-caption">
        WCL ranking order (key level, then {board.metric.toUpperCase()}). x = elapsed from each run's
        start, so equal positions are NOT the same pull.
      </p>
      {taxonomyLoading && <p className="compare-filter-note">Loading cooldown filters…</p>}
      {taxonomyFailed && (
        <p className="compare-filter-note">
          Cooldown filters unavailable.{' '}
          <button type="button" className="compare-link" onClick={() => onRetryTaxonomy?.()}>Retry</button>
        </p>
      )}
      {lanes.length > 0 && (
        <div className="compare-lanes" role="group" aria-label="Isolate a cooldown lane">
          <button type="button" className={effectiveLane == null ? 'is-active' : ''} aria-pressed={effectiveLane == null} onClick={() => onLane?.(null)}>
            All
          </button>
          {lanes.map((lane) => (
            <button key={lane} type="button" className={effectiveLane === lane ? 'is-active' : ''} aria-pressed={effectiveLane === lane} onClick={() => onLane?.(lane)}>
              {LANE_LABEL[lane]}
            </button>
          ))}
        </div>
      )}
      {effectiveLane != null && laneKit.length > 0 && (
        // The eligible kit for the isolated lane, so an ability nobody pressed is still visible here
        // (an empty row for it is the finding, not a gap in the data).
        <div className="compare-kit" aria-label={`Eligible ${LANE_LABEL[effectiveLane]} kit`}>
          <span className="compare-kit-label">Eligible {LANE_LABEL[effectiveLane]}:</span>
          {laneKit.map((k) => (
            <span key={k.abilityId} className="compare-kit-ability" title={k.abilityName + (k.heroTree ? ' (hero tree)' : '')}>
              <SpellIcon slug={k.icon} size={ICON.xs} title={k.abilityName} />
            </span>
          ))}
        </div>
      )}
      {hasHeroTree && (
        <p className="compare-hero-note">Hero-tree abilities are shown unscoped (hero spec is unavailable).</p>
      )}
      {railRuns.length > 0 && (
        <div className="compare-focus" aria-label="Focus a segment window">
          <div className="compare-focus-head">
            <span className="compare-focus-title">Focus a segment</span>
            {focusWindow ? (
              // Elapsed-only label (§6): the focused window is one run's span applied across all rows.
              <span className="compare-focus-active">
                {elapsedRangeLabel(focusWindow)}
                <button type="button" className="compare-link" onClick={() => setFocus(null)}>Full run</button>
              </span>
            ) : (
              <span className="compare-focus-hint">a run's pull, shown across all rows at that elapsed time</span>
            )}
          </div>
          <div className="compare-focus-runs">
            {railRuns.map((m) => {
              const open = expanded === m.rowId;
              return (
                <div key={m.rowId} className="compare-focus-run">
                  <button
                    type="button"
                    className="compare-focus-run-toggle"
                    aria-expanded={open}
                    onClick={() => setExpanded(open ? null : m.rowId)}
                  >
                    <span style={{ color: classColor(m.cls) }}>{m.name}</span>
                    <span className="compare-row-meta">
                      {m.pinned ? 'pinned' : `#${m.rank}`} · +{m.keyLevel}{m.disambig ? ` · ${m.disambig}` : ''}
                    </span>
                  </button>
                  {open && (
                    <div className="compare-focus-segs" role="group" aria-label={`${m.name} pulls`}>
                      {m.segments.map((s) => {
                        const active = focus?.rowId === m.rowId && focus.segId === s.id;
                        return (
                          <button
                            key={s.id}
                            type="button"
                            className={`compare-focus-seg${s.boss ? ' is-boss' : ''}${active ? ' is-active' : ''}`}
                            aria-pressed={active}
                            onClick={() => setFocus(active ? null : { rowId: m.rowId, segId: s.id })}
                          >
                            <span className="compare-focus-seg-name">{s.name}</span>
                            <span className="compare-row-meta">{mmss(s.startMs)}–{mmss(s.endMs)}</span>
                          </button>
                        );
                      })}
                    </div>
                  )}
                </div>
              );
            })}
          </div>
        </div>
      )}
      <Timeline
        rows={rows}
        maxMs={maxMs}
        focusWindow={focusWindow}
        onResetFocus={() => setFocus(null)}
        emptyLabel="no tracked casts"
      />
      <p className="compare-scan">{scanSummary(board)}</p>
    </div>
  );
}

function scanSummary(board: CompareBoard): string {
  const { loaded, skipped, rowsScanned, stoppedBy } = board.scan;
  const parts = [`${loaded} loaded`];
  if (skipped.length) parts.push(`${skipped.length} skipped`);
  parts.push(`scanned ${rowsScanned} ranking rows`);
  if (stoppedBy !== 'satisfied') parts.push(`stopped: ${stoppedBy.replace('_', ' ')}`);
  return parts.join(' · ');
}

/**
 * Own-run entry (§3, §6): the two-stage flow that pins YOUR run onto the board. Paste a report (a
 * `#fight=` deep link preselects the run); stage 1 lists that report's runs OF THE SELECTED DUNGEON;
 * stage 2 lists the chosen fight's players with their FIGHT-SCOPED spec, and only the ones matching
 * the board's class+spec are pinnable (the whole group is shown so "no Havoc in this log" reads
 * honestly). Picking a match sets the `pin` route token; the actual fetch/validation/merge is §9b.
 *
 * Exported for a direct render test. This owns only the SELECTION; the pinned row's fetch, failure,
 * and removal live in CompareView (route is the source of truth).
 */
export function OwnRunEntry({
  dungeon,
  dungeonName,
  className,
  specName,
  pinned,
  onPin,
}: {
  dungeon: number;
  dungeonName: string;
  className: string;
  specName: string;
  /** A pin is already active and validated: show the pinned state, not the flow. */
  pinned: boolean;
  onPin: (ref: PinRef | null) => void;
}) {
  const [open, setOpen] = useState(false);
  const [input, setInput] = useState('');
  // The submitted reference (code + optional #fight preselect). Set on submit; drives the fetches.
  const [ref, setRef] = useState<{ code: string; fightID?: number } | null>(null);
  const [runs, setRuns] = useState<Async<OwnRun[]>>({ status: 'idle' });
  const [fightID, setFightID] = useState<number | null>(null);
  const [players, setPlayers] = useState<Async<OwnRunPlayer[]>>({ status: 'idle' });
  // Retry nonce for stage 2: re-selecting the SAME run does not re-run the effect (setFightID with an
  // unchanged value is a no-op), so a failed player fetch needs its own re-trigger.
  const [playersNonce, setPlayersNonce] = useState(0);

  // Stage 1: the report's runs of the selected dungeon. Re-filters if the dungeon changes. The abort
  // signal reaches the server (§9 rework), so superseding/unmounting stops its metadata fetch, not
  // just the render; the `live` flag additionally guards against a resolved-but-stale setState.
  useEffect(() => {
    if (!ref) { setRuns({ status: 'idle' }); return; }
    let live = true;
    const ac = new AbortController();
    setRuns({ status: 'loading' });
    setFightID(null);
    setPlayers({ status: 'idle' });
    api
      .mplusOwnRuns(ref.code, ac.signal)
      .then((all) => {
        if (!live) return;
        const forDungeon = runsForDungeon(all, dungeon);
        setRuns({ status: 'ready', data: forDungeon });
        // #fight= preselection: auto-advance only if that fight is a run of THIS dungeon.
        if (ref.fightID != null && forDungeon.some((r) => r.fightID === ref.fightID)) setFightID(ref.fightID);
      })
      .catch((e) => { if (live && !isAbort(e)) setRuns({ status: 'error', error: errMsg(e) }); });
    return () => { live = false; ac.abort(); };
  }, [ref, dungeon]);

  // Stage 2: the chosen fight's players (fight-scoped class/spec). Same abort propagation; the nonce
  // lets Retry re-fetch the SAME fight.
  useEffect(() => {
    if (!ref || fightID == null) { setPlayers({ status: 'idle' }); return; }
    let live = true;
    const ac = new AbortController();
    setPlayers({ status: 'loading' });
    api
      .mplusOwnRunPlayers(ref.code, fightID, ac.signal)
      .then((data) => { if (live) setPlayers({ status: 'ready', data }); })
      .catch((e) => { if (live && !isAbort(e)) setPlayers({ status: 'error', error: errMsg(e) }); });
    return () => { live = false; ac.abort(); };
  }, [ref, fightID, playersNonce]);

  function reset() {
    setInput('');
    setRef(null);
    setFightID(null);
    setRuns({ status: 'idle' });
    setPlayers({ status: 'idle' });
  }
  function submit(e: React.FormEvent) {
    e.preventDefault();
    const parsed = parseReportRef(input);
    setRef(parsed.code ? parsed : null);
  }
  function pick(p: OwnRunPlayer) {
    if (ref && fightID != null) onPin({ code: ref.code, fightID, actorId: p.actorId });
    reset();
    setOpen(false); // the pinned row now leads the board
  }

  if (pinned) {
    return (
      <div className="own-run own-run--pinned">
        <span>Your run is pinned to the top of the board.</span>
        <button type="button" className="compare-link" onClick={() => onPin(null)}>Remove</button>
      </div>
    );
  }

  if (!open) {
    return (
      <div className="own-run">
        <button type="button" className="own-run-open" onClick={() => setOpen(true)}>Add your own run</button>
      </div>
    );
  }

  return (
    <div className="own-run own-run--flow">
      <form className="own-run-form" onSubmit={submit}>
        <input
          type="text"
          value={input}
          onChange={(e) => setInput(e.target.value)}
          placeholder="Your Warcraft Logs report URL or code"
          aria-label="Report URL or code"
        />
        <button type="submit" disabled={!input.trim()}>Find runs</button>
        <button type="button" className="own-run-cancel" onClick={() => { reset(); setOpen(false); }}>Cancel</button>
      </form>

      {runs.status === 'loading' && <div className="compare-note">Loading runs…</div>}
      {runs.status === 'error' && <div className="banner error"><span>Could not load runs: {runs.error}</span></div>}
      {runs.status === 'ready' && runs.data.length === 0 && (
        <div className="compare-note">No {dungeonName} runs in that log.</div>
      )}
      {runs.status === 'ready' && runs.data.length > 0 && (
        <div className="own-run-list" role="group" aria-label="Runs in this report">
          {runs.data.map((r) => (
            <button
              key={r.fightID}
              type="button"
              className={`own-run-item${fightID === r.fightID ? ' is-active' : ''}`}
              aria-pressed={fightID === r.fightID}
              onClick={() => setFightID(r.fightID)}
            >
              <span className="own-run-item-main">+{r.keyLevel ?? '?'} {r.dungeon.name}</span>
              <span className="compare-row-meta">{mmss(r.durationMs)}{runStamp(r.startTime) ? ` · ${runStamp(r.startTime)}` : ''}</span>
            </button>
          ))}
        </div>
      )}

      {players.status === 'loading' && <div className="compare-note">Loading players…</div>}
      {players.status === 'error' && (
        <div className="banner error">
          <span>Could not load players: {players.error}</span>
          <button type="button" className="banner-action" onClick={() => setPlayersNonce((v) => v + 1)}>
            Try again
          </button>
        </div>
      )}
      {players.status === 'ready' && (
        <div className="own-run-list" role="group" aria-label={`Players in the selected run — pick ${className}/${specName}`}>
          {players.data.length === 0 && <div className="compare-note">No players found for that run.</div>}
          {players.data.map((p) => {
            const match = ownRunPlayerMatches(p, className, specName);
            return (
              <button
                key={p.actorId}
                type="button"
                className={`own-run-item${match ? '' : ' is-disabled'}`}
                disabled={!match}
                onClick={() => pick(p)}
                title={match ? `Pin ${p.name}` : `Played ${p.class ?? '?'}/${p.spec ?? '?'}, not ${className}/${specName}`}
              >
                <span className="own-run-item-main" style={{ color: classColor(p.class) }}>{p.name}</span>
                <span className="compare-row-meta">{p.spec ?? '?'}{match ? '' : ' · not this spec'}</span>
              </button>
            );
          })}
        </div>
      )}
    </div>
  );
}
