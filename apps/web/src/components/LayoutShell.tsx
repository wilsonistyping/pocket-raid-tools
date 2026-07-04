import { createContext, useContext, useEffect, useState, type ReactNode, type Ref } from 'react';
import { createPortal } from 'react-dom';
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

/**
 * Phone-only portal target in the middle of the app top bar (App.tsx provides it). When present,
 * LayoutShell folds the context bar's content (back button, encounter switcher, meta, refresh)
 * into the brand row instead of spending its own row — one chrome row for brand + context + tools.
 */
export const TopbarSlotContext = createContext<HTMLElement | null>(null);

export interface LayoutShellProps {
  /** `nav` slot: the section descriptor (seg on desktop/tablet, bottom tab bar on phone). */
  nav?: { items: SectionDef[]; active: string; onSelect: (key: string) => void };
  /** Leading context-bar content (back button); present at every tier. */
  contextLeft?: ReactNode;
  /** Trailing context-bar content (encounter switcher, meta); present at every tier. */
  contextRight?: ReactNode;
  /** Full-width banner (errors) between the context bar and the body. */
  banner?: ReactNode;
  /** `rail` slot: the selector list. `summary` labels the chip that opens it on touch tiers.
      `action` is an optional per-view button rendered beside the chip on touch tiers only (e.g.
      the By-player "Summary" link that desktop carries on the PlayerHeader identity). */
  rail?: { node: ReactNode; summary: ReactNode; label: string; action?: ReactNode } | null;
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
  const topbarSlot = useContext(TopbarSlotContext);

  // A tier change relocates the rail (grid column <-> sheet); never carry an open sheet across.
  useEffect(() => setRailOpen(false), [tier]);

  // The phone rail dropdown dismisses on Escape like every other transient surface.
  useEffect(() => {
    if (!railOpen || tier !== 'phone') return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setRailOpen(false);
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [railOpen, tier]);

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

  // The rail closes itself when a selection row inside it is clicked (bubble phase, so the
  // row's own handler has already run). Chrome inside the rail (group toggles) keeps it open.
  const closeOnPick = (e: React.MouseEvent) => {
    if ((e.target as HTMLElement).closest('.roster-row, .pull-row')) setRailOpen(false);
  };
  // Tablet keeps the slide-in left sheet; on phone the rail drops down anchored under its chip
  // (a select-style dropdown, not a bottom sheet growing upward — it reads as part of the strip).
  const railSheet = rail && railOpen && tier === 'tablet' && (
    <Sheet side="left" label={rail.label} onClose={() => setRailOpen(false)}>
      <div onClick={closeOnPick}>{rail.node}</div>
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

  const contextContent = (
    <>
      {contextLeft}
      {tier !== 'phone' && nav && <SectionNav variant="seg" compact={tier === 'tablet'} {...nav} />}
      {/* Chip + per-view action share one bordered box so they read as a single control
          (Gestalt common region) — the tablet context bar is too tight for two boxes. */}
      {tier === 'tablet' && rail && (
        <div className="rail-cluster">
          {railChip}
          {rail.action}
        </div>
      )}
      {contextRight}
    </>
  );

  return (
    <StripActionsContext.Provider value={tier === 'phone' ? stripActions : null}>
      {/* Phone folds the context content into the brand row (App's .topbar-context target);
          other tiers — or a missing target — keep the dedicated context bar. */}
      {tier === 'phone' && topbarSlot ? (
        createPortal(contextContent, topbarSlot)
      ) : (
        <div className="context-bar">{contextContent}</div>
      )}
      {tier === 'phone' && rail && (
        <div className="rail-strip">
          {railChip}
          {rail.action}
          <div className="rail-strip-actions" ref={setStripActions} />
          {railOpen && (
            <>
              <div className="rail-drop-scrim" onClick={() => setRailOpen(false)} />
              <div className="rail-drop" role="dialog" aria-label={rail.label} onClick={closeOnPick}>
                {rail.node}
              </div>
            </>
          )}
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
