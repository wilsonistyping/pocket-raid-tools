import { useSyncExternalStore } from 'react';

/**
 * Responsive substrate (docs/RESPONSIVE.md #1, #6-7): the JS mirror of the breakpoint/structural
 * tokens in styles.css `:root`, plus the two hooks everything keys off. Width picks the layout
 * (tier); input capability picks the affordances (pointer kind). Query them independently; never
 * infer one from the other.
 */

/** Breakpoint edges (px). Mirrors --bp-phone / --bp-tablet in styles.css; edit both together. */
export const BREAKPOINTS = { phone: 640, tablet: 1024 } as const;

export type Tier = 'phone' | 'tablet' | 'desktop';
export type PointerKind = 'fine' | 'coarse';

/** Timeline label-column width per tier. Mirrors --tl-label-w in styles.css (RESPONSIVE.md #5.3). */
export const TL_LABEL_W: Record<Tier, number> = { phone: 108, tablet: 150, desktop: 150 };

const PHONE_Q = `(max-width: ${BREAKPOINTS.phone - 1}px)`;
const TABLET_Q = `(max-width: ${BREAKPOINTS.tablet - 1}px)`;
/** Coarse = no hover OR a coarse primary pointer (touch phones/tablets, touch laptops in tablet mode). */
const COARSE_Q = '(hover: none), (pointer: coarse)';

// One MediaQueryList per query, shared across every hook instance.
const mqlCache = new Map<string, MediaQueryList>();
function mql(query: string): MediaQueryList {
  let m = mqlCache.get(query);
  if (!m) {
    m = window.matchMedia(query);
    mqlCache.set(query, m);
  }
  return m;
}

/** Subscribe to one media query; re-renders only when its match flips (never on plain resize). */
function useMedia(query: string): boolean {
  return useSyncExternalStore(
    (onChange) => {
      const m = mql(query);
      m.addEventListener('change', onChange);
      return () => m.removeEventListener('change', onChange);
    },
    () => mql(query).matches,
    () => false, // SSR-safe default: desktop / fine (client-only app, but keep the guard)
  );
}

/** The active layout tier. Components re-render only on tier crossings (640 / 1024). */
export function useBreakpoint(): Tier {
  const belowPhone = useMedia(PHONE_Q);
  const belowTablet = useMedia(TABLET_Q);
  return belowPhone ? 'phone' : belowTablet ? 'tablet' : 'desktop';
}

/** The input class. Gates affordances: hover tooltips / right-click on fine; tap-to-inspect,
    long-press, and 44px hit targets on coarse (RESPONSIVE.md #6). */
export function usePointerKind(): PointerKind {
  return useMedia(COARSE_Q) ? 'coarse' : 'fine';
}
