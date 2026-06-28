import { useEffect } from 'react';

export interface MenuItem {
  label: string;
  onClick: () => void;
  /** Render with the danger (data-red) accent. */
  danger?: boolean;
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
 * square (DESIGN.md).
 */
export function ContextMenu({ x, y, title, items, onClose }: Props) {
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => e.key === 'Escape' && onClose();
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [onClose]);

  const left = Math.min(x, window.innerWidth - MENU_W - 8);
  const estH = items.length * ITEM_H + (title ? 26 : 0) + 8;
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
            className={`ctxmenu-item${it.danger ? ' danger' : ''}`}
            onClick={() => {
              it.onClick();
              onClose();
            }}
          >
            {it.label}
          </button>
        ))}
      </div>
    </div>
  );
}
