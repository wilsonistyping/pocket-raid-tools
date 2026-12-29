export * from './types.js';
export * from './taxonomy.js';
export * from './normalize.js';
export * from './tiers.js';
export * from './phases.js';
export * from './deaths.js';
export * from './damageTaken.js';
export * from './bossAbilities.js';
export * from './trinkets.js';
export * from './bossAbilityDerive.js';
export * from './heroTalents.js';
export * from './summary.js';
export * from './talents.js';
export * from './mplusCompare.js';
export * from './kit.js';
export * from './playerDetails.js';
export * from './reviewTools.js';
export * from './positions.js';

/** Public paths shared by the landing page and its conditional GET handler. */
export const LANDING_SPLASH_URL =
  '/WoW_Midnight_12.1_CurseOfUlatek_TheVenomousAbyss_008.jpg';
/**
 * The part of the splash a portrait phone shows: the center 1152 x 1440 at full resolution, because
 * a 3x phone already enlarges the source. Rebuild it when the JPG changes, with Pillow 12.2:
 * `Image.open(jpg).crop((704, 0, 1856, 1440)).save(avif, quality=70, speed=2, subsampling='4:2:0', advanced={'tune': 'ssim'})`
 */
export const LANDING_SPLASH_PHONE_URL =
  '/WoW_Midnight_12.1_CurseOfUlatek_TheVenomousAbyss_008-phone.avif';
