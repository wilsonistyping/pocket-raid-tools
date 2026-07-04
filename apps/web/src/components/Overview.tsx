import { useMemo, useState } from 'react';
import type { EncounterGroup, Fight, ReportMeta } from '@raid/core';
import { reachedPhaseId, phaseLabel } from '@raid/core';
import { BossIcon } from './BossIcon.js';
import { SpellIcon } from './SpellIcon.js';
import { mmss, wallClock } from '../format.js';
import { bossPctColor, classColor, classOrder, difficultyLabel, LANDING_SPLASH_URL, playerIconSlug } from '../wow.js';

export interface OverviewProps {
  report: ReportMeta;
  /** Drill into an encounter: a boss panel opens the across-pulls view, a pull card opens by-pull. */
  onOpenEncounter: (encounterID: number, section: 'byPlayer' | 'byPull', pullId?: number) => void;
  /** Open a player's report-wide summary page (M4.0). */
  onOpenPlayer: (actorId: number) => void;
  /** Re-pull the report from WCL, bypassing the cache (for a live, in-progress report). */
  onRefresh: () => void;
  /** Whether a refresh is currently in flight (spins the icon, disables the button). */
  refreshing: boolean;
}

/** A pull, decorated with the display facts the overview cards need (computed from the report alone). */
interface PullCard {
  fightId: number;
  encounterID: number;
  pullNumber: number;
  kill: boolean;
  pct: number | null;
  durationMs: number;
  /** Wall-clock start, e.g. "5:52 PM". */
  clock: string;
  /** Phase reached (1-based); 1 when the fight had no mid-fight transitions. */
  phase: number;
}

function toCards(enc: EncounterGroup, reportStart: number): PullCard[] {
  return enc.pulls.map((f: Fight, i) => ({
    fightId: f.id,
    encounterID: enc.encounterID,
    pullNumber: i + 1,
    kill: !!f.kill,
    pct: f.fightPercentage,
    durationMs: f.endTime - f.startTime,
    clock: wallClock(reportStart + f.startTime),
    phase: reachedPhaseId(f),
  }));
}

/**
 * Overview-first report landing (comments.md #18): one collapsible panel per boss, each showing
 * its pulls as state cards — boss-% (color = progress), pull #, duration, wall-clock time, phase.
 * "Overview first, zoom and filter, details on demand": scan all bosses, then click a boss (→ the
 * across-pulls cooldown view) or an individual pull (→ that pull in the by-pull view). Renders
 * entirely from the already-loaded report metadata — no extra network on landing.
 */
export function Overview({ report, onOpenEncounter, onOpenPlayer, onRefresh, refreshing }: OverviewProps) {
  const [collapsed, setCollapsed] = useState<Set<number>>(new Set());
  // Phase grouping is the default lens — wipe depth reads best bucketed by the phase reached.
  const [byPhase, setByPhase] = useState(true);
  // Card order within a panel/group: chronological (default) or longest pull first (comments.md #25).
  const [sortBy, setSortBy] = useState<'time' | 'duration'>('time');

  const totals = useMemo(() => {
    let kills = 0;
    let pulls = 0;
    for (const enc of report.encounters) {
      pulls += enc.pulls.length;
      kills += enc.pulls.filter((p) => p.kill).length;
    }
    return { kills, pulls, bosses: report.encounters.length };
  }, [report]);

  function toggle(encounterID: number) {
    setCollapsed((prev) => {
      const next = new Set(prev);
      next.has(encounterID) ? next.delete(encounterID) : next.add(encounterID);
      return next;
    });
  }

  if (report.encounters.length === 0) {
    return <div className="banner">This report has no boss encounters.</div>;
  }

  return (
    <div
      className="overview"
      style={{ '--landing-splash': `url(${LANDING_SPLASH_URL})` } as React.CSSProperties}
    >
      {/* Centered, width-capped column — the dense card grid is easier to scan than full-bleed
          content on a wide monitor. */}
      <div className="ov-inner">
        <div className="ov-head">
          <a
            className="ov-title"
            href={`https://www.warcraftlogs.com/reports/${report.code}`}
            target="_blank"
            rel="noopener noreferrer"
            title="Open this report on Warcraft Logs"
          >
            {report.title}
          </a>
          <div className="ov-summary-top">
            {totals.bosses} {totals.bosses === 1 ? 'boss' : 'bosses'} · {totals.kills}{' '}
            {totals.kills === 1 ? 'kill' : 'kills'} · {totals.pulls} pulls
          </div>
          <label className="ov-phase-toggle" title="Group each boss's wipes by the phase they reached">
            <input type="checkbox" checked={byPhase} onChange={(e) => setByPhase(e.target.checked)} />
            Separate wipes by phase
          </label>
          <div className="seg ov-sort" title="Order pulls chronologically or longest first">
            <button className={sortBy === 'time' ? 'is-active' : ''} onClick={() => setSortBy('time')}>
              Time
            </button>
            <button
              className={sortBy === 'duration' ? 'is-active' : ''}
              onClick={() => setSortBy('duration')}
            >
              Duration
            </button>
          </div>
          <button
            type="button"
            className="refresh"
            onClick={onRefresh}
            disabled={refreshing}
            title="Re-fetch this report, bypassing the cache (for a live, in-progress report)"
          >
            <span className={refreshing ? 'spin' : ''}>⟳</span> Refresh
          </button>
        </div>

        {report.encounters.map((enc) => (
          <EncounterPanel
            key={enc.encounterID}
            enc={enc}
            cards={toCards(enc, report.startTime)}
            collapsed={collapsed.has(enc.encounterID)}
            byPhase={byPhase}
            sortBy={sortBy}
            onToggle={() => toggle(enc.encounterID)}
            onOpenEncounter={onOpenEncounter}
          />
        ))}

        <PlayersPanel report={report} onOpenPlayer={onOpenPlayer} />
      </div>
    </div>
  );
}

/**
 * The roster as an inline grid of name buttons — each opens that player's report-wide summary
 * page (M4.0). Sorted by class then name (roles aren't in the report meta); collapsed by default
 * so the overview stays boss-first.
 */
function PlayersPanel({ report, onOpenPlayer }: { report: ReportMeta; onOpenPlayer: (id: number) => void }) {
  const [collapsed, setCollapsed] = useState(true);
  const players = useMemo(
    () =>
      report.actors
        .filter((a) => a.type === 'Player' && a.subType && a.subType !== 'Unknown')
        .sort(
          (a, b) =>
            classOrder(a.subType).localeCompare(classOrder(b.subType)) ||
            a.name.localeCompare(b.name),
        ),
    [report],
  );
  if (!players.length) return null;
  return (
    <section className="ov-panel">
      <header className="ov-panel-head">
        <button className="ov-collapse" onClick={() => setCollapsed((c) => !c)} title={collapsed ? 'Expand' : 'Collapse'}>
          {collapsed ? '▸' : '▾'}
        </button>
        <button className="ov-panel-open" onClick={() => setCollapsed((c) => !c)}>
          <span className="ov-boss-name">Players</span>
          <span className="ov-summary">{players.length} raiders</span>
        </button>
      </header>
      {!collapsed && (
        <div className="ov-players">
          {players.map((p) => (
            <button
              key={p.id}
              className="ov-player"
              onClick={() => onOpenPlayer(p.id)}
              title={`${p.name} — player summary`}
            >
              <SpellIcon slug={playerIconSlug(p.subType, p.spec)} size={18} title={p.name} />
              <span style={{ color: classColor(p.subType) }}>{p.name}</span>
            </button>
          ))}
        </div>
      )}
    </section>
  );
}

function EncounterPanel({
  enc,
  cards,
  collapsed,
  byPhase,
  sortBy,
  onToggle,
  onOpenEncounter,
}: {
  enc: EncounterGroup;
  cards: PullCard[];
  collapsed: boolean;
  byPhase: boolean;
  sortBy: 'time' | 'duration';
  onToggle: () => void;
  onOpenEncounter: OverviewProps['onOpenEncounter'];
}) {
  const kills = cards.filter((c) => c.kill).length;
  const wipes = cards.length - kills;
  // Best result: a kill clears it; otherwise the lowest boss-% any pull reached.
  const bestPct = kills > 0 ? 0 : cards.reduce<number | null>((m, c) => {
    if (c.pct == null) return m;
    return m == null ? c.pct : Math.min(m, c.pct);
  }, null);
  // Highest difficulty pulled (re-pulls can mix difficulties).
  const difficulty = enc.pulls.reduce<number | null>((m, p) => Math.max(m ?? 0, p.difficulty ?? 0) || null, null);

  const summary = [
    kills > 0 ? `${kills} ${kills === 1 ? 'Kill' : 'Kills'}` : null,
    wipes > 0 ? `${wipes} ${wipes === 1 ? 'Wipe' : 'Wipes'}` : null,
  ]
    .filter(Boolean)
    .join(', ');
  // Compact form for narrow widths ("1K · 14W"); CSS picks which span renders, so the header row
  // never wraps or bleeds past the panel edge on phone.
  const summaryShort = [kills > 0 ? `${kills}K` : null, wipes > 0 ? `${wipes}W` : null]
    .filter(Boolean)
    .join(' · ');

  return (
    <section className="ov-panel">
      <header className="ov-panel-head">
        <button className="ov-collapse" onClick={onToggle} title={collapsed ? 'Expand' : 'Collapse'}>
          {collapsed ? '▸' : '▾'}
        </button>
        <button
          className="ov-panel-open"
          onClick={() => onOpenEncounter(enc.encounterID, 'byPlayer')}
          title={`Open ${enc.name}`}
        >
          <BossIcon encounterID={enc.encounterID} name={enc.name} size={30} />
          <span className="ov-boss-name">{enc.name}</span>
          {difficulty != null && <span className="ov-diff">{difficultyLabel(difficulty)}</span>}
          <span className="ov-summary" title={summary}>
            <span className="ov-summary-long">{summary}</span>
            <span className="ov-summary-short">{summaryShort}</span>
          </span>
        </button>
        {kills === 0 && bestPct != null && (
          <span className="ov-best" style={{ color: bossPctColor(bestPct, false) }} title="Best pull">
            {bestPct}%
          </span>
        )}
      </header>

      {!collapsed && (
        <PullGrid cards={cards} byPhase={byPhase} sortBy={sortBy} onOpenPull={(pullId) => onOpenEncounter(enc.encounterID, 'byPull', pullId)} />
      )}
    </section>
  );
}

function PullGrid({
  cards,
  byPhase,
  sortBy,
  onOpenPull,
}: {
  cards: PullCard[];
  byPhase: boolean;
  sortBy: 'time' | 'duration';
  onOpenPull: (fightId: number) => void;
}) {
  // Pull numbers stay chronological (assigned in toCards); only the card order changes.
  const ordered =
    sortBy === 'duration' ? [...cards].sort((a, b) => b.durationMs - a.durationMs) : cards;
  const phases = new Set(cards.filter((c) => !c.kill).map((c) => c.phase));
  const grouped = byPhase && phases.size > 1;

  if (!grouped) {
    return (
      <div className="ov-cards">
        {ordered.map((c) => (
          <PullCardEl key={c.fightId} card={c} onOpen={() => onOpenPull(c.fightId)} />
        ))}
      </div>
    );
  }

  // Kills first, then wipes bucketed by the phase they reached (ascending).
  const killCards = ordered.filter((c) => c.kill);
  const wipeGroups = [...phases]
    .sort((a, b) => a - b)
    .map((ph) => ({ ph, items: ordered.filter((c) => !c.kill && c.phase === ph) }));

  return (
    <div className="ov-groups">
      {killCards.length > 0 && (
        <PullGroup label="Kills" items={killCards} kill onOpenPull={onOpenPull} />
      )}
      {wipeGroups.map(({ ph, items }) => (
        <PullGroup
          key={ph}
          label={phaseLabel(items[0]?.encounterID, ph)}
          items={items}
          onOpenPull={onOpenPull}
        />
      ))}
    </div>
  );
}

/** A labeled phase section: a section header (label + count + total time) over its pull cards. */
function PullGroup({
  label,
  items,
  kill = false,
  onOpenPull,
}: {
  label: string;
  items: PullCard[];
  kill?: boolean;
  onOpenPull: (fightId: number) => void;
}) {
  const totalMs = items.reduce((s, c) => s + c.durationMs, 0);
  const noun = kill ? (items.length === 1 ? 'kill' : 'kills') : items.length === 1 ? 'wipe' : 'wipes';
  return (
    <div className="ov-group">
      <div className="ov-group-head">
        <span className="ov-group-name">{label}</span>
        <span className="ov-group-stat">
          {items.length} {noun} · {mmss(totalMs)}
        </span>
      </div>
      <div className="ov-cards">
        {items.map((c) => (
          <PullCardEl key={c.fightId} card={c} onOpen={() => onOpenPull(c.fightId)} />
        ))}
      </div>
    </div>
  );
}

/** Boss-% to ≤2 significant figures so the lead number stays narrow: 70.68 → 71, 9.98 → 10,
 *  2.2 → 2.2, 0.62 → 0.62. The card's title keeps the full-precision value. */
function fmtPct(pct: number): string {
  if (pct >= 10) return String(Math.round(pct));
  return String(Number(pct.toPrecision(2)));
}

function PullCardEl({ card, onOpen }: { card: PullCard; onOpen: () => void }) {
  const color = bossPctColor(card.pct, card.kill);
  // Progress fill: how far into the fight the raid got (kill = full).
  const fill = card.kill ? 100 : card.pct == null ? 0 : Math.max(0, Math.min(100, 100 - card.pct));
  return (
    <button
      className={`ov-card${card.kill ? ' is-kill' : ''}`}
      onClick={onOpen}
      title={`Pull ${card.pullNumber} — ${card.kill ? 'Kill' : card.pct != null ? `Wipe (${card.pct}%)` : 'Wipe'}`}
    >
      {/* WCL-style 2×2: outcome + phase on the left, pull(duration) + clock on the right, over a
          full-width boss-% progress bar. */}
      <span className="ov-card-top">
        <span className="ov-card-left">
          <span className="ov-card-pct" style={{ color }}>
            {card.kill ? (
              <span className="ov-card-check" aria-label="Kill">✓</span>
            ) : card.pct != null ? (
              `${fmtPct(card.pct)}%`
            ) : (
              '—'
            )}
          </span>
          <span className="ov-card-phase">{phaseLabel(card.encounterID, card.phase)}</span>
        </span>
        <span className="ov-card-right">
          <span className="ov-card-id">
            {card.pullNumber} ({mmss(card.durationMs)})
          </span>
          <span className="ov-card-clock">{card.clock}</span>
        </span>
      </span>
      <span className="ov-card-bar">
        <span className="ov-card-bar-fill" style={{ width: `${fill}%`, background: color }} />
      </span>
    </button>
  );
}
