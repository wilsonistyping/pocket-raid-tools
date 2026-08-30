import { useEffect, useMemo, useRef, useState } from 'react';
import type { Actor, ItemTooltip, PlayerSummary, ReportMeta } from '@raid/core';
import { api } from '../api.js';
import { classColor, classLabel, playerIconSlug, qualityColor, specLabel } from '../wow.js';
import { SpellIcon } from './SpellIcon.js';
import { useSpellTooltip } from './SpellTooltip.js';
import { TalentTrees } from './TalentTrees.js';
import { ICON } from '../tokens.js';

export interface PlayerSummaryViewProps {
  report: ReportMeta;
  actorId: number;
  /** Hop to another player's summary (the header switcher). */
  onSelectPlayer: (actorId: number) => void;
  /** Breadcrumb back to the overview. */
  onBack: () => void;
}

/** WCL gear-array index → equipment slot label (order verified against live combatantinfo events). */
const SLOT_LABELS = [
  'Head', 'Neck', 'Shoulder', 'Shirt', 'Chest', 'Waist', 'Legs', 'Feet', 'Wrist', 'Hands',
  'Finger', 'Finger', 'Trinket', 'Trinket', 'Back', 'Main Hand', 'Off Hand', 'Tabard',
];

/** name/quality per item id+bonus, module-cached: item identity is immutable within a patch. */
const itemInfoCache = new Map<string, Promise<ItemTooltip | null>>();
function fetchItemInfo(id: number, bonusIds?: number[]): Promise<ItemTooltip | null> {
  const key = `${id}:${bonusIds?.join(':') ?? ''}`;
  let p = itemInfoCache.get(key);
  if (!p) {
    p = api.itemTooltip(id, bonusIds).catch(() => null);
    itemInfoCache.set(key, p);
  }
  return p;
}

/** An item's Wowhead name, fetched + cached ("…" until it lands), colored by rarity (data). */
function ItemName({ id, quality, bonusIds }: { id: number; quality?: number; bonusIds?: number[] }) {
  const [info, setInfo] = useState<{ name: string; quality?: number } | null>(null);
  useEffect(() => {
    let alive = true;
    void fetchItemInfo(id, bonusIds).then((d) => {
      if (alive) setInfo({ name: d?.name ?? `Item ${id}`, quality: d?.quality });
    });
    return () => {
      alive = false;
    };
  }, [id, bonusIds]);
  return (
    <span
      className={`ps-item-name${info ? '' : ' is-loading'}`}
      style={{ color: qualityColor(quality ?? info?.quality) }}
    >
      {info?.name ?? '…'}
    </span>
  );
}

/** A socketed gem: its item icon with the shared item tooltip on hover ("…" fallback badge). */
function GemIcon({
  id,
  anchorProps,
}: {
  id: number;
  anchorProps: ReturnType<typeof useSpellTooltip>['anchorProps'];
}) {
  const [info, setInfo] = useState<ItemTooltip | null>(null);
  useEffect(() => {
    let alive = true;
    void fetchItemInfo(id).then((d) => alive && setInfo(d));
    return () => {
      alive = false;
    };
  }, [id]);
  return (
    <span className="ps-gear-gem" {...anchorProps(id, undefined, { kind: 'item' })}>
      <SpellIcon slug={info?.icon} size={ICON.xs} title={info?.name ?? `Item ${id}`} />
    </span>
  );
}

export function PlayerSummaryView({ report, actorId, onSelectPlayer, onBack }: PlayerSummaryViewProps) {
  const [summary, setSummary] = useState<PlayerSummary | null>(null);
  const [error, setError] = useState<string | null>(null);
  const { anchorProps, pin, tooltip } = useSpellTooltip();

  useEffect(() => {
    let alive = true;
    setSummary(null);
    setError(null);
    api
      .playerSummary(report.code, actorId)
      .then((s) => alive && setSummary(s))
      .catch((e) => alive && setError(e instanceof Error ? e.message : String(e)));
    return () => {
      alive = false;
    };
  }, [report.code, actorId]);

  return (
    <div className="ps">
      <div className="ps-inner">
        <div className="ps-topline">
          <button type="button" className="ps-back" onClick={onBack}>
            ‹ Overview
          </button>
          <PlayerSwitcher report={report} actorId={actorId} onSelectPlayer={onSelectPlayer} />
        </div>

        {error ? (
          <div className="banner error">{error}</div>
        ) : !summary ? (
          <div className="ps-loading">Loading player summary…</div>
        ) : (
          <>
            <header className="ps-head">
              <SpellIcon
                slug={playerIconSlug(summary.class, summary.spec)}
                size={ICON.xxl}
                title={summary.name}
                fallbackColor={classColor(summary.class)}
              />
              <div className="ps-id">
                <div className="ps-name" style={{ color: classColor(summary.class) }}>
                  {summary.name}
                </div>
                <div className="ps-sub">
                  {[
                    summary.role && summary.role[0]!.toUpperCase() + summary.role.slice(1),
                    `${specLabel(summary.spec)} ${classLabel(summary.class)}`.trim(),
                  ]
                    .filter(Boolean)
                    .join(' · ')}
                </div>
              </div>
            </header>

            {summary.loadout?.talents && (
              <TalentsBand talents={summary.loadout.talents} anchorProps={anchorProps} pin={pin} />
            )}

            {summary.loadout && (
              <LoadoutBand loadout={summary.loadout} anchorProps={anchorProps} />
            )}
          </>
        )}
      </div>
      {tooltip}
    </div>
  );
}

/** Header dropdown to hop players without leaving the page (roster ordering, class-colored). */
function PlayerSwitcher({
  report,
  actorId,
  onSelectPlayer,
}: {
  report: ReportMeta;
  actorId: number;
  onSelectPlayer: (id: number) => void;
}) {
  const [open, setOpen] = useState(false);
  const ref = useRef<HTMLDivElement>(null);
  const players = useMemo(
    () =>
      report.actors
        .filter((a): a is Actor => a.type === 'Player' && !!a.subType && a.subType !== 'Unknown')
        .sort((a, b) => (a.subType ?? '').localeCompare(b.subType ?? '') || a.name.localeCompare(b.name)),
    [report],
  );
  const current = players.find((p) => p.id === actorId);

  useEffect(() => {
    if (!open) return;
    const onDoc = (e: MouseEvent) => {
      if (!ref.current?.contains(e.target as Node)) setOpen(false);
    };
    const onKey = (e: KeyboardEvent) => e.key === 'Escape' && setOpen(false);
    document.addEventListener('mousedown', onDoc);
    document.addEventListener('keydown', onKey);
    return () => {
      document.removeEventListener('mousedown', onDoc);
      document.removeEventListener('keydown', onKey);
    };
  }, [open]);

  return (
    <div className="ps-switch" ref={ref}>
      <button
        type="button"
        className={`ps-switch-btn${open ? ' is-open' : ''}`}
        onClick={() => setOpen((o) => !o)}
        title="Switch player"
      >
        {current ? (
          <>
            <SpellIcon slug={playerIconSlug(current.subType, current.spec)} size={ICON.xs} title={current.name} />
            <span style={{ color: classColor(current.subType) }}>{current.name}</span>
          </>
        ) : (
          'Player'
        )}
        <span className="ps-switch-caret">▾</span>
      </button>
      {open && (
        <div className="ps-switch-menu">
          {players.map((p) => (
            <button
              key={p.id}
              type="button"
              className={`ps-switch-item${p.id === actorId ? ' is-current' : ''}`}
              onClick={() => {
                setOpen(false);
                if (p.id !== actorId) onSelectPlayer(p.id);
              }}
            >
              <SpellIcon slug={playerIconSlug(p.subType, p.spec)} size={ICON.xs} title={p.name} />
              <span style={{ color: classColor(p.subType) }}>{p.name}</span>
            </button>
          ))}
        </div>
      )}
    </div>
  );
}

/** §1a: the stats strip + gear table from the latest attended pull's combatantinfo snapshot. */
function LoadoutBand({
  loadout,
  anchorProps,
}: {
  loadout: NonNullable<PlayerSummary['loadout']>;
  anchorProps: ReturnType<typeof useSpellTooltip>['anchorProps'];
}) {
  const s = loadout.stats;
  const stats: Array<[string, number]> = [
    [s.primaryLabel, s.primary],
    ['Stamina', s.stamina],
    ['Crit', s.crit],
    ['Haste', s.haste],
    ['Mastery', s.mastery],
    ['Versatility', s.versatility],
    ['Avoidance', s.avoidance],
    ['Leech', s.leech],
    ['Speed', s.speed],
  ];
  return (
    <section className="ps-band">
      <header className="ps-band-head">
        <span className="ps-band-title">Loadout</span>
        <span className="ps-band-meta">
          Item Level {loadout.avgItemLevel} · Snapshot Pull {loadout.pullNumber}
        </span>
      </header>
      <div className="ps-stats">
        {stats.map(([label, value]) => (
          <span key={label} className="ps-stat">
            <span className="ps-stat-label">{label}</span>
            <span className="ps-stat-value">{value.toLocaleString()}</span>
          </span>
        ))}
      </div>
      <table className="ps-gear">
        <tbody>
          {loadout.gear
            .filter((g) => g.slot !== 3 && g.slot !== 17) // shirt/tabard: no analytical value
            .map((g) => (
              <tr key={g.slot}>
                <td className="ps-gear-ilvl">{g.itemLevel > 1 ? g.itemLevel : ''}</td>
                <td className="ps-gear-slot">{SLOT_LABELS[g.slot] ?? `Slot ${g.slot}`}</td>
                <td
                  className="ps-gear-item"
                  {...anchorProps(g.id, undefined, { kind: 'item', bonus: g.bonusIds })}
                >
                  <SpellIcon slug={g.icon} size={ICON.sm} />
                  <ItemName id={g.id} quality={g.quality} bonusIds={g.bonusIds} />
                </td>
                <td className="ps-gear-extra">
                  {g.gemIds?.map((gemId, i) => (
                    <GemIcon key={`${gemId}-${i}`} id={gemId} anchorProps={anchorProps} />
                  ))}
                  {g.enchantId != null && (
                    <span className="ps-gear-ench">{g.enchantName ?? `Enchant ${g.enchantId}`}</span>
                  )}
                </td>
              </tr>
            ))}
        </tbody>
      </table>
    </section>
  );
}

/** The rendered talent trees (class / hero / spec), collapsible since they run tall. */
function TalentsBand({
  talents,
  anchorProps,
  pin,
}: {
  talents: NonNullable<NonNullable<PlayerSummary['loadout']>['talents']>;
  anchorProps: ReturnType<typeof useSpellTooltip>['anchorProps'];
  pin: ReturnType<typeof useSpellTooltip>['pin'];
}) {
  const [collapsed, setCollapsed] = useState(false);
  const [copied, setCopied] = useState(false);
  return (
    <section className="ps-band">
      <header
        className="ps-band-head ps-band-head--toggle"
        onClick={() => setCollapsed((c) => !c)}
        title={collapsed ? 'Expand' : 'Collapse'}
      >
        <span className="ps-band-caret">{collapsed ? '▸' : '▾'}</span>
        <span className="ps-band-title">Talents</span>
        {talents.heroTreeName && <span className="ps-band-meta">{talents.heroTreeName}</span>}
        {talents.exportCode && (
          <button
            type="button"
            className="ps-band-btn"
            title="Copy the in-game talent import string"
            onClick={(e) => {
              e.stopPropagation();
              void navigator.clipboard.writeText(talents.exportCode!);
              setCopied(true);
              window.setTimeout(() => setCopied(false), 1500);
            }}
          >
            {copied ? 'Copied' : 'Export'}
          </button>
        )}
      </header>
      {!collapsed && <TalentTrees talents={talents} anchorProps={anchorProps} pin={pin} />}
    </section>
  );
}
