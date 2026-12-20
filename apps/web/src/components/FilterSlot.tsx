import { useEffect, useState, type ReactNode } from 'react';
import { createPortal } from 'react-dom';
import { useBreakpoint } from '../responsive.js';
import { useStripActionsTarget } from './LayoutShell.js';
import { Sheet } from './Sheet.js';

/** Batch-selection actions surfaced on the bar while a multi-select is active (RESPONSIVE.md #4.4). */
export interface FilterBatch {
  count: number;
  onIsolate: () => void;
  onHide: () => void;
  onClear: () => void;
}

interface Props {
  /** Accessible name for the expanded sheet and the opener button. */
  label: string;
  /** A compact summary in an existing toolbar can itself open the touch sheet. */
  trigger?: ReactNode;
  /** Primary bar content that must stay reachable without opening the sheet (the by-pull
      category tab strip). When present, the collapsed bar row renders to host it. */
  bar?: ReactNode;
  batch?: FilterBatch;
  /** Touch-sheet content that replaces `children` inside the Sheet. When set, the opener becomes a
      labeled "Abilities" button: the sheet holds only the per-ability toggles and their bulk
      controls (nothing the bar already shows), so the button names exactly what it opens instead
      of a generic sliders glyph. */
  sheet?: ReactNode;
  /** How many abilities the sheet currently hides. Shown on the opener so an active filter stays
      visible while the sheet is closed (missing casts must not read as "didn't cast"). */
  hiddenCount?: number;
  /** Second bar row (touch): inline filter controls rendered under `bar` instead of behind a
      sheet — direct manipulation for kits small enough to ride the bar (#user: minimize menus).
      When set, no opener renders; the row itself already shows every control and its state. */
  barDetail?: ReactNode;
  /** The full filter UI: inline on desktop, inside the sheet on touch tiers (unless `sheet`
      supplies a purpose-built sheet layout). */
  children: ReactNode;
}

/** Square sliders glyph (grayscale chrome, per DESIGN.md — no text label, details on demand). */
function SlidersIcon() {
  return (
    <svg viewBox="0 0 16 16" width="15" height="15" aria-hidden="true">
      <g stroke="currentColor" strokeWidth="1.4">
        <path d="M1 4.5h14M1 11.5h14" fill="none" />
      </g>
      <rect x="9" y="2" width="3.5" height="5" fill="currentColor" />
      <rect x="3.5" y="9" width="3.5" height="5" fill="currentColor" />
    </svg>
  );
}

/**
 * The `filter` slot (RESPONSIVE.md #2.1, #4.4): desktop renders the full filter chrome inline
 * (unchanged); touch tiers collapse it to a bar. Filter detail the bar's first row can't hold
 * either rides a second bar row (`barDetail` — direct manipulation, preferred when it fits) or
 * folds behind an opener into a bottom Sheet (`sheet`/`children`). The opener docks at the
 * trailing edge of the bar whenever one renders — same bordered region as the category tabs it
 * expands on, so the two read as one control (Gestalt: proximity + common region). Only a view
 * with no bar at all (no tabs, no batch) parks the opener in the phone rail-chip strip (via
 * LayoutShell's portal target) to spend zero rows on filter chrome.
 */
export function FilterSlot({ label, trigger, bar, batch, sheet, hiddenCount = 0, barDetail, children }: Props) {
  const tier = useBreakpoint();
  const [open, setOpen] = useState(false);
  const strip = useStripActionsTarget();

  // The sheet only exists on touch tiers; never carry one across a tier crossing.
  useEffect(() => setOpen(false), [tier]);

  if (tier === 'desktop') return <>{children}</>;
  if (trigger) return (
    <>
      <button type="button" className="filter-open filter-open--summary" onClick={() => setOpen(true)}
        aria-haspopup="dialog" title={label}>
        {trigger}
        <SlidersIcon />
      </button>
      {open && <Sheet label={label} onClose={() => setOpen(false)}>{children}</Sheet>}
    </>
  );

  const opener = barDetail ? null : sheet ? (
    <button
      type="button"
      className="filter-open filter-open--abilities"
      onClick={() => setOpen(true)}
      aria-haspopup="dialog"
      title={hiddenCount > 0 ? `${label} · ${hiddenCount} hidden` : label}
    >
      Abilities
      {/* No caret: the sheet slides up from the bottom, a down-caret would promise a dropdown. */}
      {hiddenCount > 0 && <span className="filter-open-count">{hiddenCount} off</span>}
    </button>
  ) : (
    <button
      type="button"
      className="filter-open"
      onClick={() => setOpen(true)}
      aria-haspopup="dialog"
      aria-label={label}
      title={label}
    >
      <SlidersIcon />
    </button>
  );

  const batchActive = batch != null && batch.count > 0;
  // No inline content and the strip can host the opener -> no bar row at all. A bar-less
  // `barDetail` (the by-player kit strip) still mounts the bar container on its own.
  const showBar = bar != null || barDetail != null || batchActive || strip == null;

  return (
    <>
      {strip && !showBar && opener && createPortal(opener, strip)}
      {showBar && (
        <div className="filter-bar">
          {(bar != null || batchActive || opener != null) && (
            <div className="filter-bar-row">
              {bar}
              <div className="filter-bar-right">
                {batchActive && (
                  <span className="filter-batch">
                    <span className="filter-batch-n">{batch.count} selected</span>
                    <button onClick={batch.onIsolate}>Show only</button>
                    <button onClick={batch.onHide}>Hide</button>
                    <button onClick={batch.onClear}>Clear</button>
                  </span>
                )}
                {opener}
              </div>
            </div>
          )}
          {barDetail}
        </div>
      )}
      {open && (
        <Sheet label={label} onClose={() => setOpen(false)}>
          {sheet ?? children}
        </Sheet>
      )}
    </>
  );
}
