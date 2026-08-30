import { useState } from 'react';
import { iconUrl } from '../wow.js';
import { COLOR, ICON } from '../tokens.js';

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
 *
 * The art is wrapped in a square clip and zoomed slightly (`spell-icon-art`) so the icon's
 * own rounded/beveled border art is cropped away — leaving a clean square edge that suits
 * the angular design (DESIGN.md §1).
 */
export function SpellIcon({
  slug,
  size = ICON.md,
  title,
  fallbackColor = COLOR.iconFallback,
  className,
}: Props) {
  const [broken, setBroken] = useState(false);
  const wrapStyle = { width: size, height: size } as const;

  if (!slug || broken) {
    return (
      <span
        className={`spell-icon spell-icon--fallback ${className ?? ''}`}
        style={{ ...wrapStyle, background: fallbackColor }}
        title={title}
        aria-label={title}
      >
        {title?.[0]?.toUpperCase() ?? '?'}
      </span>
    );
  }

  return (
    <span className={`spell-icon ${className ?? ''}`} style={wrapStyle} title={title}>
      <img
        className="spell-icon-art"
        src={iconUrl(slug)}
        alt={title ?? ''}
        loading="lazy"
        draggable={false}
        onError={() => setBroken(true)}
      />
    </span>
  );
}
