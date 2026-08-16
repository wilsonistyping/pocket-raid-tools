import { useMemo, useState } from 'react';
import type { DeathReport } from '@raid/core';
import { SpellIcon } from './SpellIcon.js';
import { AbilitySelect } from './AbilitySelect.js';
import { FilterSlot } from './FilterSlot.js';
import { classColor, playerIconSlug } from '../wow.js';
import { mmss } from '../format.js';
import { PREVENTABILITY_META } from './DeathDrawer.js';
import { ICON } from '../tokens.js';

/** How many rows to render before truncating (with a visible note — no silent cap). */
const MAX_ROWS = 250;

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
  /** actorId, or null for the whole raid. Driven by the roster rail (its "Everyone" entry = null). */
  playerFilter: number | null;
  selectedDeathKey: string | null;
  onSelectDeath: (d: DeathReport) => void;
}

/**
 * The M2 Deaths view: a dense, filterable death list (Consistency-style organization). The player
 * scope is the roster rail (with its "Everyone" entry); the in-card filters — killing-blow source
 * and the no-fault toggle — operate on the already-loaded list tier, so toggles stay well under the
 * <100ms budget and spend no API points.
 *
 * Fault-likelihood verdicts (preventable/partly/unlikely/unknown) are hidden for now (comments.md
 * #47) — only the curated no-fault category surfaces, as a row badge and an exclude filter.
 */
export function DeathsView({
  deaths,
  loading,
  error,
  playerFilter,
  selectedDeathKey,
  onSelectDeath,
}: Props) {
  // Selected killing-blow ability ids; empty = any ability (multi-select).
  const [sourceFilter, setSourceFilter] = useState<Set<number>>(new Set());
  // No-fault scope: show everything, only the curated no-fault deaths, or hide them.
  const [prevFilter, setPrevFilter] = useState<'all' | 'no_fault' | 'exclude_no_fault'>('all');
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

  // Step the cutoff by ±1; stepping below 1 clears it back to "show all" (null).
  const stepCutoff = (delta: number) =>
    setCutoff((c) => {
      const next = (c ?? 0) + delta;
      return next < 1 ? null : next;
    });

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
      if (sourceFilter.size > 0 && !(d.killingBlow && sourceFilter.has(d.killingBlow.abilityId))) return false;
      if (prevFilter === 'no_fault' && d.preventability !== 'no_fault') return false;
      if (prevFilter === 'exclude_no_fault' && d.preventability === 'no_fault') return false;
      return true;
    });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [deaths, playerFilter, sourceFilter, prevFilter, cutoff, ordinalByKey]);

  if (loading && !deaths) return <div className="banner">Loading deaths…</div>;
  if (error) return <div className="banner error">{error}</div>;
  if (!deaths) return <div className="banner">No data.</div>;

  const shown = filtered.slice(0, MAX_ROWS);

  return (
    <>
      {/* Filter slot: this card renders inline on desktop, behind the view-options sheet on touch
          tiers (the opener icon lives in the rail-chip strip on phone — zero rows of chrome). */}
      <FilterSlot label="Death view options">
      <div className="deaths-filters filter-card">
        <div className="picker">
          <span>Killed by</span>
          <AbilitySelect value={sourceFilter} sources={sources} onChange={setSourceFilter} />
        </div>

        <div className="picker">
          <span>Exclude after</span>
          <span className="stepper">
            <input
              className="deaths-cutoff"
              type="number"
              min={1}
              placeholder="—"
              aria-label="Per pull, hide deaths after the Nth by time"
              value={cutoff ?? ''}
              onChange={(e) => {
                const n = Number(e.target.value);
                setCutoff(e.target.value === '' || !Number.isFinite(n) || n < 1 ? null : Math.floor(n));
              }}
            />
            <span className="stepper-btns">
              <button type="button" className="stepper-btn" aria-label="Increase cutoff" onClick={() => stepCutoff(1)}>
                ▴
              </button>
              <button type="button" className="stepper-btn" aria-label="Decrease cutoff" onClick={() => stepCutoff(-1)}>
                ▾
              </button>
            </span>
          </span>
          <span>deaths</span>
        </div>

        <div className="seg deaths-prev-seg">
          <button className={prevFilter === 'all' ? 'is-active' : ''} onClick={() => setPrevFilter('all')}>
            All
          </button>
          <button
            className={prevFilter === 'no_fault' ? 'is-active' : ''}
            onClick={() => setPrevFilter('no_fault')}
            title={PREVENTABILITY_META.no_fault.hint}
          >
            No-fault
          </button>
          <button
            className={prevFilter === 'exclude_no_fault' ? 'is-active' : ''}
            onClick={() => setPrevFilter('exclude_no_fault')}
            title="Hide the curated no-fault deaths"
          >
            Hide no-fault
          </button>
        </div>

        <span className="deaths-count">
          {filtered.length} death{filtered.length === 1 ? '' : 's'}
        </span>
      </div>
      </FilterSlot>

      {shown.length === 0 ? (
        <div className="banner">No deaths match these filters.</div>
      ) : (
        <div className="deaths-list">
          {shown.map((d) => {
            const noFault = d.preventability === 'no_fault';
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
                  <SpellIcon slug={playerIconSlug(d.class, d.spec)} size={ICON.xs} title={d.class} fallbackColor={classColor(d.class)} />
                  <span className="dr-name" style={{ color: classColor(d.class) }}>
                    {d.name}
                  </span>
                </span>
                <span className="dr-phase">{d.phase ?? ''}</span>
                <span className="dr-kb">
                  {d.killingBlow && (
                    <>
                      <SpellIcon slug={d.killingBlow.icon} size={ICON.sm} title={d.killingBlow.abilityName} />
                      <span className="dr-kb-name">{d.killingBlow.abilityName}</span>
                    </>
                  )}
                </span>
                <span className="dr-overkill death-num" title={overkill ? 'overkill' : undefined}>
                  {overkill && `+${overkill}`}
                </span>
                <span
                  className={`dr-prev${noFault ? ` ${PREVENTABILITY_META.no_fault.cls}` : ''}`}
                  title={noFault ? PREVENTABILITY_META.no_fault.hint : undefined}
                >
                  {noFault ? PREVENTABILITY_META.no_fault.label : ''}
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
