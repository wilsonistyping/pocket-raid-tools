import { createContext, useContext, useEffect, useState, type ReactNode, type Ref } from 'react';
import { useBreakpoint } from '../responsive.js';
import { Sheet } from './Sheet.js';
import { SectionNav, type SectionDef } from './SectionNav.js';

/**
 * Phone-only portal target at the trailing end of the rail-chip strip. FilterSlot parks its
 * sheet-opener icon here so views without inline bar content (tabs / batch actions) don't spend a
 * whole row on a lone button — the strip carries identity on the left, view tools on the right.
 * Null on other tiers (and on views without a rail), where FilterSlot renders its own bar instead.
 */
const StripActionsContext = createContext<HTMLElement | null>(null);
export function useStripActionsTarget(): HTMLElement | null {
  return useContext(StripActionsContext);
}

export interface LayoutShellProps {
  /** `nav` slot: the section descriptor (seg on desktop/tablet, bottom tab bar on phone). */
  nav?: { items: SectionDef[]; active: string; onSelect: (key: string) => void };
  /** Leading context-bar content (back button); present at every tier. */
  contextLeft?: ReactNode;
  /** Trailing context-bar content (encounter switcher, meta); present at every tier. */
  contextRight?: ReactNode;
  /** Full-width banner (errors) between the context bar and the body. */
  banner?: ReactNode;
  /** `rail` slot: the selector list. `summary` labels the chip that opens it on touch tiers. */
  rail?: { node: ReactNode; summary: ReactNode; label: string } | null;
  /** `inspector` slot: floating drawer on desktop, bottom sheet on touch tiers. */
  inspector?: { node: ReactNode; onClose: () => void; label: string } | null;
  /** The scrolling content column (forwarded so callers can publish --tl-axis-top etc.). */
  mainRef?: Ref<HTMLElement>;
  /** `content` slot. */
  children: ReactNode;
}

/**
 * The five-slot layout shell (RESPONSIVE.md #2.2): owns tier selection and where each slot renders.
 * desktop = context-bar seg + rail grid column + floating inspector; tablet = rail behind a chip as
 * a left sheet; phone = bottom tab bar, rail chip strip + bottom sheet, inspector as bottom sheet.
 * Panels stay slot-agnostic; all per-tier branching lives here.
 */
export function LayoutShell({
  nav,
  contextLeft,
  contextRight,
  banner,
  rail,
  inspector,
  mainRef,
  children,
}: LayoutShellProps) {
  const tier = useBreakpoint();
  const [railOpen, setRailOpen] = useState(false);
  // Callback-ref state: set when the phone strip mounts, null again when it unmounts.
  const [stripActions, setStripActions] = useState<HTMLElement | null>(null);

  // A tier change relocates the rail (grid column <-> sheet); never carry an open sheet across.
  useEffect(() => setRailOpen(false), [tier]);

  const railChip = rail && (
    <button
      type="button"
      className="rail-chip"
      onClick={() => setRailOpen(true)}
      title={rail.label}
      aria-haspopup="dialog"
    >
      {rail.summary}
      <span className="rail-chip-caret" aria-hidden>
        ▾
      </span>
    </button>
  );

  // The rail sheet closes itself when a selection row inside it is clicked (bubble phase, so the
  // row's own handler has already run). Chrome inside the rail (group toggles) keeps it open.
  const railSheet = rail && railOpen && (
    <Sheet side={tier === 'tablet' ? 'left' : 'bottom'} label={rail.label} onClose={() => setRailOpen(false)}>
      <div
        onClick={(e) => {
          if ((e.target as HTMLElement).closest('.roster-row, .pull-row')) setRailOpen(false);
        }}
      >
        {rail.node}
      </div>
    </Sheet>
  );

  const inspectorOut =
    inspector &&
    (tier === 'desktop' ? (
      inspector.node
    ) : (
      <Sheet side="bottom" label={inspector.label} onClose={inspector.onClose}>
        {inspector.node}
      </Sheet>
    ));

  return (
    <StripActionsContext.Provider value={tier === 'phone' ? stripActions : null}>
      <div className="context-bar">
        {contextLeft}
        {tier !== 'phone' && nav && <SectionNav variant="seg" {...nav} />}
        {tier === 'tablet' && railChip}
        {contextRight}
      </div>
      {tier === 'phone' && rail && (
        <div className="rail-strip">
          {railChip}
          <div className="rail-strip-actions" ref={setStripActions} />
        </div>
      )}
      {banner}
      <div className={`body${tier === 'desktop' ? '' : ' body--single'}`}>
        {tier === 'desktop' && rail?.node}
        <main className="main" ref={mainRef}>
          {children}
        </main>
      </div>
      {tier === 'phone' && nav && <SectionNav variant="bottombar" {...nav} />}
      {railSheet}
      {inspectorOut}
    </StripActionsContext.Provider>
  );
}
