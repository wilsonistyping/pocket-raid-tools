import { useReducer } from 'react';
import { iconUrl, journalBossPortraitUrls, npcDisplayThumbUrl } from '../wow.js';
import { ICON } from '../tokens.js';

// URLs whose fetch 404'd (both mob-art CDN schemes have partial coverage). Module-level so the
// verdict is shared and a remounting hover card doesn't re-fire the failing requests.
const failedSrcs = new Set<string>();

/**
 * Placeholder for mobs with no art anywhere: a WoW boar portrait, rendered grayscale/dimmed by
 * `.boss-icon--placeholder` so it reads as chrome, not as the creature's identity (DESIGN.md §2).
 */
const PLACEHOLDER_SRC = iconUrl('ability_hunter_pet_boar');

/**
 * Mob/boss art that walks a list of candidate URLs (art hosting for creatures is inconsistent),
 * degrading to the grayscale boar placeholder — and to the name's first letter only if even that
 * fails to load. Reuses the BossIcon CSS for the same square treatment.
 */
function CandidateIcon({
  srcs,
  name,
  size,
  className,
}: {
  srcs: string[];
  name?: string;
  size: number;
  className?: string;
}) {
  const [, bump] = useReducer((c: number) => c + 1, 0);
  const wrapStyle = { width: size, height: size } as const;
  const cls = `boss-icon ${className ?? ''}`;
  const src = [...srcs, PLACEHOLDER_SRC].find((s) => !failedSrcs.has(s));

  if (!src) {
    return (
      <span className={`${cls} boss-icon--fallback`} style={wrapStyle} title={name} aria-label={name}>
        {name?.[0]?.toUpperCase() ?? '?'}
      </span>
    );
  }

  return (
    <span
      className={src === PLACEHOLDER_SRC ? `${cls} boss-icon--placeholder` : cls}
      style={wrapStyle}
      title={name}
    >
      <img
        className="boss-icon-art"
        src={src}
        alt={name ?? ''}
        loading="lazy"
        draggable={false}
        onError={() => {
          failedSrcs.add(src);
          bump();
        }}
      />
    </span>
  );
}

interface NpcProps {
  /** WCL's curated icon slug for the creature (SegmentEnemy.icon); most trash mobs have none. */
  iconSlug?: string;
  /** Model display id from the MDT join (SegmentEnemy.displayId) — keys the portrait thumb. */
  displayId?: number;
  /** Mob name, for the tooltip + the fallback glyph. */
  name?: string;
  /** Square edge length in px. */
  size?: number;
  className?: string;
}

/**
 * An NPC/mob icon: WCL's per-creature curation first (a Wowhead-CDN slug carried on the report
 * payload), then the model-viewer portrait thumb via the MDT display id, then the letter badge.
 * The thumb is never keyed by `gameID` — that CDN uses display ids, and a creature-id lookup
 * shows an unrelated mob whenever the numbers collide (verified live 2026-07-19).
 */
export function NpcIcon({ iconSlug, displayId, name, size = ICON.sm, className }: NpcProps) {
  const srcs = [
    ...(iconSlug ? [iconUrl(iconSlug)] : []),
    ...(displayId ? [npcDisplayThumbUrl(displayId)] : []),
  ];
  return <CandidateIcon srcs={srcs} name={name} size={size} className={className} />;
}

/**
 * A dungeon boss portrait from Wowhead's journal art, keyed by boss NAME — the rpglogs boss CDN
 * (BossIcon) keys on WCL encounter ids, and an M+ segment's `encounterID` is a JOURNAL id, which
 * that CDN rejects (verified live: 403).
 */
export function JournalBossIcon({
  name,
  size = ICON.sm,
  className,
}: {
  name: string;
  size?: number;
  className?: string;
}) {
  return <CandidateIcon srcs={journalBossPortraitUrls(name)} name={name} size={size} className={className} />;
}
