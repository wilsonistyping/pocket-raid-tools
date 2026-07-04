import type { ReactNode } from 'react';

/**
 * One entry in the section nav (the `nav` slot descriptor, RESPONSIVE.md #4.2). Sections register
 * here once and appear in every presentation: the context-bar seg on desktop/tablet and the phone
 * bottom tab bar render from the same list, so a new section needs no responsive work.
 */
export interface SectionDef {
  key: string;
  label: string;
  /** Compact label for the bottom bar (defaults to `label`). */
  short?: string;
  /** Small monochrome inline-SVG glyph (currentColor); required by the bottom bar. */
  icon?: ReactNode;
}

interface Props {
  items: SectionDef[];
  active: string;
  onSelect: (key: string) => void;
  /** 'seg' = the context-bar segmented control (desktop/tablet); 'bottombar' = phone tab bar. */
  variant: 'seg' | 'bottombar';
  /** Seg only: use the `short` labels (tablet, where the context bar is tight). */
  compact?: boolean;
}

/** The `nav` slot, rendered as a seg or the phone bottom tab bar from one descriptor list. */
export function SectionNav({ items, active, onSelect, variant, compact }: Props) {
  if (variant === 'bottombar') {
    return (
      <nav className="bottomnav" aria-label="Sections">
        {items.map((s) => (
          <button
            key={s.key}
            className={active === s.key ? 'is-active' : ''}
            onClick={() => onSelect(s.key)}
            aria-current={active === s.key ? 'page' : undefined}
          >
            {s.icon}
            <span>{s.short ?? s.label}</span>
          </button>
        ))}
      </nav>
    );
  }
  return (
    <div className="seg ctx-tabs">
      {items.map((s) => (
        <button
          key={s.key}
          className={active === s.key ? 'is-active' : ''}
          onClick={() => onSelect(s.key)}
          title={compact ? s.label : undefined}
        >
          {compact ? (s.short ?? s.label) : s.label}
        </button>
      ))}
    </div>
  );
}
