import { useReducer } from 'react';
import { iconUrl, journalBossPortraitUrls } from '../wow.js';

// URLs whose fetch 404'd (both mob-art CDN schemes have partial coverage). Module-level so the
// verdict is shared and a remounting hover card doesn't re-fire the failing requests.
const failedSrcs = new Set<string>();

/**
 * Mob/boss art that walks a list of candidate URLs (art hosting for creatures is inconsistent),
 * degrading to a grayscale square (the name's first letter) when every candidate fails. Mob
 * identity lives in the art, so the fallback stays grayscale chrome (DESIGN.md §2); reuses the
 * BossIcon CSS for the same square treatment.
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
  const src = srcs.find((s) => !failedSrcs.has(s));

  if (!src) {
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
  /** Mob name, for the tooltip + the fallback glyph. */
  name?: string;
  /** Square edge length in px. */
  size?: number;
  className?: string;
}

/**
 * An NPC/mob icon from WCL's per-creature curation (a Wowhead-CDN slug carried on the report
 * payload). Mobs WCL left generic get the letter badge — deliberately NOT the model-viewer
 * thumb CDN, which is keyed by display id, not creature id, so a `gameID`-keyed lookup shows
 * an unrelated creature whenever the numbers collide (verified live 2026-07-19).
 */
export function NpcIcon({ iconSlug, name, size = 20, className }: NpcProps) {
  return (
    <CandidateIcon srcs={iconSlug ? [iconUrl(iconSlug)] : []} name={name} size={size} className={className} />
  );
}

/**
 * A dungeon boss portrait from Wowhead's journal art, keyed by boss NAME — the rpglogs boss CDN
 * (BossIcon) keys on WCL encounter ids, and an M+ segment's `encounterID` is a JOURNAL id, which
 * that CDN rejects (verified live: 403).
 */
export function JournalBossIcon({
  name,
  size = 20,
  className,
}: {
  name: string;
  size?: number;
  className?: string;
}) {
  return <CandidateIcon srcs={journalBossPortraitUrls(name)} name={name} size={size} className={className} />;
}
