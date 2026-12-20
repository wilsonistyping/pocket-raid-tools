// Sheets and their popovers can be sibling portals. Give the last opened surface
// one Escape before the page's window listeners (including the desktop drawer).
const dismissals: (() => void)[] = [];

function onKey(event: KeyboardEvent) {
  if (event.key !== 'Escape' || event.defaultPrevented) return;
  event.stopImmediatePropagation();
  dismissals.at(-1)?.();
}

export function onEscape(dismiss: () => void) {
  if (!dismissals.length) window.addEventListener('keydown', onKey, true);
  dismissals.push(dismiss);
  return () => {
    dismissals.splice(dismissals.indexOf(dismiss), 1);
    if (!dismissals.length) window.removeEventListener('keydown', onKey, true);
  };
}
