import { useState } from 'react';
import { bossIconUrls } from '../wow.js';
import { ICON } from '../tokens.js';

interface Props {
  /** WCL encounterID — keys the RPGLogs boss-art URL. */
  encounterID: number;
  /** Boss name, for the tooltip + the fallback glyph. */
  name?: string;
  /** Square edge length in px. */
  size?: number;
  className?: string;
}

/**
 * A boss/encounter icon from the RPGLogs CDN, trying each candidate URL in order (WCL art,
 * then the curated dungeon fallback) and degrading to a grayscale square (the boss name's
 * first letter) when all are missing or 404. Mirrors `SpellIcon`, but the fallback stays
 * **grayscale chrome** — boss identity is carried by the art itself, so a colored fallback would
 * read as data that isn't there (DESIGN.md §2).
 */
export function BossIcon({ encounterID, name, size = ICON.lg, className }: Props) {
  const [urlIdx, setUrlIdx] = useState(0);
  const urls = bossIconUrls(encounterID);
  const wrapStyle = { width: size, height: size } as const;
  const cls = `boss-icon ${className ?? ''}`;

  if (urlIdx >= urls.length || !encounterID) {
    return (
      <span className={`${cls} boss-icon--fallback`} style={wrapStyle} title={name} aria-label={name}>
        {name?.[0]?.toUpperCase() ?? '?'}
      </span>
    );
  }

  return (
    <span className={cls} style={wrapStyle} title={name}>
      <img
        className="boss-icon-art"
        src={urls[urlIdx]}
        alt={name ?? ''}
        loading="lazy"
        draggable={false}
        onError={() => setUrlIdx((i) => i + 1)}
      />
    </span>
  );
}
