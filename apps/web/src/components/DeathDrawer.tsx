import { useEffect } from 'react';
import type { DeathReport, Preventability } from '@raid/core';
import { SpellIcon } from './SpellIcon.js';
import { classColor, classLabel, playerIconSlug, specLabel } from '../wow.js';
import { mmss } from '../format.js';

/** Grayscale severity → shade weighting (no new hues; deaths use --danger via .death-* only). */
export const PREVENTABILITY_META: Record<Preventability, { label: string; cls: string; hint: string }> = {
  likely: { label: 'Preventable', cls: 'prev-likely', hint: 'A personal tool was available and unused.' },
  partly: { label: 'Partly', cls: 'prev-partly', hint: 'Shared responsibility — externals / healing / pacing.' },
  unlikely: { label: 'Unlikely', cls: 'prev-unlikely', hint: 'Little the player could have done.' },
  no_fault: { label: 'No-fault', cls: 'prev-nofault', hint: 'A raid-wide wipe mechanic — who it kills is luck, not the victim.' },
  unknown: { label: 'Unknown', cls: 'prev-unknown', hint: "Can't be assessed (thin taxonomy coverage)." },
};

function fmt(n: number | undefined): string {
  if (n == null) return '—';
  if (n >= 1_000_000) return `${(n / 1_000_000).toFixed(2)}M`;
  if (n >= 1_000) return `${Math.round(n / 1_000)}k`;
  return `${Math.round(n)}`;
}

interface Props {
  death: DeathReport | null;
  loading: boolean;
  error: string | null;
  onClose: () => void;
}

/**
 * The M2 death detail: killing blow, the pre-death damage strip, a survival audit (active /
 * available-but-unused tools), and the explainable preventability signals. Reuses the `.drawer`
 * overlay (DESIGN.md §6 — shadows only on true overlays); wider than the cooldown drawer since
 * this is M2's primary analytical surface.
 */
export function DeathDrawer({ death, loading, error, onClose }: Props) {
  // Refresh Wowhead tooltips for any ability links rendered in the drawer.
  useEffect(() => {
    window.$WowheadPower?.refreshLinks?.();
  }, [death]);

  // Esc to close.
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => e.key === 'Escape' && onClose();
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [onClose]);

  if (!death) return null;
  const kb = death.killingBlow;
  const prev = PREVENTABILITY_META[death.preventability];

  // Pre-death strip geometry: right edge = death; scale to the furthest *shown* hit. We surface
  // only the last few hits by time (comments.md #23), so a fixed 10s axis would imply a quiet
  // stretch that isn't real — let the span fit the hits actually leading into death.
  const maxBefore = Math.max(1, ...death.recentDamage.map((d) => d.msBeforeDeath));
  const stripX = (msBefore: number) => Math.max(0, Math.min(100, (1 - msBefore / maxBefore) * 100));

  return (
    <aside className="drawer death-drawer" role="dialog" aria-label="Death detail">
      <button className="drawer-close" onClick={onClose} aria-label="Close">
        ×
      </button>

      {/* Identity */}
      <div className="dd-identity">
        <SpellIcon slug={playerIconSlug(death.class, death.spec)} size={22} title={death.class} fallbackColor={classColor(death.class)} />
        <div>
          <div className="dd-name" style={{ color: classColor(death.class) }}>
            {death.name}
          </div>
          <div className="dd-sub">
            {[specLabel(death.spec), classLabel(death.class)].filter(Boolean).join(' ')} · Pull {death.pullNumber} · {mmss(death.offsetMs)}
            {death.phase ? ` · ${death.phase}` : ''}
          </div>
        </div>
      </div>

      {/* Preventability rollup (shade-weighted; signals below justify it) */}
      <div className="dd-prev" title={prev.hint}>
        <span className="dd-prev-label">Preventability</span>
        <span className={`dd-prev-val ${prev.cls}`}>{prev.label}</span>
      </div>

      {/* Killing blow */}
      {kb && (
        <section className="dd-section">
          <div className="dd-section-title">Killing blow</div>
          <div className="dd-kb">
            <SpellIcon slug={kb.icon} size={34} title={kb.abilityName} />
            <div className="dd-kb-main">
              <a className="dd-kb-name" href={`https://www.wowhead.com/spell=${kb.abilityId}`} data-wowhead={`spell=${kb.abilityId}`} target="_blank" rel="noreferrer">
                {kb.abilityName}
              </a>
              {kb.sourceName && <div className="dd-kb-src">from {kb.sourceName}</div>}
            </div>
            <div className="dd-kb-nums">
              <div>
                <span className="dd-num death-num">{fmt(kb.amount)}</span>
                <span className="dd-num-label">hit</span>
              </div>
              {kb.overkill != null && kb.overkill > 0 && (
                <div>
                  <span className="dd-num death-num">{fmt(kb.overkill)}</span>
                  <span className="dd-num-label">overkill</span>
                </div>
              )}
            </div>
          </div>
        </section>
      )}

      {/* Pre-death damage strip */}
      <section className="dd-section">
        <div className="dd-section-title">
          Pre-death damage
          {loading
            ? ' · loading…'
            : death.recentDamage.length
              ? ` · last ${death.recentDamage.length} hit${death.recentDamage.length === 1 ? '' : 's'}`
              : ''}
        </div>
        {death.recentDamage.length === 0 ? (
          <div className="dd-empty">{loading ? '…' : 'No damage events recorded.'}</div>
        ) : (
          <div className="dd-strip">
            {death.recentDamage.map((d, i) => {
              const isKb = kb && d.abilityId === kb.abilityId && i === death.recentDamage.length - 1;
              return (
                <span key={i} className={`dd-hit${isKb ? ' is-kb' : ''}`} style={{ left: `${stripX(d.msBeforeDeath)}%` }}>
                  <SpellIcon slug={d.icon} size={18} title={d.abilityName} />
                  <span className="dd-hit-tip" role="tooltip">
                    <b>{d.abilityName}</b>
                    {d.sourceName ? ` · ${d.sourceName}` : ''}
                    <br />
                    {fmt(d.amount)}
                    {d.absorbed ? ` (+${fmt(d.absorbed)} absorbed)` : ''} · {(d.msBeforeDeath / 1000).toFixed(1)}s before
                  </span>
                </span>
              );
            })}
            <span className="dd-strip-death" title="Death" />
          </div>
        )}
      </section>

      {/* Survival audit */}
      {(death.defenses.length > 0 || death.detailed) && (
        <section className="dd-section">
          <div className="dd-section-title">Survival audit</div>
          {death.defenses.length === 0 ? (
            <div className="dd-empty">No tracked defensives active or available.</div>
          ) : (
            <ul className="dd-defenses">
              {death.defenses.map((d) => (
                <li key={`${d.abilityId}-${d.state}`} className={`dd-def dd-def--${d.state}`}>
                  <SpellIcon slug={d.icon} size={20} title={d.name} />
                  <span className="dd-def-name" data-wowhead={`spell=${d.abilityId}`}>
                    {d.name}
                  </span>
                  <span className="dd-def-state">
                    {d.state === 'active'
                      ? `active${d.fromActorName ? ` · ${d.fromActorName}` : ''}`
                      : d.sinceLastUseMs != null
                        ? `available · ${Math.round(d.sinceLastUseMs / 1000)}s since use`
                        : 'available · unused'}
                  </span>
                </li>
              ))}
            </ul>
          )}
        </section>
      )}

      {/* Explainable signals */}
      {death.signals.length > 0 && (
        <section className="dd-section">
          <div className="dd-section-title">Why</div>
          <ul className="dd-signals">
            {death.signals.map((s, i) => (
              <li key={i} className={`dd-signal sev-${s.severity}`}>
                <span className="dd-signal-glyph" aria-hidden>
                  {s.severity === 'warn' ? '▲' : '•'}
                </span>
                <span>
                  <span className="dd-signal-label">{s.label}</span>
                  {s.detail && <span className="dd-signal-detail">{s.detail}</span>}
                </span>
              </li>
            ))}
          </ul>
        </section>
      )}

      {error && <div className="dd-empty death-num">{error}</div>}
    </aside>
  );
}
