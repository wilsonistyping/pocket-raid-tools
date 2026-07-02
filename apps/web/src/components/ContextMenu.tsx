import { useEffect } from 'react';
import type { ReactNode } from 'react';
import { Sheet } from './Sheet.js';
import { usePointerKind } from '../responsive.js';

export interface MenuItem {
  label: string;
  onClick: () => void;
  /** Render with the danger (data-red) accent. */
  danger?: boolean;
  /** Leading icon (e.g. a BossIcon), rendered before the label. */
  icon?: ReactNode;
}

interface Props {
  x: number;
  y: number;
  title?: string;
  items: MenuItem[];
  onClose: () => void;
}

const ITEM_H = 30;
const MENU_W = 210;

/**
 * A small right-click context menu anchored at (x, y), clamped to the viewport. A transparent
 * backdrop closes it on any outside click / right-click; Escape also closes. Grayscale chrome,
 * square (DESIGN.md). On coarse pointers (opened via long-press, no cursor to anchor to) the same
 * items render as a bottom Sheet instead (RESPONSIVE.md #4.6).
 */
export function ContextMenu({ x, y, title, items, onClose }: Props) {
  const pointerKind = usePointerKind();

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => e.key === 'Escape' && onClose();
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [onClose]);

  if (pointerKind === 'coarse') {
    return (
      <Sheet label={title ?? 'Actions'} onClose={onClose}>
        <div className="ctxmenu-sheet">
          {title && <div className="ctxmenu-title">{title}</div>}
          {items.map((it, i) => (
            <button
              key={i}
              className={`ctxmenu-item${it.danger ? ' danger' : ''}${it.icon ? ' has-icon' : ''}`}
              onClick={() => {
                it.onClick();
                onClose();
              }}
            >
              {it.icon}
              {it.label}
            </button>
          ))}
        </div>
      </Sheet>
    );
  }

  const left = Math.min(x, window.innerWidth - MENU_W - 8);
  const itemH = items.some((it) => it.icon) ? 32 : ITEM_H;
  const estH = items.length * itemH + (title ? 26 : 0) + 8;
  const top = Math.min(y, window.innerHeight - estH - 8);

  return (
    <div
      className="ctxmenu-backdrop"
      onMouseDown={onClose}
      onContextMenu={(e) => {
        e.preventDefault();
        onClose();
      }}
    >
      <div className="ctxmenu" style={{ left, top }} onMouseDown={(e) => e.stopPropagation()}>
        {title && <div className="ctxmenu-title">{title}</div>}
        {items.map((it, i) => (
          <button
            key={i}
            className={`ctxmenu-item${it.danger ? ' danger' : ''}${it.icon ? ' has-icon' : ''}`}
            onClick={() => {
              it.onClick();
              onClose();
            }}
          >
            {it.icon}
            {it.label}
          </button>
        ))}
      </div>
    </div>
  );
}
