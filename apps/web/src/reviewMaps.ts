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

export const REVIEW_MAPS: Record<number, ReviewMapArt> = {
  /*
   * 2610 The Coiled Altar (Ula'tek). Blizzard's own UI map art, retail 12.1.5.70961: UiMapXMapArt
   * 3413 -> UiMapArt 2106, UiMapArtTile FileDataIDs 7775999, 7776018 to 7776028 (4 x 3 tiles,
   * 1002 x 668). Cropped to native pixels u 331..671, v 66..306 and upscaled 6x (about 1.16 yd per
   * native pixel, so it is soft by design).
   * toPixel is analytic from UiMapAssignment 69578/69579 Region (world X 980..1755, world Y
   * -581.25..581.25), with WCL x = -world Y and y = world X: +x is screen right (east), +y is
   * screen up (north). The x sign was settled on the one-sided floors 2608 and 2609. Checked
   * against two Mythic pulls: the stone platform centroid sits within 1 yd of the emitter ring
   * centre, 99.7% or more of Stage One, intermission and Stage Three samples land on the
   * platform, all 8 emitters sit 15.5 yd (sd 1.8) beyond its edge on venom, and the minimap
   * render agrees with the venom edges to 1 to 4 yd on the axes.
   */
  2610: {
    src: '/maps/2610.webp',
    width: 2040,
    height: 1440,
    toPixel: [5.171613, 0, 1020, 0, -5.171613, 8680.1806],
  },
};

export function reviewMapFor(mapID: number | undefined): ReviewMapArt | undefined {
  return mapID === undefined ? undefined : REVIEW_MAPS[mapID];
}
