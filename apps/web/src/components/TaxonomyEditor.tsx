import { useEffect, useRef, useState } from 'react';
import type { AbilityDef, SpellCandidate } from '@raid/core';
import { api } from '../api.js';
import { SpellIcon } from './SpellIcon.js';

interface Props {
  onClose: () => void;
  /** Called once on close if the taxonomy changed, so the parent reloads the timeline. */
  onChanged: () => void;
}

/**
 * M1.5 "add ability" modal. Search a trusted spell database (Wowhead) by name (→ candidates)
 * or by spell id (→ one match), disambiguate via the live Wowhead tooltip on hover, and add
 * the spell you want. Adds are intentionally left uncategorized — they land in a "Custom
 * added" group, separate from the curated defensive/offensive/utility taxonomy.
 */
export function TaxonomyEditor({ onClose, onChanged }: Props) {
  const [query, setQuery] = useState('');
  const [results, setResults] = useState<SpellCandidate[]>([]);
  const [searching, setSearching] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [custom, setCustom] = useState<AbilityDef[]>([]);
  // Every tracked spell id (any category) — to stop an "add" from silently overwriting a
  // curated seed entry's category. Custom ids are a subset, shown in the removable list.
  const [trackedIds, setTrackedIds] = useState<Set<number>>(new Set());
  const [changed, setChanged] = useState(false);
  const inputRef = useRef<HTMLInputElement>(null);

  // Load the taxonomy (so we can show/remove custom adds + flag already-tracked results).
  useEffect(() => {
    api
      .abilities()
      .then((all) => {
        setCustom(all.filter((a) => a.category === 'custom'));
        setTrackedIds(new Set(all.map((a) => a.id)));
      })
      .catch(() => {});
    inputRef.current?.focus();
  }, []);

  // Debounced search on the typed query (handles both name and numeric-id queries server-side).
  useEffect(() => {
    const q = query.trim();
    if (!q) {
      setResults([]);
      setSearching(false);
      return;
    }
    setSearching(true);
    const t = setTimeout(async () => {
      try {
        const r = await api.searchSpells(q);
        setResults(r);
        setError(null);
      } catch (e) {
        setError(e instanceof Error ? e.message : String(e));
        setResults([]);
      } finally {
        setSearching(false);
      }
    }, 300);
    return () => clearTimeout(t);
  }, [query]);

  // Re-scan Wowhead tooltips as results/custom rows change (power.js in index.html).
  useEffect(() => {
    window.$WowheadPower?.refreshLinks?.();
  });

  function close() {
    if (changed) onChanged();
    onClose();
  }
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => e.key === 'Escape' && close();
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [changed]);

  const customIds = new Set(custom.map((a) => a.id));

  async function add(s: SpellCandidate) {
    const def: AbilityDef = { id: s.id, name: s.name, category: 'custom', icon: s.icon };
    setCustom((prev) => [...prev, def].sort((a, b) => a.name.localeCompare(b.name)));
    setTrackedIds((prev) => new Set(prev).add(s.id));
    setChanged(true);
    try {
      await api.saveAbility(def);
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
      setCustom((prev) => prev.filter((a) => a.id !== s.id));
    }
  }

  async function remove(def: AbilityDef) {
    setCustom((prev) => prev.filter((a) => a.id !== def.id));
    setTrackedIds((prev) => {
      const next = new Set(prev);
      next.delete(def.id);
      return next;
    });
    setChanged(true);
    try {
      await api.deleteAbility(def.id);
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
      setCustom((prev) => [...prev, def].sort((a, b) => a.name.localeCompare(b.name)));
    }
  }

  return (
    <div className="modal-backdrop" onMouseDown={close}>
      <div className="modal tax" onMouseDown={(e) => e.stopPropagation()}>
        <header className="tax-head">
          <div className="tax-title">Add ability</div>
          <button className="tax-close" onClick={close} title="Close (Esc)">
            ✕
          </button>
        </header>

        <div className="tax-tools">
          <input
            ref={inputRef}
            className="tax-search"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            placeholder="Search a spell by name, or paste a spell ID…"
            spellCheck={false}
          />
        </div>
        <p className="tax-note">
          Looked up live from Wowhead. Hover a result to confirm it's the right spell, then add it —
          it goes into your <strong>Custom added</strong> group, uncategorized.
        </p>

        {error && <div className="banner error tax-banner">{error}</div>}

        <div className="tax-body">
          {query.trim() && (
            <>
              {searching && <div className="tax-empty">Searching…</div>}
              {!searching && results.length === 0 && (
                <div className="tax-empty">No spells match “{query.trim()}”.</div>
              )}
              {results.map((s) => {
                const isCustom = customIds.has(s.id);
                const already = trackedIds.has(s.id);
                return (
                  <div className="tax-row" key={s.id}>
                    <SpellIcon slug={s.icon} size={28} title={s.name} fallbackColor="#3a4150" />
                    <div className="tax-row-main">
                      <a
                        className="tax-name"
                        href={`https://www.wowhead.com/spell=${s.id}`}
                        target="_blank"
                        rel="noreferrer"
                        data-wowhead={`spell=${s.id}`}
                      >
                        {s.name}
                      </a>
                      <span className="tax-meta">
                        <span className="tax-casts">#{s.id}</span>
                        {s.description && <span className="tax-desc">{s.description}</span>}
                      </span>
                    </div>
                    <button className="tax-add" disabled={already} onClick={() => void add(s)}>
                      {isCustom ? 'Added' : already ? 'Tracked' : 'Add'}
                    </button>
                  </div>
                );
              })}
            </>
          )}

          {custom.length > 0 && (
            <div className="tax-custom">
              <div className="tax-section">Custom added ({custom.length})</div>
              {custom.map((d) => (
                <div className="tax-row" key={d.id}>
                  <SpellIcon slug={d.icon} size={24} title={d.name} fallbackColor="#3a4150" />
                  <div className="tax-row-main">
                    <a
                      className="tax-name"
                      href={`https://www.wowhead.com/spell=${d.id}`}
                      target="_blank"
                      rel="noreferrer"
                      data-wowhead={`spell=${d.id}`}
                    >
                      {d.name}
                    </a>
                    <span className="tax-meta">
                      <span className="tax-casts">#{d.id}</span>
                    </span>
                  </div>
                  <button className="tax-del" onClick={() => void remove(d)} title="Remove">
                    ✕
                  </button>
                </div>
              ))}
            </div>
          )}

          {!query.trim() && custom.length === 0 && (
            <div className="tax-empty">Search above to add an ability to track.</div>
          )}
        </div>
      </div>
    </div>
  );
}
