import { useState } from 'react';
import { iconUrl } from '../wow.js';

interface Props {
  /** WoW icon slug (e.g. "spell_holy_divineshield"). */
  slug?: string;
  /** Square edge length in px. */
  size?: number;
  /** Accessible/tooltip text. */
  title?: string;
  /** Badge background + border tint when the icon is missing or 404s. */
  fallbackColor?: string;
  className?: string;
}

/**
 * A WoW spell/class icon from the Wowhead CDN, degrading to a colored badge (first letter
 * of the title) when the slug is absent or the image fails to load.
 */
export function SpellIcon({ slug, size = 22, title, fallbackColor = '#3a4150', className }: Props) {
  const [broken, setBroken] = useState(false);
  const style = { width: size, height: size } as const;

  if (!slug || broken) {
    return (
      <span
        className={`spell-icon spell-icon--fallback ${className ?? ''}`}
        style={{ ...style, background: fallbackColor }}
        title={title}
        aria-label={title}
      >
        {title?.[0]?.toUpperCase() ?? '?'}
      </span>
    );
  }

  return (
    <img
      className={`spell-icon ${className ?? ''}`}
      style={style}
      src={iconUrl(slug)}
      width={size}
      height={size}
      alt={title ?? ''}
      title={title}
      loading="lazy"
      draggable={false}
      onError={() => setBroken(true)}
    />
  );
}
