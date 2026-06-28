import { useMemo, useState } from 'react';
import type { DeathReport, Preventability } from '@raid/core';
import { SpellIcon } from './SpellIcon.js';
import { classColor, playerIconSlug } from '../wow.js';
import { mmss } from '../format.js';
import type { RosterMember } from './RosterSidebar.js';
import { PREVENTABILITY_META } from './DeathDrawer.js';

/** How many rows to render before truncating (with a visible note — no silent cap). */
const MAX_ROWS = 250;

const PREV_ORDER: Preventability[] = ['likely', 'partly', 'unlikely', 'unknown'];

function fmt(n: number | undefined): string {
  if (n == null || n <= 0) return '';
  if (n >= 1_000_000) return `${(n / 1_000_000).toFixed(1)}M`;
  if (n >= 1_000) return `${Math.round(n / 1_000)}k`;
  return `${Math.round(n)}`;
}

interface Props {
  deaths: DeathReport[] | null;
  loading: boolean;
  error: string | null;
  roster: RosterMember[];
  /** actorId, or null for all players. */
  playerFilter: number | null;
  onPlayerFilter: (id: number | null) => void;
  selectedDeathKey: string | null;
  onSelectDeath: (d: DeathReport) => void;
}

/**
 * The M2 Deaths view: a dense, filterable death list (Consistency-style organization). Filters —
 * player (synced with the roster), killing-blow source, and preventability — all operate on the
 * already-loaded list tier, so toggles stay well under the <100ms budget and spend no API points.
 */
export function DeathsView({
  deaths,
  loading,
  error,
  roster,
  playerFilter,
  onPlayerFilter,
  selectedDeathKey,
  onSelectDeath,
}: Props) {
  const [sourceFilter, setSourceFilter] = useState<number | 'all'>('all');
  const [prevFilter, setPrevFilter] = useState<Preventability | 'all'>('all');
  // Hide each pull's deaths beyond the Nth (by time) — wipe-call trailing deaths are noise.
  const [cutoff, setCutoff] = useState<number | null>(null);

  // Per-pull death ordinal (1-based, by time). The list arrives sorted by pull then offset, so a
  // simple per-pull counter over the full list gives each death its order within its own pull.
  const ordinalByKey = useMemo(() => {
    const m = new Map<string, number>();
    const perPull = new Map<number, number>();
    for (const d of deaths ?? []) {
      const n = (perPull.get(d.pullId) ?? 0) + 1;
      perPull.set(d.pullId, n);
      m.set(d.key, n);
    }
    return m;
  }, [deaths]);

  const withinCutoff = (d: DeathReport) =>
    cutoff == null || (ordinalByKey.get(d.key) ?? 0) <= cutoff;

  // Distinct killing-blow sources present (respecting the player + cutoff scope), for the dropdown.
  const sources = useMemo(() => {
    const map = new Map<number, { id: number; name: string; icon?: string; count: number }>();
    for (const d of deaths ?? []) {
      if (playerFilter != null && d.actorId !== playerFilter) continue;
      if (!withinCutoff(d)) continue;
      const kb = d.killingBlow;
      if (!kb) continue;
      const ex = map.get(kb.abilityId);
      if (ex) ex.count++;
      else map.set(kb.abilityId, { id: kb.abilityId, name: kb.abilityName, icon: kb.icon, count: 1 });
    }
    return [...map.values()].sort((a, b) => b.count - a.count);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [deaths, playerFilter, cutoff, ordinalByKey]);

  const filtered = useMemo(() => {
    return (deaths ?? []).filter((d) => {
      if (playerFilter != null && d.actorId !== playerFilter) return false;
      if (!withinCutoff(d)) return false;
      if (sourceFilter !== 'all' && d.killingBlow?.abilityId !== sourceFilter) return false;
      if (prevFilter !== 'all' && d.preventability !== prevFilter) return false;
      return true;
    });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [deaths, playerFilter, sourceFilter, prevFilter, cutoff, ordinalByKey]);

  const rosterSorted = useMemo(
    () => [...roster].sort((a, b) => a.name.localeCompare(b.name)),
    [roster],
  );

  if (loading && !deaths) return <div className="banner">Loading deaths…</div>;
  if (error) return <div className="banner error">{error}</div>;
  if (!deaths) return <div className="banner">No data.</div>;

  const shown = filtered.slice(0, MAX_ROWS);

  return (
    <>
      <div className="deaths-filters filter-card">
        <label className="picker">
          Player
          <select
            value={playerFilter ?? 'all'}
            onChange={(e) => onPlayerFilter(e.target.value === 'all' ? null : Number(e.target.value))}
          >
            <option value="all">All players</option>
            {rosterSorted.map((m) => (
              <option key={m.actorId} value={m.actorId}>
                {m.name}
              </option>
            ))}
          </select>
        </label>

        <label className="picker">
          Killed by
          <select
            value={sourceFilter}
            onChange={(e) => setSourceFilter(e.target.value === 'all' ? 'all' : Number(e.target.value))}
          >
            <option value="all">Any ability</option>
            {sources.map((s) => (
              <option key={s.id} value={s.id}>
                {s.name} ({s.count})
              </option>
            ))}
          </select>
        </label>

        <label
          className="picker"
          title="Per pull, hide deaths after the Nth (by time) — cuts wipe-call noise. Blank = show all."
        >
          Exclude after
          <input
            className="deaths-cutoff"
            type="number"
            min={1}
            placeholder="—"
            value={cutoff ?? ''}
            onChange={(e) => {
              const n = Number(e.target.value);
              setCutoff(e.target.value === '' || !Number.isFinite(n) || n < 1 ? null : Math.floor(n));
            }}
          />
          deaths
        </label>

        <div className="seg deaths-prev-seg">
          <button className={prevFilter === 'all' ? 'is-active' : ''} onClick={() => setPrevFilter('all')}>
            All
          </button>
          {PREV_ORDER.map((p) => (
            <button
              key={p}
              className={prevFilter === p ? 'is-active' : ''}
              onClick={() => setPrevFilter(p)}
              title={PREVENTABILITY_META[p].hint}
            >
              {PREVENTABILITY_META[p].label}
            </button>
          ))}
        </div>

        <span className="deaths-count">
          {filtered.length} death{filtered.length === 1 ? '' : 's'}
        </span>
      </div>

      {shown.length === 0 ? (
        <div className="banner">No deaths match these filters.</div>
      ) : (
        <div className="deaths-list">
          {shown.map((d) => {
            const prev = PREVENTABILITY_META[d.preventability];
            const overkill = fmt(d.killingBlow?.overkill);
            return (
              <button
                key={d.key}
                className={`death-row${selectedDeathKey === d.key ? ' is-selected' : ''}`}
                onClick={() => onSelectDeath(d)}
              >
                <span className="dr-pull">#{d.pullNumber}</span>
                <span className="dr-time">{mmss(d.offsetMs)}</span>
                <span className="dr-who">
                  <SpellIcon slug={playerIconSlug(d.class, d.spec)} size={16} title={d.class} fallbackColor={classColor(d.class)} />
                  <span className="dr-name" style={{ color: classColor(d.class) }}>
                    {d.name}
                  </span>
                </span>
                <span className="dr-phase">{d.phase ?? ''}</span>
                <span className="dr-kb">
                  {d.killingBlow && (
                    <>
                      <SpellIcon slug={d.killingBlow.icon} size={18} title={d.killingBlow.abilityName} />
                      <span className="dr-kb-name">{d.killingBlow.abilityName}</span>
                    </>
                  )}
                </span>
                <span className="dr-overkill death-num" title={overkill ? 'overkill' : undefined}>
                  {overkill && `+${overkill}`}
                </span>
                <span className={`dr-prev ${prev.cls}`} title={prev.hint}>
                  {prev.label}
                </span>
              </button>
            );
          })}
          {filtered.length > MAX_ROWS && (
            <div className="deaths-truncated">
              Showing {MAX_ROWS} of {filtered.length} — narrow the filters to see the rest.
            </div>
          )}
        </div>
      )}
    </>
  );
}
