import { useMemo, useState } from 'react';
import type { EncounterGroup, Fight, KeystoneResult, ReportMeta } from '@raid/core';
import { keystoneResult, reachedPhaseId, phaseLabel } from '@raid/core';
import { BossIcon } from './BossIcon.js';
import { SiteFooter } from './SiteFooter.js';
import type { EncounterRef } from '../api.js';
import { healthPct, mmss, pct2sf, wallClock } from '../format.js';
import {
  bossPctColor,
  difficultyLabel,
  keystoneResultColor,
  keystoneResultLabel,
} from '../wow.js';
import { ICON } from '../tokens.js';

export interface OverviewProps {
  report: ReportMeta;
  /** Drill into an encounter: a boss panel opens the across-pulls view, a pull card opens by-pull. */
  onOpenEncounter: (encounter: EncounterRef, section: 'byPlayer' | 'byPull', pullId?: number) => void;
  /** Re-pull the report from WCL, bypassing the cache (for a live, in-progress report). */
  onRefresh: () => void;
  /** Whether a refresh is currently in flight (spins the icon, disables the button). */
  refreshing: boolean;
  /** Footer link to the patch history page. */
  onPatchNotes: () => void;
}

/** A pull, decorated with the display facts the overview cards need (computed from the report alone). */
interface PullCard {
  fightId: number;
  encounterID: number;
  pullNumber: number;
  kill: boolean;
  /** Boss HP % at fight end (the WCL per-pull number) — what the card displays. */
  pct: number | null;
  /** WCL's phase-weighted overall progress remaining — ranks the panel's "best pull". */
  progressPct: number | null;
  durationMs: number;
  /** Wall-clock start, e.g. "5:52 PM". */
  clock: string;
  /** Phase reached (1-based); 1 when the fight had no mid-fight transitions. */
  phase: number;
  /** Keystone identity for a dungeon run card (SPEC-MPLUS); absent on raid pulls. */
  keystone?: { level: number; result: KeystoneResult; bonus?: number };
}

function toCards(enc: EncounterGroup, reportStart: number): PullCard[] {
  return enc.pulls.map((f: Fight, i) => ({
    fightId: f.id,
    encounterID: enc.encounterID,
    pullNumber: i + 1,
    kill: !!f.kill,
    pct: healthPct(f),
    progressPct: f.fightPercentage,
    durationMs: f.endTime - f.startTime,
    clock: wallClock(reportStart + f.startTime),
    phase: reachedPhaseId(f),
    keystone:
      enc.kind === 'dungeon' && f.keystoneLevel != null
        ? {
            level: f.keystoneLevel,
            result: keystoneResult(f) ?? 'depleted',
            bonus: f.keystoneBonus ?? undefined,
          }
        : undefined,
  }));
}

/**
 * Overview-first report landing (comments.md #18): one collapsible panel per boss, each showing
 * its pulls as state cards — boss-% (color = progress), pull #, duration, wall-clock time, phase.
 * "Overview first, zoom and filter, details on demand": scan all bosses, then click a boss (→ the
 * across-pulls cooldown view) or an individual pull (→ that pull in the by-pull view). Renders
 * entirely from the already-loaded report metadata — no extra network on landing.
 */
export function Overview({ report, onOpenEncounter, onRefresh, refreshing, onPatchNotes }: OverviewProps) {
  // Keyed per group (`encounterID:difficulty`): Heroic and Mythic panels of one boss collapse apart.
  const [collapsed, setCollapsed] = useState<Set<string>>(new Set());
  // Phase grouping is the default lens — wipe depth reads best bucketed by the phase reached.
  const [byPhase, setByPhase] = useState(true);
  // Card order within a panel/group: chronological (default) or longest pull first (comments.md #25).
  const [sortBy, setSortBy] = useState<'time' | 'duration'>('time');

  const totals = useMemo(() => {
    let kills = 0;
    let pulls = 0;
    let runs = 0;
    let timed = 0;
    let dungeons = 0;
    // A boss pulled on two difficulties has two panels but is still one boss.
    const bossIds = new Set<number>();
    for (const enc of report.encounters) {
      if (enc.kind === 'dungeon') {
        dungeons++;
        runs += enc.pulls.length;
        timed += enc.pulls.filter((p) => keystoneResult(p) === 'timed').length;
      } else {
        bossIds.add(enc.encounterID);
        pulls += enc.pulls.length;
        kills += enc.pulls.filter((p) => p.kill).length;
      }
    }
    return { kills, pulls, bosses: bossIds.size, dungeons, runs, timed };
  }, [report]);

  function toggle(key: string) {
    setCollapsed((prev) => {
      const next = new Set(prev);
      next.has(key) ? next.delete(key) : next.add(key);
      return next;
    });
  }

  if (report.encounters.length === 0) {
    return <div className="banner">This report has no boss encounters.</div>;
  }

  return (
    <div className="overview">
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
            {[
              totals.bosses > 0
                ? `${totals.bosses} ${totals.bosses === 1 ? 'boss' : 'bosses'} · ${totals.kills} ${totals.kills === 1 ? 'kill' : 'kills'} · ${totals.pulls} pulls`
                : null,
              totals.dungeons > 0
                ? `${totals.dungeons} ${totals.dungeons === 1 ? 'dungeon' : 'dungeons'} · ${totals.runs} ${totals.runs === 1 ? 'run' : 'runs'} · ${totals.timed} timed`
                : null,
            ]
              .filter(Boolean)
              .join(' · ')}
          </div>
        </div>
        <div className="ov-toolbar">
          <button
            type="button"
            className={`ov-phase-toggle${byPhase ? ' is-active' : ''}`}
            aria-pressed={byPhase}
            onClick={() => setByPhase((v) => !v)}
            title="Group each boss's wipes by the phase they reached"
          >
            Wipes by phase
          </button>
          <div className="seg ov-sort" title="Order pulls chronologically or longest first">
            <button className={sortBy === 'time' ? 'is-active' : ''} onClick={() => setSortBy('time')}>
              Date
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

        {report.encounters.map((enc) => {
          const key = `${enc.encounterID}:${enc.difficulty ?? ''}`;
          return (
            <EncounterPanel
              key={key}
              enc={enc}
              zoneName={report.zoneName}
              cards={toCards(enc, report.startTime)}
              collapsed={collapsed.has(key)}
              byPhase={byPhase}
              sortBy={sortBy}
              onToggle={() => toggle(key)}
              onOpenEncounter={onOpenEncounter}
            />
          );
        })}
        <SiteFooter onPatchNotes={onPatchNotes} />
      </div>
    </div>
  );
}

function EncounterPanel({
  enc,
  zoneName,
  cards,
  collapsed,
  byPhase,
  sortBy,
  onToggle,
  onOpenEncounter,
}: {
  enc: EncounterGroup;
  zoneName?: string;
  cards: PullCard[];
  collapsed: boolean;
  byPhase: boolean;
  sortBy: 'time' | 'duration';
  onToggle: () => void;
  onOpenEncounter: OverviewProps['onOpenEncounter'];
}) {
  const dungeon = enc.kind === 'dungeon';
  const kills = cards.filter((c) => c.kill).length;
  const wipes = cards.length - kills;
  // Best result: a kill clears it; otherwise the lowest phase-weighted progress % any pull
  // reached (WCL's "best pull" metric — NOT boss HP, which can reset between phases).
  const bestPct = kills > 0 ? 0 : cards.reduce<number | null>((m, c) => {
    if (c.progressPct == null) return m;
    return m == null ? c.progressPct : Math.min(m, c.progressPct);
  }, null);
  const { difficulty } = enc;
  const ref: EncounterRef = { encounterID: enc.encounterID, difficulty };
  const last = cards.at(-1);

  // Dungeon panels summarize by run result; raid panels by kills/wipes.
  const resultCount = (r: KeystoneResult) => cards.filter((c) => c.keystone?.result === r).length;
  const summary = dungeon
    ? [
        resultCount('timed') > 0 ? `${resultCount('timed')} Timed` : null,
        resultCount('over') > 0 ? `${resultCount('over')} Over timer` : null,
        resultCount('depleted') > 0 ? `${resultCount('depleted')} Depleted` : null,
      ]
        .filter(Boolean)
        .join(', ')
    : [
        kills > 0 ? `${kills} ${kills === 1 ? 'Kill' : 'Kills'}` : null,
        wipes > 0 ? `${wipes} ${wipes === 1 ? 'Wipe' : 'Wipes'}` : null,
      ]
        .filter(Boolean)
        .join(', ');

  return (
    <section className="ov-panel">
      <header className="ov-panel-head">
        <button
          className="ov-panel-open"
          onClick={() => onOpenEncounter(ref, dungeon ? 'byPull' : 'byPlayer')}
          title={`Open ${enc.name}`}
        >
          <BossIcon encounterID={enc.encounterID} name={enc.name} size={ICON.xxl} />
          <span className="ov-boss-name">{enc.name}</span>
          {difficulty != null && <span className="ov-diff">{difficultyLabel(difficulty)}</span>}
        </button>
        {!dungeon && last && (
          <span className="ov-last">
            <span>Last pull</span>
            <span style={{ color: bossPctColor(last.pct, last.kill) }}>
              {last.kill ? 'Kill' : 'Wipe'} {last.pullNumber} ({mmss(last.durationMs)})
              {last.pct != null && !last.kill ? ` · ${pct2sf(last.pct)}%` : ''}
            </span>
            <span>{phaseLabel(last.encounterID, last.phase)}</span>
            <span>{last.clock}</span>
          </span>
        )}
        {!dungeon && zoneName && <span className="ov-zone">{zoneName}</span>}
        <button
          className="ov-collapse"
          onClick={onToggle}
          aria-expanded={!collapsed}
          aria-label={`${collapsed ? 'Expand' : 'Collapse'} ${enc.name}`}
        >
          {collapsed ? 'Show' : 'Hide'} <span aria-hidden="true">{collapsed ? '▸' : '▾'}</span>
        </button>
      </header>

      {!collapsed && (
        <>
          <div className="ov-panel-summary">
            <span className="ov-summary">{summary}</span>
            {!dungeon && kills === 0 && bestPct != null && (
              <span className="ov-best" style={{ color: bossPctColor(bestPct, false) }} title={`Best pull: ${bestPct}% progress remaining`}>
                Best {pct2sf(bestPct)}%
              </span>
            )}
          </div>
          <PullGrid cards={cards} byPhase={byPhase} sortBy={sortBy} onOpenPull={(pullId) => onOpenEncounter(ref, 'byPull', pullId)} />
        </>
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

function PullCardEl({ card, onOpen }: { card: PullCard; onOpen: () => void }) {
  if (card.keystone) return <RunCardEl card={card} keystone={card.keystone} onOpen={onOpen} />;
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
              `${pct2sf(card.pct)}%`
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

/**
 * A keystone run card (SPEC-MPLUS §6): key level + result (color = result, the M+ analog of
 * boss-%), run # (duration), wall clock. The bar reads
 * completion honestly: full for a completed run, empty for a depleted one (no fabricated
 * mid-run progress — par times aren't in the payload).
 */
function RunCardEl({
  card,
  keystone,
  onOpen,
}: {
  card: PullCard;
  keystone: NonNullable<PullCard['keystone']>;
  onOpen: () => void;
}) {
  const color = keystoneResultColor(keystone.result);
  const result = keystoneResultLabel(keystone.result, keystone.bonus);
  return (
    <button
      className={`ov-card${card.kill ? ' is-kill' : ''}`}
      onClick={onOpen}
      title={`Run ${card.pullNumber} · +${keystone.level} ${result} (${mmss(card.durationMs)})`}
    >
      <span className="ov-card-top">
        <span className="ov-card-left">
          <span className="ov-card-pct" style={{ color }}>
            +{keystone.level}
          </span>
        </span>
        <span className="ov-card-right">
          <span className="ov-card-id">
            {card.pullNumber} ({mmss(card.durationMs)})
          </span>
          <span className="ov-card-clock">{card.clock}</span>
        </span>
      </span>
      <span className="ov-card-bar">
        <span className="ov-card-bar-fill" style={{ width: card.kill ? '100%' : '0%', background: color }} />
      </span>
    </button>
  );
}
