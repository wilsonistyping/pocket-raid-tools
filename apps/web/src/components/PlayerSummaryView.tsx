import { useEffect, useMemo, useRef, useState } from 'react';
import type {
  Actor,
  DeathReport,
  ItemTooltip,
  KitUsage,
  PlayerEncounterSummary,
  PlayerSummary,
  ReportMeta,
} from '@raid/core';
import { api } from '../api.js';
import { mmss } from '../format.js';
import { fmtAmount } from '../format.js';
import { classColor, classLabel, difficultyLabel, playerIconSlug, specLabel } from '../wow.js';
import { BossIcon } from './BossIcon.js';
import { SpellIcon } from './SpellIcon.js';
import { useSpellTooltip } from './SpellTooltip.js';
import { DeathDrawer } from './DeathDrawer.js';
import { TalentTrees } from './TalentTrees.js';

export interface PlayerSummaryViewProps {
  report: ReportMeta;
  actorId: number;
  /** Hop to another player's summary (the header switcher). */
  onSelectPlayer: (actorId: number) => void;
  /** Drill into an encounter, optionally preselecting this player in the by-player view. */
  onOpenEncounter: (
    encounterID: number,
    section: 'byPlayer' | 'byPull',
    pullId?: number,
    actorId?: number,
  ) => void;
  /** Breadcrumb back to the overview. */
  onBack: () => void;
}

/** WCL gear-array index → equipment slot label (order verified against live combatantinfo events). */
const SLOT_LABELS = [
  'Head', 'Neck', 'Shoulder', 'Shirt', 'Chest', 'Waist', 'Legs', 'Feet', 'Wrist', 'Hands',
  'Finger', 'Finger', 'Trinket', 'Trinket', 'Back', 'Main Hand', 'Off Hand', 'Tabard',
];

const LANE_LABELS: Record<string, string> = {
  defensive: 'Defensives',
  external: 'Externals',
  raid_dr: 'Raid DR',
  healer: 'Healer CDs',
  offensive: 'Offensive',
  interrupt: 'Interrupts',
  utility: 'Utility',
  custom: 'Custom',
};

const READINESS_TIP =
  'Estimated: casts ÷ possible uses, where possible = 1 + floor((pull − cooldown) / cooldown) ' +
  'per pull. Pulls shorter than the cooldown count only when the ability was cast in them. ' +
  'Ignores charges, cooldown reduction, and forced downtime.';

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

/** An item's Wowhead name, fetched + cached ("…" until it lands). */
function ItemName({ id, bonusIds }: { id: number; bonusIds?: number[] }) {
  const [name, setName] = useState<string | null>(null);
  useEffect(() => {
    let alive = true;
    void fetchItemInfo(id, bonusIds).then((d) => {
      if (alive) setName(d?.name ?? `Item ${id}`);
    });
    return () => {
      alive = false;
    };
  }, [id, bonusIds]);
  return <span className={`ps-item-name${name ? '' : ' is-loading'}`}>{name ?? '…'}</span>;
}

export function PlayerSummaryView({
  report,
  actorId,
  onSelectPlayer,
  onOpenEncounter,
  onBack,
}: PlayerSummaryViewProps) {
  const [summary, setSummary] = useState<PlayerSummary | null>(null);
  const [error, setError] = useState<string | null>(null);
  const { anchorProps, tooltip } = useSpellTooltip();

  // Death drawer (reuses the M2 detail endpoint; cached per key).
  const [deathKey, setDeathKey] = useState<{ encounterID: number; key: string } | null>(null);
  const [deathDetail, setDeathDetail] = useState<DeathReport | null>(null);
  const [deathLoading, setDeathLoading] = useState(false);
  const [deathError, setDeathError] = useState<string | null>(null);
  const deathCache = useRef<Map<string, DeathReport>>(new Map());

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

  useEffect(() => {
    if (!deathKey) {
      setDeathDetail(null);
      setDeathError(null);
      return;
    }
    const cached = deathCache.current.get(deathKey.key);
    if (cached) {
      setDeathDetail(cached);
      return;
    }
    let alive = true;
    setDeathLoading(true);
    setDeathError(null);
    setDeathDetail(null);
    api
      .deathDetail(report.code, deathKey.encounterID, deathKey.key)
      .then((d) => {
        deathCache.current.set(deathKey.key, d);
        if (alive) setDeathDetail(d);
      })
      .catch((e) => alive && setDeathError(e instanceof Error ? e.message : String(e)))
      .finally(() => alive && setDeathLoading(false));
    return () => {
      alive = false;
    };
  }, [deathKey, report.code]);

  const alivePct =
    summary && summary.totals.timeTotalMs > 0
      ? Math.round((summary.totals.timeAliveMs / summary.totals.timeTotalMs) * 100)
      : null;
  const pots = summary
    ? summary.totals.consumables.healthPotions +
      summary.totals.consumables.healthstones +
      summary.totals.consumables.powerPotions +
      summary.totals.consumables.manaPotions
    : 0;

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
                size={42}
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
              <div className="ps-tiles">
                <StatTile label="Pulls" value={`${summary.totals.pullsAttended}/${summary.totals.pullsTotal}`} />
                <StatTile label="Deaths" value={String(summary.totals.deaths)} />
                <StatTile
                  label="No-fault"
                  value={String(summary.totals.noFaultDeaths)}
                  title="Deaths to curated raid-wide wipe mechanics — not blamed on the player's tools"
                />
                <StatTile
                  label="Alive"
                  value={alivePct != null ? `${alivePct}%` : '·'}
                  title="Share of attended pull time survived, until first death per pull"
                />
                <StatTile
                  label="Pots"
                  value={String(pots)}
                  title={consumablesTitle(summary.totals.consumables)}
                />
                {summary.totals.kicks > 0 && (
                  <StatTile label="Kicks" value={String(summary.totals.kicks)} />
                )}
              </div>
            </header>

            {summary.loadout && (
              <LoadoutBand loadout={summary.loadout} anchorProps={anchorProps} />
            )}

            {summary.loadout?.talents && (
              <TalentsBand talents={summary.loadout.talents} anchorProps={anchorProps} />
            )}

            {summary.encounters.map((enc, i) => (
              <EncounterPanel
                key={enc.encounterID}
                enc={enc}
                initiallyOpen={i === 0}
                anchorProps={anchorProps}
                onOpen={() => onOpenEncounter(enc.encounterID, 'byPlayer', undefined, actorId)}
                onDeath={(key) => setDeathKey({ encounterID: enc.encounterID, key })}
              />
            ))}
          </>
        )}
      </div>
      {tooltip}
      {deathKey && (
        <DeathDrawer
          death={deathDetail}
          loading={deathLoading}
          error={deathError}
          onClose={() => setDeathKey(null)}
        />
      )}
    </div>
  );
}

function consumablesTitle(c: PlayerSummary['totals']['consumables']): string {
  const parts = [
    c.healthPotions > 0 ? `${c.healthPotions} health` : null,
    c.healthstones > 0 ? `${c.healthstones} healthstone${c.healthstones === 1 ? '' : 's'}` : null,
    c.powerPotions > 0 ? `${c.powerPotions} power` : null,
    c.manaPotions > 0 ? `${c.manaPotions} mana` : null,
  ].filter(Boolean);
  return parts.length ? parts.join(' · ') : 'No consumables used';
}

function StatTile({ label, value, title }: { label: string; value: string; title?: string }) {
  return (
    <div className="ps-tile" title={title}>
      <div className="ps-tile-value">{value}</div>
      <div className="ps-tile-label">{label}</div>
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
            <SpellIcon slug={playerIconSlug(current.subType, current.spec)} size={16} title={current.name} />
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
              <SpellIcon slug={playerIconSlug(p.subType, p.spec)} size={16} title={p.name} />
              <span style={{ color: classColor(p.subType) }}>{p.name}</span>
            </button>
          ))}
        </div>
      )}
    </div>
  );
}

/** The rendered talent trees (class / hero / spec), collapsible since they run tall. */
function TalentsBand({
  talents,
  anchorProps,
}: {
  talents: NonNullable<NonNullable<PlayerSummary['loadout']>['talents']>;
  anchorProps: ReturnType<typeof useSpellTooltip>['anchorProps'];
}) {
  const [collapsed, setCollapsed] = useState(false);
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
      </header>
      {!collapsed && <TalentTrees talents={talents} anchorProps={anchorProps} />}
    </section>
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
              <tr key={g.slot} {...anchorProps(g.id, undefined, { kind: 'item', bonus: g.bonusIds })}>
                <td className="ps-gear-ilvl">{g.itemLevel > 1 ? g.itemLevel : ''}</td>
                <td className="ps-gear-slot">{SLOT_LABELS[g.slot] ?? `Slot ${g.slot}`}</td>
                <td className="ps-gear-item">
                  <SpellIcon slug={g.icon} size={18} />
                  <ItemName id={g.id} bonusIds={g.bonusIds} />
                </td>
                <td className="ps-gear-extra">
                  {[
                    g.enchantId ? 'ench' : null,
                    g.gemIds?.length ? `${g.gemIds.length} gem${g.gemIds.length === 1 ? '' : 's'}` : null,
                  ]
                    .filter(Boolean)
                    .join(' · ')}
                </td>
              </tr>
            ))}
        </tbody>
      </table>
    </section>
  );
}

function EncounterPanel({
  enc,
  initiallyOpen,
  anchorProps,
  onOpen,
  onDeath,
}: {
  enc: PlayerEncounterSummary;
  initiallyOpen: boolean;
  anchorProps: ReturnType<typeof useSpellTooltip>['anchorProps'];
  onOpen: () => void;
  onDeath: (key: string) => void;
}) {
  const [collapsed, setCollapsed] = useState(!initiallyOpen);
  const [allDamage, setAllDamage] = useState(false);

  const summaryBits = [
    `${enc.pullsAttended}/${enc.pullsTotal} pulls`,
    enc.kills > 0 ? `${enc.kills} ${enc.kills === 1 ? 'kill' : 'kills'}` : null,
    enc.deaths.length > 0 ? `${enc.deaths.length} ${enc.deaths.length === 1 ? 'death' : 'deaths'}` : null,
  ].filter(Boolean);

  const damage = allDamage ? enc.damageTaken : enc.damageTaken.slice(0, 6);

  return (
    <section className="ov-panel ps-enc">
      <header className="ov-panel-head">
        <button className="ov-collapse" onClick={() => setCollapsed((c) => !c)} title={collapsed ? 'Expand' : 'Collapse'}>
          {collapsed ? '▸' : '▾'}
        </button>
        <button className="ov-panel-open" onClick={onOpen} title={`Open ${enc.encounterName} with this player selected`}>
          <BossIcon encounterID={enc.encounterID} name={enc.encounterName} size={30} />
          <span className="ov-boss-name">{enc.encounterName}</span>
          {enc.difficulty != null && <span className="ov-diff">{difficultyLabel(enc.difficulty)}</span>}
          <span className="ov-summary">{summaryBits.join(' · ')}</span>
        </button>
      </header>

      {!collapsed && (
        <div className="ps-enc-body">
          <div className="ps-enc-col">
            <div className="ps-sec-label">Cooldowns</div>
            <KitTable kit={enc.kit} anchorProps={anchorProps} />
          </div>

          <div className="ps-enc-col">
            {enc.deaths.length > 0 && (
              <>
                <div className="ps-sec-label">Deaths</div>
                <table className="ps-deaths">
                  <tbody>
                    {enc.deaths.map((d) => (
                      <tr key={d.deathKey} className="ps-death" onClick={() => onDeath(d.deathKey)}>
                        <td className="ps-death-pull">Pull {d.pullNumber}</td>
                        <td className="ps-death-time">{mmss(d.offsetMs)}</td>
                        <td className="ps-death-blow">
                          {d.killingBlowId != null ? (
                            <span {...anchorProps(d.killingBlowId)}>
                              <SpellIcon slug={d.killingBlowIcon} size={16} title={d.killingBlowName} />
                              <span>{d.killingBlowName}</span>
                            </span>
                          ) : (
                            <span className="ps-dim">—</span>
                          )}
                        </td>
                        <td className="ps-death-verdict">{d.noFault ? 'no fault' : ''}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </>
            )}

            {enc.damageTaken.length > 0 && (
              <>
                <div className="ps-sec-label">Damage taken</div>
                <table className="ps-dmg">
                  <tbody>
                    {damage.map((m) => (
                      <tr key={m.abilityId}>
                        <td className="ps-dmg-name">
                          <span {...anchorProps(m.abilityId)}>
                            <SpellIcon slug={m.icon} size={16} title={m.abilityName} />
                            <span>{m.abilityName}</span>
                          </span>
                        </td>
                        <td className="ps-dmg-total">{fmtAmount(m.total)}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
                {enc.damageTaken.length > 6 && (
                  <button type="button" className="ps-more" onClick={() => setAllDamage((v) => !v)}>
                    {allDamage ? 'Show top 6' : `Show all ${enc.damageTaken.length}`}
                  </button>
                )}
              </>
            )}

            <div className="ps-sec-label">Consumables</div>
            <div className="ps-cons">{consumablesTitle(enc.consumables)}</div>
          </div>
        </div>
      )}
    </section>
  );
}

function KitTable({
  kit,
  anchorProps,
}: {
  kit: KitUsage[];
  anchorProps: ReturnType<typeof useSpellTooltip>['anchorProps'];
}) {
  if (!kit.length) return <div className="ps-dim">No tracked abilities cast.</div>;
  // Rows arrive lane-ordered from the server; emit a lane subhead each time it changes.
  let lastLane: string | null = null;
  return (
    <table className="ps-kit">
      <tbody>
        {kit.map((k) => {
          const laneHead = k.lane !== lastLane ? LANE_LABELS[k.lane] ?? k.lane : null;
          lastLane = k.lane;
          return (
            <FragmentRow key={k.abilityId} laneHead={laneHead} k={k} anchorProps={anchorProps} />
          );
        })}
      </tbody>
    </table>
  );
}

function FragmentRow({
  laneHead,
  k,
  anchorProps,
}: {
  laneHead: string | null;
  k: KitUsage;
  anchorProps: ReturnType<typeof useSpellTooltip>['anchorProps'];
}) {
  return (
    <>
      {laneHead && (
        <tr className="ps-kit-lane">
          <td colSpan={4}>{laneHead}</td>
        </tr>
      )}
      <tr className={k.casts === 0 ? 'is-uncast' : ''}>
        <td className="ps-kit-name">
          <span {...anchorProps(k.abilityId)}>
            <SpellIcon slug={k.icon} size={18} title={k.abilityName} />
            <span>{k.abilityName}</span>
          </span>
        </td>
        <td className="ps-kit-casts">{k.casts}</td>
        <td className="ps-kit-cpp" title="Casts per attended pull">
          {k.casts > 0 ? k.castsPerPull.toFixed(1) : ''}
        </td>
        <td className="ps-kit-ready" title={k.readinessPct != null ? READINESS_TIP : undefined}>
          {k.readinessPct != null ? (
            <>
              <span className="ps-ready-bar">
                <span className="ps-ready-fill" style={{ width: `${Math.round(k.readinessPct * 100)}%` }} />
              </span>
              <span className="ps-ready-pct">{Math.round(k.readinessPct * 100)}%</span>
            </>
          ) : (
            <span className="ps-dim">·</span>
          )}
        </td>
      </tr>
    </>
  );
}
