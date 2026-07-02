import { useEffect, useState, type ReactNode } from 'react';
import { useBreakpoint } from '../responsive.js';
import { Sheet } from './Sheet.js';

/** Batch-selection actions surfaced on the bar while a multi-select is active (RESPONSIVE.md #4.4). */
export interface FilterBatch {
  count: number;
  onIsolate: () => void;
  onHide: () => void;
  onClear: () => void;
}

interface Props {
  /** Accessible name for the expanded sheet. */
  label: string;
  /** One-line state summary shown on the collapsed bar ("12 of 40 shown"). */
  summary?: ReactNode;
  /** Primary bar content that must stay reachable without opening the sheet (the by-pull
      category tab strip). Rendered in place of the summary on the bar's leading side. */
  bar?: ReactNode;
  batch?: FilterBatch;
  /** The full filter UI: inline on desktop, inside the sheet on touch tiers. */
  children: ReactNode;
}

/**
 * The `filter` slot (RESPONSIVE.md #2.1, #4.4): desktop renders the full filter chrome inline
 * (unchanged); tablet/phone collapse it to a one-line sticky bar (measured into --tl-axis-top by
 * EncounterView, so the timeline ruler pins below it) that expands into a bottom Sheet. While a
 * batch selection is active the bar swaps its trailing side for the batch actions.
 */
export function FilterSlot({ label, summary, bar, batch, children }: Props) {
  const tier = useBreakpoint();
  const [open, setOpen] = useState(false);

  // The sheet only exists on touch tiers; never carry one across a tier crossing.
  useEffect(() => setOpen(false), [tier]);

  if (tier === 'desktop') return <>{children}</>;

  return (
    <>
      <div className="filter-bar">
        {bar ?? (summary != null && <span className="filter-bar-summary">{summary}</span>)}
        <div className="filter-bar-right">
          {batch && batch.count > 0 ? (
            <span className="filter-batch">
              <span className="filter-batch-n">{batch.count} selected</span>
              <button onClick={batch.onIsolate}>Show only</button>
              <button onClick={batch.onHide}>Hide</button>
              <button onClick={batch.onClear}>Clear</button>
            </span>
          ) : (
            bar != null && summary != null && <span className="filter-bar-summary">{summary}</span>
          )}
          <button className="filter-bar-open" onClick={() => setOpen(true)} aria-haspopup="dialog">
            Filters <span className="rail-chip-caret">▾</span>
          </button>
        </div>
      </div>
      {open && (
        <Sheet label={label} onClose={() => setOpen(false)}>
          {children}
        </Sheet>
      )}
    </>
  );
}
