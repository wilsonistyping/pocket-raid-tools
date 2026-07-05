import { useState } from 'react';
import { setAccessKey } from '../accessKey.js';

/**
 * Full-screen key entry for a locked deployment (server PRTL_ACCESS_KEY). Shown when any API
 * call comes back 401. Saving stores the key in this browser and reloads, so every in-flight
 * view refetches with the key attached; entering it is a once-per-device event.
 */
export function AccessGate() {
  const [key, setKey] = useState('');

  function onSubmit(e: React.FormEvent) {
    e.preventDefault();
    if (!key.trim()) return;
    setAccessKey(key);
    window.location.reload();
  }

  return (
    <div className="access-gate" role="dialog" aria-modal="true" aria-label="Access key required">
      <div className="access-gate-box">
        <div className="access-gate-title">Access key required</div>
        <p className="access-gate-hint">
          This deployment is locked. Paste the access key once and this browser stays signed in —
          or open a share link that already carries it.
        </p>
        <form className="report-form" onSubmit={onSubmit}>
          <input
            type="password"
            value={key}
            onChange={(e) => setKey(e.target.value)}
            placeholder="Access key"
            autoFocus
            spellCheck={false}
            autoComplete="off"
          />
          <button type="submit" disabled={!key.trim()}>
            Unlock
          </button>
        </form>
      </div>
    </div>
  );
}
