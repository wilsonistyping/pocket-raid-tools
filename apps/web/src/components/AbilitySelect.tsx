import { useEffect, useRef, useState } from 'react';
import { SpellIcon } from './SpellIcon.js';
import { ICON } from '../tokens.js';
import { onEscape } from './escape.js';

/** Option-row icon edge: the square spans the full row height (rows have no vertical padding).
 *  Keep in sync with `.iconselect-noicon` in styles.css. */
const OPT_ICON = ICON.lg;
/** Smaller icon used in the trigger (closed control). */
const TRIGGER_ICON = ICON.sm;
/** How many selected icons to show in the trigger before collapsing to a count. */
const MAX_TRIGGER_ICONS = 4;

export interface AbilitySource {
  id: number;
  name: string;
  icon?: string;
  count: number;
}

interface Props {
  /** Selected ability ids; empty = any ability (no filter). */
  value: Set<number>;
  sources: AbilitySource[];
  onChange: (next: Set<number>) => void;
}

/**
 * Icon-aware, multi-select replacement for a native <select> on the deaths "Killed by" filter. A
 * native <option> can't render an image, so this shows each killing-blow ability with the same
 * SpellIcon system the death rows and pre-death strip use. Selecting toggles an ability and keeps
 * the popover open (multi-select); "Any ability" clears the selection. Grayscale chrome, square,
 * closes on outside-click / Esc (DESIGN.md).
 */
export function AbilitySelect({ value, sources, onChange }: Props) {
  const [open, setOpen] = useState(false);
  const rootRef = useRef<HTMLDivElement>(null);
  const triggerRef = useRef<HTMLButtonElement>(null);

  useEffect(() => {
    if (!open) return;
    const onDown = (e: MouseEvent) => {
      if (!rootRef.current?.contains(e.target as Node)) setOpen(false);
    };
    const removeEscape = onEscape(() => {
      setOpen(false);
      if (rootRef.current?.contains(document.activeElement)) triggerRef.current?.focus();
    });
    document.addEventListener('mousedown', onDown);
    return () => {
      document.removeEventListener('mousedown', onDown);
      removeEscape();
    };
  }, [open]);

  // Selected abilities present in the current scope (drives the trigger summary).
  const selected = sources.filter((s) => value.has(s.id));

  function toggle(id: number) {
    const next = new Set(value);
    next.has(id) ? next.delete(id) : next.add(id);
    onChange(next);
  }

  return (
    <div className="iconselect" ref={rootRef}>
      <button
        ref={triggerRef}
        type="button"
        className="iconselect-trigger"
        aria-haspopup="listbox"
        aria-expanded={open}
        onClick={() => setOpen((o) => !o)}
      >
        {selected.length === 0 ? (
          <span className="iconselect-label iconselect-any">Any ability</span>
        ) : selected.length === 1 ? (
          <>
            <SpellIcon slug={selected[0]!.icon} size={TRIGGER_ICON} title={selected[0]!.name} />
            <span className="iconselect-label">{selected[0]!.name}</span>
            <span className="iconselect-count">{selected[0]!.count}</span>
          </>
        ) : (
          <>
            <span className="iconselect-trigicons">
              {selected.slice(0, MAX_TRIGGER_ICONS).map((s) => (
                <SpellIcon key={s.id} slug={s.icon} size={TRIGGER_ICON} title={s.name} />
              ))}
            </span>
            <span className="iconselect-label">{selected.length} abilities</span>
          </>
        )}
        <span className="iconselect-caret" aria-hidden>
          ▾
        </span>
      </button>

      {open && (
        <ul className="iconselect-menu" role="listbox" aria-multiselectable="true">
          <li role="option" aria-selected={selected.length === 0}>
            <button
              type="button"
              className={`iconselect-opt${selected.length === 0 ? ' is-active' : ''}`}
              onClick={() => onChange(new Set())}
            >
              <span className="iconselect-noicon" aria-hidden />
              <span className="iconselect-label">Any ability</span>
            </button>
          </li>
          {sources.map((s) => {
            const on = value.has(s.id);
            return (
              <li key={s.id} role="option" aria-selected={on}>
                <button
                  type="button"
                  className={`iconselect-opt${on ? ' is-active' : ''}`}
                  onClick={() => toggle(s.id)}
                >
                  <SpellIcon slug={s.icon} size={OPT_ICON} title={s.name} />
                  <span className="iconselect-label">{s.name}</span>
                  <span className="iconselect-count">{s.count}</span>
                  <span className="iconselect-check" aria-hidden>
                    {on ? '✓' : ''}
                  </span>
                </button>
              </li>
            );
          })}
        </ul>
      )}
    </div>
  );
}
