import { useRef, useState } from 'react';
import type { DamageMechanic } from '@raid/core';
import { fmtAmount } from '../format.js';
import { useLongPress } from '../hooks/useLongPress.js';
import { useBreakpoint, usePointerKind } from '../responsive.js';
import { ICON, COLOR } from '../tokens.js';
import { ContextMenu } from './ContextMenu.js';
import { Sheet } from './Sheet.js';
import { SpellIcon } from './SpellIcon.js';
import { SpellCard, useSpellTooltip } from './SpellTooltip.js';
import type { TimelineRow } from './Timeline.js';
import './DamageMechanicBar.css';

interface Props {
  /** Ranked by WCL's encounter-wide damage total. */
  mechanics: DamageMechanic[];
  selected: Set<number>;
  onToggle: (abilityId: number) => void;
  onSelectOnly: (abilityIds: number[]) => void;
}

export function defaultDamageIds(mechanics: DamageMechanic[]): number[] {
  const marquee = mechanics.filter((m) => m.marquee);
  return (marquee.length ? marquee : mechanics.slice(0, 1)).map((m) => m.abilityId);
}

/** Count rows hit, not marks. A volley, a long DoT and a single hit each affect one pull.
 * Count lethal links separately, since a player can die twice on that pull. */
export function DamageSummary({ mechanics, selected, rows, byPlayer, ready }: Pick<Props, 'mechanics' | 'selected'> & {
  rows: TimelineRow[];
  byPlayer: boolean;
  ready: boolean;
}) {
  const touchLayout = useBreakpoint() !== 'desktop';
  const ability = selected.size === 1 ? mechanics.find((m) => selected.has(m.abilityId)) : undefined;
  const duplicate = ability && mechanics.some((m) => m !== ability && m.name === ability.name);
  let total = 0, hit = 0, lethal = 0;
  for (const row of rows) {
    if (row.id === 'boss') continue;
    total++;
    if (row.uses.length) hit++;
    for (const mark of row.uses) {
      if ('deathOffsetMs' in mark && mark.deathOffsetMs != null) lethal++;
    }
  }
  return (
    <span className="dmg-overview">
      {ability ? (
        <span className="dmg-mechanic">
          <SpellIcon slug={ability.icon} size={ICON.xs} fallbackColor={COLOR.iconFallback} />
          <strong>{ability.name}{duplicate && ` #${ability.abilityId}`}</strong>
        </span>
      ) : touchLayout && (
        <strong>{selected.size > 1 ? `${selected.size} mechanics` : selected.size ? 'Unknown mechanic' : 'No mechanics selected'}</strong>
      )}
      {ready && selected.size > 0 && total > 0 && (
        <span className="dmg-counts">
          <span>{byPlayer ? `Hit on ${hit}/${total} ${total === 1 ? 'pull' : 'pulls'}`
            : `${hit}/${total} ${total === 1 ? 'player' : 'players'} hit`}</span>
          {lethal > 0 && <span className="death-num">{lethal} {lethal === 1 ? 'death' : 'deaths'}</span>}
        </span>
      )}
    </span>
  );
}

const totalLabel = 'WCL damage total across all pulls';
const describeTotal = (m: DamageMechanic) => `${totalLabel} — ${m.total.toLocaleString()}`;

function damageStats(m: DamageMechanic) {
  return (
    <div className="dmg-tip">
      <div className="dmg-tip-amt">{m.name} <span className="dmg-tip-unit">#{m.abilityId}</span></div>
      <div className="dmg-tip-meta">
        <span>{describeTotal(m)}</span>
        {m.victimCount != null && (
          <span>{m.victimCount} {m.victimCount === 1 ? 'player' : 'players'}</span>
        )}
      </div>
    </div>
  );
}

export function DamageMechanicBar({ mechanics, selected, onToggle, onSelectOnly }: Props) {
  const desktop = useBreakpoint() === 'desktop';
  const coarse = usePointerKind() === 'coarse';
  const { anchorProps, pin, tooltip } = useSpellTooltip();
  const [inspect, setInspect] = useState<DamageMechanic | null>(null);
  const [menu, setMenu] = useState<{ id: number; x: number; y: number } | null>(null);
  const [expanded, setExpanded] = useState(true);
  const [search, setSearch] = useState('');
  const root = useRef<HTMLDivElement>(null);
  useLongPress(root, '.dmg-toggle', (el, x, y) => {
    setMenu({ id: Number(el.dataset.abilityId), x, y });
  }, coarse);

  const defaults = defaultDamageIds(mechanics);
  const atDefaults = selected.size === defaults.length && defaults.every((id) => selected.has(id));
  // Resolve duplicate names against the whole encounter, even when searching by spell ID.
  const names = new Map<string, number>();
  for (const m of mechanics) names.set(m.name, (names.get(m.name) ?? 0) + 1);
  const label = (m: DamageMechanic) => names.get(m.name)! > 1 ? `${m.name} #${m.abilityId}` : m.name;
  const query = search.trim().toLowerCase();
  const matches = mechanics.filter((m) =>
    m.name.toLowerCase().includes(query) || `#${m.abilityId}`.includes(query),
  );
  const target = mechanics.find((m) => m.abilityId === menu?.id);
  const title = (
    <>Mechanics <span>{selected.size === mechanics.length ? 'All' : `${selected.size} of ${mechanics.length}`} selected</span></>
  );

  return (
    <div className="dmg-picker" ref={root}>
      <div className="dmg-toolbar">
        {desktop ? (
          <button className="dmg-heading" aria-expanded={expanded} onClick={() => setExpanded(!expanded)}>
            <span aria-hidden>{expanded ? '▾' : '▸'}</span>{title}
          </button>
        ) : (
          <div className="dmg-heading">{title}</div>
        )}
        {!expanded && (
          <span className="dmg-summary">{mechanics.filter((m) => selected.has(m.abilityId)).map(label).join(', ')}</span>
        )}
        <div className="dmg-actions">
          <button disabled={atDefaults} onClick={() => onSelectOnly(defaults)}>Defaults</button>
          <button
            disabled={selected.size === mechanics.length}
            onClick={() => onSelectOnly(mechanics.map((m) => m.abilityId))}
          >
            All
          </button>
          <button disabled={!selected.size} onClick={() => onSelectOnly([])}>None</button>
        </div>
        {expanded && (
          <input
            type="search"
            aria-label="Find a mechanic by name or spell ID"
            placeholder="Name or spell ID"
            value={search}
            onChange={(e) => setSearch(e.target.value)}
          />
        )}
      </div>
      {expanded && (
        <div className="dmg-options" role="group" aria-label={totalLabel}>
          {!matches.length && <div role="status">No matching mechanics</div>}
          {matches.map((m) => {
            const id = m.abilityId;
            const active = selected.has(id);
            const name = label(m);
            const header = damageStats(m);
            return (
              <div
                key={id}
                className={`dmg-option${active ? ' is-selected' : ''}`}
                onContextMenu={(e) => {
                  e.preventDefault();
                  setMenu({ id, x: e.clientX, y: e.clientY });
                }}
              >
                <button
                  className="dmg-inspect"
                  aria-label={`Inspect ${name}`}
                  onClick={(e) => {
                    if (coarse || !desktop) setInspect(m);
                    else pin(id, e.currentTarget, header);
                  }}
                  {...(desktop && anchorProps(id, header))}
                >
                  <SpellIcon slug={m.icon} size={coarse ? ICON.xxl : ICON.lg} fallbackColor={COLOR.iconFallback} />
                </button>
                <button
                  className="dmg-toggle"
                  data-ability-id={id}
                  aria-label={name}
                  aria-pressed={active}
                  onClick={() => onToggle(id)}
                >
                  <span className="dmg-check" aria-hidden>{active && '✓'}</span>
                  <span className="dmg-name">{m.name}{names.get(m.name)! > 1 && <small> #{id}</small>}</span>
                  <span className="dmg-total" title={describeTotal(m)}>
                    {m.total >= 1_000_000_000 ? `${(m.total / 1_000_000_000).toFixed(2)}B` : fmtAmount(m.total)}
                  </span>
                </button>
                <button className="dmg-only" aria-label={`Show only ${name}`} onClick={() => onSelectOnly([id])}>
                  Only
                </button>
              </div>
            );
          })}
        </div>
      )}
      {tooltip}
      {inspect && (
        <Sheet label={label(inspect)} variant="spell" onClose={() => setInspect(null)}>
          <div className="spell-sheet">
            <SpellCard id={inspect.abilityId} header={damageStats(inspect)} />
          </div>
        </Sheet>
      )}
      {menu && target && (
        <ContextMenu
          x={menu.x}
          y={menu.y}
          title={label(target)}
          items={[
            { label: 'Show only', onClick: () => onSelectOnly([menu.id]) },
            { label: selected.has(menu.id) ? 'Hide' : 'Show', onClick: () => onToggle(menu.id) },
          ]}
          onClose={() => setMenu(null)}
        />
      )}
    </div>
  );
}
