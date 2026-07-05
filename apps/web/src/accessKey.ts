/**
 * The shared access key for a locked deployment (server PRTL_ACCESS_KEY). Kept per-browser in
 * localStorage, sent as the x-prtl-key header on every API call (api.ts). A deployment with no
 * key configured never 401s, so an empty stored key is the normal local-dev state.
 */

const STORAGE_KEY = 'prtl:access-key';

export function getAccessKey(): string {
  try {
    return localStorage.getItem(STORAGE_KEY) ?? '';
  } catch {
    return ''; // storage blocked (private mode) — requests just go out keyless
  }
}

export function setAccessKey(key: string): void {
  try {
    localStorage.setItem(STORAGE_KEY, key.trim());
  } catch {
    /* storage blocked — the key lasts only as long as nothing reloads */
  }
}

/**
 * Share-link support: visiting `https://…/?key=SECRET` stores the key and strips it from the
 * address bar (so it isn't kept in the visible URL, screenshots, or copy-pastes). Runs once at
 * boot, before React mounts, so the first API call already carries the key.
 */
export function captureAccessKeyFromUrl(): void {
  const url = new URL(window.location.href);
  const key = url.searchParams.get('key');
  if (key === null) return;
  if (key.trim()) setAccessKey(key);
  url.searchParams.delete('key');
  window.history.replaceState(null, '', url.pathname + url.search + url.hash);
}
