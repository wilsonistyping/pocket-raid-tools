/** Wowhead's `power.js` (loaded in index.html); re-scans `[data-wowhead]` nodes on demand. */
interface Window {
  $WowheadPower?: { refreshLinks?: () => void };
}
