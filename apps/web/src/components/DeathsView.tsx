import { useEffect, useLayoutEffect, useMemo, useRef, useState, type MutableRefObject } from 'react';
import type { DeathReport } from '@raid/core';
import { SpellIcon } from './SpellIcon.js';
import { AbilitySelect, type AbilitySource } from './AbilitySelect.js';
import { FilterSlot } from './FilterSlot.js';
import { classColor, playerIconSlug } from '../wow.js';
import { fmtAmount, mmssTenths } from '../format.js';
import { PREVENTABILITY_META } from './DeathDrawer.js';
import { ICON } from '../tokens.js';
import './DeathsView.css';

interface Props {
  deaths: DeathReport[] | null;
  loading: boolean;
  error: string | null;
  totalDeaths?: number;
  latestPullId?: number;
  onRetry?: () => void;
  playerFilter: number | null;
  selectedDeathKey: string | null;
  onSelectDeath: (d: DeathReport) => void;
  /** Survives a remount within one encounter, e.g. Compare damage and browser Back. */
  memory?: MutableRefObject<DeathsViewMemory | null>;
}

const PAGE_SIZE = 50;
const scopes = { all: 'All', no_fault: 'No-fault', exclude_no_fault: 'Hide no-fault' };
type View = 'Deaths' | 'Latest pull' | 'Repeats';

/** List context, restored only for the same player filter. */
export interface DeathsViewMemory {
  playerFilter: number | null;
  abilities: number[];
  scope: keyof typeof scopes;
  cutoff: number | null;
  view: View;
  page: number;
  expanded: string | null;
}

interface Pattern {
  key: string;
  pulls: Set<number>;
  firstDeaths: number;
}

interface Row {
  death: DeathReport;
  order: number;
  pattern?: Pattern;
  spell: string;
}

// Compute both measures before filtering. A resurrection adds a death to this pull's
// order but cannot make a player/spell pair count as a repeat on its own.
function indexDeaths(deaths: DeathReport[]): Row[] {
  const patterns = new Map<string, Pattern>();
  const orders = new Map<number, number>();
  // Some reports have multiple spell IDs named Starsplinter, for example.
  const spells = new Map<string, Set<number>>();
  for (const { killingBlow: kb } of deaths) {
    if (!kb) continue;
    const ids = spells.get(kb.abilityName) ?? new Set<number>();
    spells.set(kb.abilityName, ids.add(kb.abilityId));
  }
  return [...deaths].sort((a, b) => b.pullNumber - a.pullNumber || a.offsetMs - b.offsetMs).map((death) => {
    const order = (orders.get(death.pullId) ?? 0) + 1;
    orders.set(death.pullId, order);
    if (!death.killingBlow) return { death, order, spell: 'Unknown' };

    const { abilityId, abilityName } = death.killingBlow;
    const spell = spells.get(abilityName)!.size > 1 ? `${abilityName} #${abilityId}` : abilityName;
    const key = `${death.actorId}:${abilityId}`;
    const pattern = patterns.get(key) ?? { key, pulls: new Set<number>(), firstDeaths: 0 };
    pattern.pulls.add(death.pullId);
    if (order === 1) pattern.firstDeaths++;
    patterns.set(key, pattern);
    return { death, order, pattern, spell };
  });
}

function Player({ death }: { death: DeathReport }) {
  return (
    <span className="dr-who" style={{ color: classColor(death.class) }}>
      <span aria-hidden><SpellIcon slug={playerIconSlug(death.class, death.spec)} size={ICON.xs} title={death.class} fallbackColor={classColor(death.class)} /></span>
      <span className="dr-text">{death.name}</span>
    </span>
  );
}

function KillingBlow({ row, noFault = row.death.preventability === 'no_fault' }: { row: Row; noFault?: boolean }) {
  const { death, spell } = row;
  const kb = death.killingBlow;
  const note = noFault && death.signals.find((s) => s.code === 'no_fault');
  return (
    <span className="dr-kb">
      {kb && <span aria-hidden><SpellIcon slug={kb.icon} size={ICON.sm} title={kb.abilityName} /></span>}
      <span className="dr-text" title={spell}>{spell}</span>
      {noFault && (
        <span className="prev-nofault" title={note ? note.detail : PREVENTABILITY_META.no_fault.hint}>No-fault</span>
      )}
    </span>
  );
}

function DeathColumns({ repeat = false }: { repeat?: boolean }) {
  return (
    <div className="dr-grid dr-head" aria-hidden>
      <span className="dr-pull">Pull</span><span className="dr-order">Order</span>
      <span className="dr-time">Time</span><span className="dr-phase">Phase</span>
      {!repeat && <><span className="dr-who">Player</span><span className="dr-kb">Killing blow</span></>}
      <span className="dr-source">Source</span><span className="dr-hit">Hit</span>
      <span className="dr-overkill">Overkill</span>
      {!repeat && <span className="dr-pulls" title="Pulls where this ability killed this player">Pulls</span>}
    </div>
  );
}

function DeathRow({ row, selected, onSelect, repeat }: {
  row: Row; selected: boolean; onSelect: Props['onSelectDeath']; repeat: boolean;
}) {
  const { death, order, pattern } = row;
  const kb = death.killingBlow;
  const count = pattern?.pulls.size;
  const time = mmssTenths(death.offsetMs);
  const amount = (n: number) => repeat ? n.toLocaleString('en-US') : fmtAmount(n);
  const evidence = [
    `Pull ${death.pullNumber}, death ${order}, ${time}`, death.phase, death.name,
    kb ? row.spell : 'Unknown killing blow', kb?.sourceName,
    kb?.amount != null && `Hit ${kb.amount}`, kb?.overkill != null && `Overkill ${kb.overkill}`,
    death.preventability === 'no_fault' && 'No-fault',
    count && count > 1 && `Same killing blow on ${count} pulls`,
  ];
  return (
    <button
      className="dr-grid death-row"
      data-death-key={death.key}
      aria-label={evidence.filter(Boolean).join(', ')}
      aria-current={selected || undefined}
      onClick={() => onSelect(death)}
    >
      <span className="dr-pull">#{death.pullNumber}</span>
      <span className="dr-order">{order === 1 ? <strong>1st</strong> : order}</span>
      <span className="dr-time">{time}</span>
      <span className="dr-phase">{death.phase ?? '—'}</span>
      {!repeat && <><Player death={death} /><KillingBlow row={row} /></>}
      <span className="dr-source dr-text">{kb?.sourceName ?? '—'}</span>
      <span className="dr-hit">{kb?.amount != null ? amount(kb.amount) : '—'}</span>
      <span className="dr-overkill">{kb?.overkill != null ? <span className="death-num">+{amount(kb.overkill)}</span> : '—'}</span>
      {repeat ? <span className="dr-open" aria-hidden>›</span> : <span className="dr-pulls">{count && count > 1 ? count : '—'}</span>}
    </button>
  );
}

export function DeathsView({
  deaths, loading, error, totalDeaths, latestPullId, onRetry, playerFilter, selectedDeathKey, onSelectDeath, memory,
}: Props) {
  const [saved] = useState(() => memory?.current?.playerFilter === playerFilter ? memory.current : null);
  const [abilities, setAbilities] = useState(() => new Set(saved?.abilities));
  const [scope, setScope] = useState(saved?.scope ?? 'all');
  const [cutoff, setCutoff] = useState(saved?.cutoff ?? null);
  const [view, setView] = useState<View>(saved?.view ?? 'Deaths');
  const [page, setPage] = useState(saved?.page ?? 0);
  const [expanded, setExpanded] = useState(saved?.expanded ?? null);
  const top = useRef<HTMLDivElement>(null);
  const list = useRef<HTMLDivElement>(null);
  const head = useRef<HTMLDivElement>(null);
  const toggled = useRef<HTMLElement | null>(null);
  // Restored context waits for the list, then is checked once against the rows that arrived.
  const pending = useRef(saved);
  const kept = useRef<Row[] | null>(null);
  const reveal = useRef<{ page: number; expanded: string | null } | null>(null);
  const shown = useRef(selectedDeathKey);
  const rows = useMemo(() => indexDeaths(deaths ?? []), [deaths]);
  const latestId = latestPullId ?? rows[0]?.death.pullId;

  const { sources, filtered, latest, repeats } = useMemo(() => {
    const byAbility = new Map<number, AbilitySource>();
    const groups = new Map<Pattern, Row[]>();
    const filtered: Row[] = [];
    for (const row of rows) {
      const { death, order, pattern } = row;
      const kb = death.killingBlow;
      const matches = (playerFilter == null || playerFilter === death.actorId) &&
        (cutoff == null || order <= cutoff) &&
        (scope === 'all' || (scope === 'no_fault') === (death.preventability === 'no_fault'));
      // Counts describe all matching deaths, regardless of which breakdown is open.
      // Retain selected spells at zero so a change of scope never hides an active filter.
      if (kb && (matches || abilities.has(kb.abilityId))) {
        const id = kb.abilityId;
        const source = byAbility.get(id) ?? { id, name: row.spell, icon: kb.icon, count: 0 };
        if (matches) source.count++;
        byAbility.set(id, source);
      }
      if (!matches || (abilities.size && !(kb && abilities.has(kb.abilityId)))) continue;
      filtered.push(row);
      if (pattern && pattern.pulls.size > 1) {
        const group = groups.get(pattern) ?? [];
        group.push(row);
        groups.set(pattern, group);
      }
    }
    for (const id of abilities) {
      if (!byAbility.has(id)) byAbility.set(id, { id, name: `#${id}`, count: 0 });
    }
    return {
      sources: [...byAbility.values()].sort((a, b) => b.count - a.count),
      filtered,
      latest: filtered.filter((row) => row.death.pullId === latestId),
      repeats: [...groups.entries()].sort(([a], [b]) => b.pulls.size - a.pulls.size || b.firstDeaths - a.firstDeaths),
    };
  }, [rows, playerFilter, cutoff, scope, abilities, latestId]);

  // Keep the page and expanded row attached to their result set, including roster changes.
  // New rows for the same query (a restore, a live refresh) move the page to wherever the open
  // group or open death now sits instead of resetting it.
  const query = useRef<unknown[] | null>(null);
  useLayoutEffect(() => {
    if (kept.current === filtered) return;
    const next = [playerFilter, cutoff, scope, abilities];
    const restoring = !!pending.current;
    const refresh = restoring || !!query.current?.every((v, i) => v === next[i]);
    if (refresh && !deaths) return;
    query.current = next;
    if (!refresh) {
      setPage(0);
      setExpanded(null);
      top.current?.scrollIntoView?.({ block: 'start' });
      return;
    }
    pending.current = null;
    kept.current = filtered;
    const keys = view === 'Repeats' ? repeats.map(([p]) => p.key)
      : (view === 'Latest pull' ? latest : filtered).map((row) => row.death.key);
    const group = view === 'Repeats' && expanded ? keys.indexOf(expanded) : -1;
    const death = view !== 'Repeats' && selectedDeathKey ? keys.indexOf(selectedDeathKey) : -1;
    const at = Math.max(group, death);
    const to = at >= 0 ? Math.floor(at / PAGE_SIZE) : page * PAGE_SIZE < keys.length ? page : 0;
    const open = group >= 0 ? expanded : null;
    setPage(to);
    setExpanded(open);
    if (restoring) reveal.current = { page: to, expanded: open };
  }, [filtered]);

  // The pager and active filters can wrap. Pin the open group's identity and
  // column labels directly below them for as long as its rows are in view.
  const loaded = !!deaths && !error;
  useLayoutEffect(() => {
    const header = head.current;
    const clicked = toggled.current;
    toggled.current = null;
    const heading = clicked ?? list.current?.querySelector<HTMLElement>('.repeat-details > .repeat-heading');
    const group = heading?.parentElement;
    if (!header || !heading || !group) return;
    const measure = () => {
      list.current?.style.setProperty('--deaths-head-h', `${header.offsetHeight}px`);
      group.style.setProperty('--repeat-head-h', `${heading.offsetHeight}px`);
    };
    measure();
    if (clicked) {
      // Use the group's natural position. Its sticky button might already be
      // visible even if closing the previous group moved the first pull offscreen.
      const above = group.getBoundingClientRect().top < header.getBoundingClientRect().bottom;
      group.scrollIntoView?.({ block: above ? 'start' : 'nearest' });
    }
    if (!expanded) return;
    const observer = new ResizeObserver(measure);
    observer.observe(header);
    observer.observe(heading);
    return () => observer.disconnect();
  }, [expanded, page, loaded]);

  const rowFor = (key: string | null) => key == null ? undefined
    : [...list.current?.querySelectorAll<HTMLElement>('[data-death-key]') ?? []].find((el) => el.dataset.deathKey === key);

  // After a restore, bring back the reopened death, else the open group, below the sticky header.
  useLayoutEffect(() => {
    const target = reveal.current;
    if (!target || target.page !== page || target.expanded !== expanded) return;
    reveal.current = null;
    const header = head.current;
    if (header) list.current?.style.setProperty('--deaths-head-h', `${header.offsetHeight}px`);
    const el = rowFor(selectedDeathKey) ?? list.current?.querySelector('.repeat-details') ?? top.current;
    el?.scrollIntoView?.({ block: 'start' });
  });

  // Closing a drawer that history reopened leaves focus on the page body: return it to the row.
  // Runs after the drawer's own cleanup, so a drawer or sheet that kept focus keeps it.
  useEffect(() => {
    const closed = shown.current;
    shown.current = selectedDeathKey;
    if (!closed || selectedDeathKey) return;
    const active = document.activeElement;
    if (active && active !== document.body && active.isConnected) return;
    const row = rowFor(closed);
    if (!row) return;
    row.focus({ preventScroll: true });
    row.scrollIntoView?.({ block: 'nearest' });
  }, [selectedDeathKey]);

  useEffect(() => {
    if (memory) memory.current = { playerFilter, abilities: [...abilities], scope, cutoff, view, page, expanded };
  }, [memory, playerFilter, abilities, scope, cutoff, view, page, expanded]);

  if (error) {
    return (
      <div role="alert" className="banner error">
        {error}
        {onRetry && <button className="banner-action" disabled={loading} onClick={onRetry}>Retry</button>}
      </div>
    );
  }
  if (!deaths) return <div role="status" className="banner">Loading deaths…</div>;

  const views = { Deaths: filtered.length, 'Latest pull': latest.length, Repeats: repeats.length };
  const pages = Math.ceil(views[view] / PAGE_SIZE);
  const start = page * PAGE_SIZE;
  const selectedSources = sources.filter((s) => abilities.has(s.id));
  const active = [
    selectedSources.length > 2 ? `${selectedSources.length} abilities` : selectedSources.map((s) => s.name).join(', '),
    cutoff && `First ${cutoff} per pull`,
    scope !== 'all' && scopes[scope],
  ].filter(Boolean).join(' / ');

  function goTo(next: number) {
    setPage(next);
    setExpanded(null);
    top.current?.scrollIntoView?.({ block: 'start' });
  }

  function renderRow(row: Row) {
    return <DeathRow key={row.death.key} row={row} repeat={view === 'Repeats'}
      selected={selectedDeathKey === row.death.key} onSelect={onSelectDeath} />;
  }

  return (
    <div className="deaths-view" ref={top}>
      {totalDeaths != null && totalDeaths > deaths.length && (
        <div role="alert" className="banner error">
          {totalDeaths - deaths.length} {totalDeaths - deaths.length === 1 ? 'death' : 'deaths'} missing.
          {onRetry && <button className="banner-action" onClick={onRetry}>Retry</button>}
        </div>
      )}
      <FilterSlot label="Death view options">
        <div className="deaths-filters">
          <div className="picker">
            Killed by
            <AbilitySelect value={abilities} sources={sources} onChange={setAbilities} />
          </div>
          <div className="picker">
            First deaths per pull
            <div className="deaths-stepper">
              <button aria-label="Decrease cutoff" disabled={!cutoff} onClick={() => setCutoff(cutoff && cutoff > 1 ? cutoff - 1 : null)}>−</button>
              <input
                type="number" min={1} placeholder="All"
                aria-label="Per pull, hide deaths after the Nth by time"
                value={cutoff ?? ''}
                onChange={(e) => {
                  const n = Math.floor(e.target.valueAsNumber);
                  setCutoff(n >= 1 ? n : null);
                }}
              />
              <button aria-label="Increase cutoff" onClick={() => setCutoff((cutoff ?? 0) + 1)}>+</button>
            </div>
          </div>
          <div className="seg">
            {(Object.keys(scopes) as (keyof typeof scopes)[]).map((key) => (
              <button key={key} className={scope === key ? 'is-active' : ''} aria-pressed={scope === key}
                title={key === 'no_fault' ? PREVENTABILITY_META.no_fault.hint : undefined}
                onClick={() => setScope(key)}>{scopes[key]}</button>
            ))}
          </div>
        </div>
      </FilterSlot>
      <div className="deaths-list" ref={list}>
        <div className="deaths-head" ref={head}>
          {active && (
            <div className="deaths-active">
              <span>{active}</span>
              <button onClick={() => { setCutoff(null); setScope('all'); setAbilities(new Set()); }}>Clear filters</button>
            </div>
          )}
          <div className="deaths-toolbar">
            <div className="seg">
              {(Object.keys(views) as View[]).map((name) => (
                <button key={name} className={view === name ? 'is-active' : ''} aria-pressed={view === name}
                  onClick={() => { setView(name); goTo(0); }}>
                  {name}{name !== 'Latest pull' && <> <span>{views[name]}</span></>}
                </button>
              ))}
            </div>
            {pages > 1 && (
              <nav aria-label="Death pages" className="deaths-pages">
                <button aria-label="Previous page" disabled={!page} onClick={() => goTo(page - 1)}>←</button>
                <span aria-live="polite">{page + 1} / {pages}</span>
                <button aria-label="Next page" disabled={page + 1 === pages} onClick={() => goTo(page + 1)}>→</button>
              </nav>
            )}
          </div>
          {views[view] > 0 && (view === 'Repeats' ? (
            <div className="repeat-grid dr-head" aria-hidden>
              <span className="dr-who">Player</span><span className="dr-kb">Killing blow</span>
              <span>Pulls{active && ' overall'}</span><span>First deaths{active && ' overall'}</span>
              <span>{active ? 'Matches' : 'Deaths'}</span>
            </div>
          ) : <DeathColumns />)}
        </div>
        {!views[view] ? (
          <div className="deaths-empty">
            {view === 'Repeats' ? 'No repeated killing blows.' : view === 'Latest pull' ? 'No matching deaths on the latest pull.' : active ? 'No deaths match these filters.' : 'No deaths.'}
          </div>
        ) : view === 'Repeats' ? (
          repeats.slice(start, start + PAGE_SIZE).map(([pattern, matches]) => {
            const open = expanded === pattern.key;
            const example = matches[0]!;
            const noFault = matches.every((row) => row.death.preventability === 'no_fault');
            const label = [
              example.death.name, example.spell, noFault && 'No-fault',
              `${pattern.pulls.size} pulls overall`, `${pattern.firstDeaths} first deaths overall`,
              `${matches.length} matching deaths`,
            ].filter(Boolean).join(', ');
            return (
              <div key={pattern.key} className={open ? 'repeat-group repeat-details' : 'repeat-group'}>
                <div className="repeat-heading">
                  <button className="repeat-grid repeat-row" aria-expanded={open} aria-label={label}
                    onClick={(event) => {
                      toggled.current = event.currentTarget.parentElement;
                      setExpanded(open ? null : pattern.key);
                    }}>
                    <Player death={example.death} />
                    <KillingBlow row={example} noFault={noFault} />
                    <strong>{pattern.pulls.size}</strong><span>{pattern.firstDeaths}</span><span>{matches.length}</span>
                    <span aria-hidden>{open ? '▾' : '▸'}</span>
                  </button>
                  {open && <DeathColumns repeat />}
                </div>
                {open && matches.map(renderRow)}
              </div>
            );
          })
        ) : (view === 'Latest pull' ? latest : filtered).slice(start, start + PAGE_SIZE).map(renderRow)}
      </div>
    </div>
  );
}
