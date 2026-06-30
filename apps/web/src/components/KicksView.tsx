import type { EncounterKicks, KickEvent, KickLeak, KickSet, MarkerShape } from '@raid/core';
import { SpellIcon } from './SpellIcon.js';
import { classColor, markerColor } from '../wow.js';
import { mmss } from '../format.js';

interface Props {
  kicks: EncounterKicks | null;
  loading: boolean;
  error: string | null;
  /** Index into `kicks.pulls` of the pull to show (shared with the by-pull selection). */
  selectedPullIdx: number;
}

/** A small raid-marker glyph (circle / diamond / triangle) in the marker's color. */
function MarkerGlyph({ shape, color, size = 13 }: { shape: MarkerShape; color: string; size?: number }) {
  if (shape === 'circle') {
    return (
      <svg width={size} height={size} viewBox="0 0 12 12" aria-hidden className="kick-glyph">
        <circle cx="6" cy="6" r="5" fill={color} />
      </svg>
    );
  }
  if (shape === 'diamond') {
    return (
      <svg width={size} height={size} viewBox="0 0 12 12" aria-hidden className="kick-glyph">
        <path d="M6 0.5 11.5 6 6 11.5 0.5 6Z" fill={color} />
      </svg>
    );
  }
  return (
    <svg width={size} height={size} viewBox="0 0 12 12" aria-hidden className="kick-glyph">
      <path d="M6 1 11.2 10.5 0.8 10.5Z" fill={color} />
    </svg>
  );
}

/** One kick: slot number + the interrupter's spell icon + class-colored name. Order reads left→right. */
function KickChip({ kick, slot }: { kick: KickEvent; slot?: number }) {
  return (
    <span
      className="kick-chip"
      title={`${slot ? `slot ${slot} · ` : ''}${kick.name} · ${kick.abilityName} · ${mmss(kick.offsetMs)}`}
    >
      {slot != null && <span className="kick-ord">{slot}</span>}
      <SpellIcon slug={kick.icon} size={18} title={kick.abilityName} fallbackColor={classColor(kick.class)} />
      <span className="kick-name" style={{ color: classColor(kick.class) }}>
        {kick.name}
      </span>
    </span>
  );
}

/** Red leak flag: a Terminate that went off un-interrupted on this lane (a missed kick). */
function LeakFlag({ leaks }: { leaks: KickLeak[] }) {
  if (leaks.length === 0) return null;
  const times = leaks.map((l) => mmss(l.offsetMs)).join(', ');
  return (
    <span className="kick-leak" title={`Terminate cast went off (missed kick) at ${times}`}>
      ⚠ {leaks.length === 1 ? 'Terminate' : `${leaks.length} Terminates`} {times}
    </span>
  );
}

/** One row of the set grid: a leading label/glyph, the kicks in slot order, and a leak flag. */
function KickRow({
  glyph,
  label,
  kicks,
  leaks,
  firstSlot,
  expected,
}: {
  glyph: React.ReactNode;
  label: string;
  kicks: KickEvent[];
  leaks: KickLeak[];
  /** Slot number of the first kick (2 for marked frames; omitted → openers show no number). */
  firstSlot?: number;
  /** Expected kick count for this lane; under → short, over → over. Omit to not flag. */
  expected?: number;
}) {
  const n = kicks.length;
  const short = expected != null && n < expected;
  const over = expected != null && n > expected;
  return (
    <div className={`kick-row${short ? ' is-short' : ''}${over ? ' is-over' : ''}`}>
      <span className="kick-row-label">
        {glyph}
        <span className="kick-row-name">{label}</span>
      </span>
      <div className="kick-row-kicks">
        {n === 0 ? (
          <span className="kick-empty">— no kicks —</span>
        ) : (
          kicks.map((k, i) => (
            <KickChip key={`${k.actorId}-${k.offsetMs}-${i}`} kick={k} slot={firstSlot != null ? firstSlot + i : undefined} />
          ))
        )}
        <LeakFlag leaks={leaks} />
      </div>
    </div>
  );
}

function SetCard({ set, kicks }: { set: KickSet; kicks: EncounterKicks }) {
  const expectedTotal = kicks.kicksPerFrame * kicks.frames.length;
  const expectedMarked = Math.max(0, kicks.kicksPerFrame - 1); // marked = kicks minus the opener
  const expectedOpeners = kicks.frames.length;
  const kicksState =
    set.totalKicks < expectedTotal ? 'is-short' : set.totalKicks > expectedTotal ? 'is-over' : 'is-ok';
  return (
    <div className="kick-set">
      <div className="kick-set-head">
        <span className="kick-set-title">Set {set.index}</span>
        <span className="kick-set-time">{mmss(set.startMs)}</span>
        <span className={`kick-set-total ${kicksState}`} title={`${set.totalKicks} of ${expectedTotal} kicks`}>
          {set.totalKicks}/{expectedTotal} kicks
        </span>
        {set.totalLeaks > 0 && (
          <span className="kick-set-leaks" title={`${set.totalLeaks} Terminate(s) went off`}>
            ⚠ {set.totalLeaks} leaked
          </span>
        )}
      </div>
      <div className="kick-grid">
        {/* Slot 1 — the openers. They apply the markers, so they log unmarked and can't be tied to a
            specific frame; shown once as the shared first-kick row. */}
        <KickRow
          glyph={<span className="kick-glyph kick-glyph--opener" aria-hidden />}
          label="1 · Openers"
          kicks={set.openers}
          leaks={set.openerLeaks}
          expected={expectedOpeners}
        />
        {set.frames.map((f) => (
          <KickRow
            key={f.marker}
            glyph={<MarkerGlyph shape={f.shape} color={markerColor(f.marker)} />}
            label={f.label}
            kicks={f.kicks}
            leaks={f.leaks}
            firstSlot={2}
            expected={expectedMarked}
          />
        ))}
      </div>
    </div>
  );
}

/**
 * The bespoke L'ura kick-order view: for the selected pull, the three Termination Matrix sets, each
 * laid out like the assignment sheet — a row per frame (Circle/Diamond/Triangle = boss2/3/4) with
 * its kicks in slot order, plus a shared "Openers" row (slot 1, which applies the marker and so logs
 * unmarked). A red flag marks any Terminate that went off un-interrupted (a missed kick), attributed
 * to its frame by the leaked cast's marker. Purely observed — read the order against the sheet.
 */
export function KicksView({ kicks, loading, error, selectedPullIdx }: Props) {
  if (error) return <div className="banner error">{error}</div>;
  if (loading && !kicks) return <div className="banner">Loading kicks…</div>;
  if (!kicks) return <div className="banner">No data.</div>;

  const pull = kicks.pulls[selectedPullIdx] ?? kicks.pulls[0];
  if (!pull) return <div className="banner">No pulls.</div>;

  return (
    <div className="kicks-view">
      <div className="kicks-intro">
        Interrupt order on the <strong>{kicks.interruptedName}</strong> sets, laid out per frame —{' '}
        <span className="kick-legend"><MarkerGlyph shape="circle" color={markerColor(2)} /> boss2</span>{' '}
        <span className="kick-legend"><MarkerGlyph shape="diamond" color={markerColor(3)} /> boss3</span>{' '}
        <span className="kick-legend"><MarkerGlyph shape="triangle" color={markerColor(4)} /> boss4</span>.
        Slot 1 (the opener) applies the raid marker, so it logs unmarked and can't be tied to one
        frame — openers are shown as a shared row. A <span className="kick-leak-inline">⚠</span> marks
        a Terminate that went off (a missed kick).
      </div>
      {pull.sets.length === 0 ? (
        <div className="banner">No Termination Matrix sets recorded in this pull.</div>
      ) : (
        <div className="kick-sets">
          {pull.sets.map((s) => (
            <SetCard key={s.index} set={s} kicks={kicks} />
          ))}
        </div>
      )}
    </div>
  );
}
