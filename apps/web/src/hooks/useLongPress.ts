import { useEffect, useRef, type RefObject } from 'react';

const PRESS_MS = 450;
const MOVE_TOLERANCE_PX = 10;

/**
 * Delegated long-press for coarse pointers (RESPONSIVE.md #4.6): the touch stand-in for
 * right-click. Attach to a container ref; a press held on an element matching `selector`
 * (without drifting > 10px, which means a pan/scroll) fires the callback, and the synthetic
 * click that follows the release is swallowed so the element's tap action doesn't also run.
 *
 * Delegation (one listener set per container, not per marker) keeps this usable from render
 * loops like the timeline's cast markers, where a per-element hook is impossible.
 */
export function useLongPress(
  ref: RefObject<HTMLElement | null>,
  selector: string,
  onLongPress: (el: HTMLElement, x: number, y: number) => void,
  enabled: boolean,
): void {
  const cb = useRef(onLongPress);
  cb.current = onLongPress;

  useEffect(() => {
    if (!enabled) return;
    const root = ref.current;
    if (!root) return;
    let timer: number | undefined;
    let sx = 0;
    let sy = 0;
    let fired = false;

    const clear = () => {
      if (timer) {
        clearTimeout(timer);
        timer = undefined;
      }
    };
    const down = (e: PointerEvent) => {
      if (e.pointerType === 'mouse') return; // mouse has a real right-click
      clear(); // a second finger (pinch) supersedes a pending press
      const t = (e.target as HTMLElement | null)?.closest(selector) as HTMLElement | null;
      if (!t) return;
      sx = e.clientX;
      sy = e.clientY;
      fired = false;
      timer = window.setTimeout(() => {
        fired = true;
        cb.current(t, sx, sy);
      }, PRESS_MS);
    };
    const move = (e: PointerEvent) => {
      if (timer && Math.hypot(e.clientX - sx, e.clientY - sy) > MOVE_TOLERANCE_PX) clear();
    };
    const up = () => {
      clear();
      // The release click (if any) lands within ms and gets swallowed; if the browser never
      // synthesizes one, don't leave the flag armed to eat an unrelated later click.
      if (fired) window.setTimeout(() => (fired = false), 300);
    };
    // Swallow the click the browser synthesizes on release after the press fired (capture phase,
    // before the element's own tap handler).
    const swallowClick = (e: MouseEvent) => {
      if (fired) {
        e.preventDefault();
        e.stopPropagation();
        fired = false;
      }
    };
    // Some engines also synthesize contextmenu on long-press; the menu is already open.
    const swallowCtx = (e: Event) => {
      if (fired) e.preventDefault();
    };

    root.addEventListener('pointerdown', down);
    root.addEventListener('pointermove', move);
    root.addEventListener('pointerup', up);
    root.addEventListener('pointercancel', up);
    root.addEventListener('click', swallowClick, true);
    root.addEventListener('contextmenu', swallowCtx);
    return () => {
      clear();
      root.removeEventListener('pointerdown', down);
      root.removeEventListener('pointermove', move);
      root.removeEventListener('pointerup', up);
      root.removeEventListener('pointercancel', up);
      root.removeEventListener('click', swallowClick, true);
      root.removeEventListener('contextmenu', swallowCtx);
    };
    // ref.current is intentionally not a dep (refs don't notify); enabled flips on pointer-kind
    // changes, which is when the listeners need re-binding in practice.
  }, [ref, selector, enabled]);
}
