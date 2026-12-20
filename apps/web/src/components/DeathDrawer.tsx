import { useEffect, useRef, type ReactNode } from 'react';
import type { DeathReport, DefenseUse } from '@raid/core';
import { SpellIcon } from './SpellIcon.js';
import { classColor, classLabel, playerIconSlug, specLabel } from '../wow.js';
import { mmssTenths } from '../format.js';
import { analysisError, isMissingDeath } from '../analysisError.js';
import { useBreakpoint } from '../responsive.js';
import { ICON } from '../tokens.js';
import './DeathDrawer.css';

export const PREVENTABILITY_META = {
  no_fault: { label: 'No-fault', cls: 'prev-nofault', hint: 'An unavoidable mechanic or a raid wipe.' },
} as const;

const amount = (n?: number) => n == null ? '—' : n.toLocaleString('en-US');

interface Props {
  death: DeathReport | null;
  loading: boolean;
  error: string | null;
  onClose: () => void;
  onRetry?: () => void;
  onCompare?: (death: DeathReport) => void;
  related?: DeathReport[];
  relatedFailure?: { error: string; retry: () => void };
  onRelated?: (death: DeathReport) => void;
}

function RecentHits({ death }: { death: DeathReport }) {
  const kb = death.killingBlow;
  // Equal hits can land together from different instances of the same enemy.
  const matches = death.recentDamage.filter((hit) =>
    kb && kb.offsetMs === hit.offsetMs && kb.abilityId === hit.abilityId &&
    kb.amount === hit.amount && kb.overkill === hit.overkill &&
    kb.absorbed === hit.absorbed && kb.unmitigated === hit.unmitigated &&
    (hit.sourceId == null || kb.sourceId === hit.sourceId) &&
    (hit.sourceInstance == null || kb.sourceInstance === hit.sourceInstance),
  );
  // An embedded hit may lack the marker's source. Accept it only if unambiguous.
  const fatal = matches.length === 1 ? matches[0] : matches.find((hit) =>
    kb?.sourceId === hit.sourceId && kb?.sourceInstance === hit.sourceInstance,
  );
  return (
    <table className="dd-hits" aria-label="Recent hits">
      <thead>
        <tr><th>Before death</th><th>Ability</th><th>Damage</th></tr>
      </thead>
      <tbody>
        {death.recentDamage.map((hit, i) => (
          <tr key={`${hit.abilityId}-${i}`} className={hit === fatal ? 'dd-fatal' : undefined}>
            <td aria-label={hit === fatal ? `Killing blow, ${hit.msBeforeDeath} ms before death` : undefined}>
              {(hit.msBeforeDeath / 1000).toFixed(3)}s
            </td>
            <td>
              <div className="dd-spell">
                <span aria-hidden>
                  <SpellIcon slug={hit.icon} size={ICON.xl} title={hit.abilityName} />
                </span>
                <div>
                  {hit.abilityName}{' '}
                  <span className="dd-secondary">{hit.sourceName ?? 'Unknown source'}</span>
                </div>
              </div>
            </td>
            <td>
              <strong>{amount(hit.amount)}</strong>{' '}
              {!!hit.absorbed && <span className="dd-secondary">{amount(hit.absorbed)} absorbed</span>}
            </td>
          </tr>
        ))}
      </tbody>
    </table>
  );
}

const kinds = {
  personal: 'Personal', immunity: 'Immunity', external: 'External', raid_cd: 'Raid', absorb: 'Absorb', unknown: 'Source unknown',
};

function DefenseEvidence({ defense: d }: { defense: DefenseUse }) {
  const caster = d.fromActorName;
  const elapsed = d.sinceLastUseMs == null ? null : `${d.sinceLastUseMs / 1000}s`;
  if (d.state === 'possible') {
    if (d.observedPull != null) {
      return <>Used on pull {d.observedPull} with the same talents. No cast before this hit.</>;
    }
    if (elapsed && d.cooldownMs != null) return <>Cast {elapsed} earlier. Base cooldown {d.cooldownMs / 1000}s.</>;
    return null;
  }
  if (d.state === 'cast') return <>{caster && `${caster}, `}{elapsed}</>;
  return <>{caster ? `${kinds[d.kind]} from ${caster}` : kinds[d.kind]}</>;
}

function Defenses({ death }: { death: DeathReport }) {
  const anchor = death.killingBlow?.offsetMs != null ? 'impact' : 'death';
  const headings = {
    active: `Active at ${anchor}`, cast: `Casts before ${anchor}`, possible: 'Possibly ready',
  };
  const unknown = death.signals.some((s) => s.code === 'readiness_unknown');
  return (
    <>
      {(['active', 'cast', 'possible'] as const).map((state) => {
        const rows = death.defenses.filter((d) => d.state === state);
        if (!rows.length) return null;
        return (
          <section key={state}>
            <h3>{headings[state]}</h3>
            <ul className="dd-defenses">
              {rows.map((d, i) => (
                <li key={`${d.abilityId}-${i}`} className={state === 'possible' ? 'dd-option' : undefined}>
                  <span aria-hidden>
                    <SpellIcon slug={d.icon} size={ICON.md} title={d.name} />
                  </span>
                  <span data-wowhead={`spell=${d.abilityId}`}>{d.name}</span>
                  <span className="dd-evidence"><DefenseEvidence defense={d} /></span>
                </li>
              ))}
            </ul>
            {state === 'possible' && <div className="dd-note">Charges and cooldown resets can affect readiness.</div>}
          </section>
        );
      })}
      {death.detailed && unknown && <div className="dd-note">Defensive readiness unknown</div>}
    </>
  );
}

export function DeathDrawer({
  death, loading, error, onClose, onRetry, onCompare, related = [], relatedFailure, onRelated,
}: Props) {
  const desktop = useBreakpoint() === 'desktop';
  const drawer = useRef<HTMLElement>(null);
  const standalone = desktop && !!(death || error || loading);
  useEffect(() => {
    window.$WowheadPower?.refreshLinks?.();
  }, [death]);

  // On narrow screens Sheet owns the dialog, focus and Escape.
  useEffect(() => {
    if (!standalone) return;
    const prev = document.activeElement as HTMLElement | null;
    drawer.current?.focus({ preventScroll: true });
    return () => prev?.focus?.({ preventScroll: true });
  }, [standalone]);
  useEffect(() => {
    if (!standalone) return;
    const onKey = (e: KeyboardEvent) => e.key === 'Escape' && onClose();
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [standalone, onClose]);

  const frame = (contents: ReactNode) => (
    <aside
      ref={drawer}
      className="drawer death-drawer"
      role={desktop ? 'dialog' : undefined}
      aria-label={desktop ? 'Death detail' : undefined}
      tabIndex={desktop ? -1 : undefined}
    >
      {contents}
    </aside>
  );
  if (error && isMissingDeath(error)) {
    return frame(
      <div role="alert" className="dd-status">
        {analysisError(error, 'full details')}
        <button onClick={onClose}>Close</button>
      </div>,
    );
  }
  const close = desktop && <button className="drawer-close" onClick={onClose} aria-label="Close">×</button>;
  const status = error ? (
    <div role="alert" className="dd-status">
      {analysisError(error, 'full details')}
      {onRetry && <button onClick={onRetry}>Retry</button>}
    </div>
  ) : loading && <div role="status" className="dd-status">Loading full details…</div>;
  // A skull or deep link can open before even the summary row has arrived.
  if (!death) return status ? frame(<header className="dd-identity dd-pending">{status}{close}</header>) : null;
  const kb = death.killingBlow;
  const note = death.preventability === 'no_fault' && death.signals.find((s) => s.code === 'no_fault')?.detail;
  const index = related.findIndex((d) => d.key === death.key);
  const prev = related[index - 1];
  const next = related[index + 1];

  return frame(
    <>
      <header className="dd-identity" aria-live="polite">
        <span aria-hidden>
          <SpellIcon
            key={death.actorId}
            slug={playerIconSlug(death.class, death.spec)}
            size={ICON.xxl}
            title={death.class}
            fallbackColor={classColor(death.class)}
          />
        </span>
        <div>
          <strong style={{ color: classColor(death.class) }}>{death.name}</strong>
          <span className="dd-secondary">{[specLabel(death.spec), classLabel(death.class)].filter(Boolean).join(' ')}</span>
        </div>
        <div className="dd-pull">
          Pull {death.pullNumber}
          <span className="dd-secondary">{mmssTenths(death.offsetMs)} {death.phase}</span>
        </div>
        {close}
      </header>

      <section>
        <div className="dd-heading">
          <h3>Killing blow</h3>
          {kb && onCompare && <button onClick={() => onCompare(death)}>Compare damage <span aria-hidden>→</span></button>}
        </div>
        {kb ? (
          <>
            <div className="dd-spell dd-killer">
              <span aria-hidden><SpellIcon key={kb.abilityId} slug={kb.icon} size={ICON.xl} title={kb.abilityName} /></span>
              <div>
                {kb.abilityId > 0 ? (
                  <a
                    href={`https://www.wowhead.com/spell=${kb.abilityId}`}
                    data-wowhead={`spell=${kb.abilityId}`}
                    data-wh-icon-added="true"
                    target="_blank"
                    rel="noopener noreferrer"
                  >
                    {kb.abilityName}
                  </a>
                ) : kb.abilityName}
                <span className="dd-secondary">{kb.sourceName ?? 'Unknown source'}</span>
              </div>
            </div>
            <dl className="dd-numbers">
              <div><dt>Hit</dt><dd>{amount(kb.amount)}</dd></div>
              <div><dt>Absorbed</dt><dd>{amount(kb.absorbed)}</dd></div>
              <div><dt>Overkill</dt><dd className="death-num">{amount(kb.overkill)}</dd></div>
            </dl>
            {kb.deathSave && kb.offsetMs != null && (
              <div className="dd-note">{kb.deathSave} delayed death by {((death.offsetMs - kb.offsetMs) / 1000).toFixed(3)}s.</div>
            )}
            {note && <div className="dd-note"><strong>No-fault</strong> {note}</div>}
          </>
        ) : <div className="dd-note">Unknown killing blow</div>}
      </section>

      {onRelated && index >= 0 && related.length > 1 && (
        <nav className="dd-related" aria-label="Deaths to the same ability">
          <button disabled={!prev} onClick={() => prev && onRelated(prev)} aria-label="Previous death to this ability">
            ← {prev && `Pull ${prev.pullNumber}`}
          </button>
          <span>Same ability {index + 1} / {related.length}</span>
          <button disabled={!next} onClick={() => next && onRelated(next)} aria-label="Next death to this ability">
            {next && `Pull ${next.pullNumber}`} →
          </button>
        </nav>
      )}

      {status}
      {!status && relatedFailure && (
        <div role="alert" className="dd-status">
          {analysisError(relatedFailure.error, 'related deaths')}
          <button onClick={relatedFailure.retry}>Retry</button>
        </div>
      )}
      {death.recentDamage.length
        ? <RecentHits death={death} />
        : death.detailed && <div className="dd-note">No recent damage recorded.</div>}
      <Defenses death={death} />
    </>
  );
}
