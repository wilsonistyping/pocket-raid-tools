/**
 * Arena art for the review maps, keyed by WCL `mapID` (the game's UiMap id).
 *
 * `toPixel` is the affine from fight-frame yards (the x, y the review payload carries) to image
 * pixels: `px = a*x + b*y + c`, `py = d*x + e*y + f`. It is measured against logged positions,
 * never guessed, so a map only gets an entry once its registration has been checked.
 */
export interface ReviewMapArt {
  /** Served from `apps/web/public`. */
  src: string;
  width: number;
  height: number;
  toPixel: [a: number, b: number, c: number, d: number, e: number, f: number];
}

export const REVIEW_MAPS: Record<number, ReviewMapArt> = {};

export function reviewMapFor(mapID: number | undefined): ReviewMapArt | undefined {
  return mapID === undefined ? undefined : REVIEW_MAPS[mapID];
}
