// The numbers of Phase D (pictures and video made by the app), in one place for main and the renderer. The server has its own copy
// (cms-worker/src/media-spec.js) and checks every file again; test/media.test.ts reads that file and fails when the two differ.
// Pure: no Node or DOM.

export type PictureSpec = { maxSide: number; maxBytes: number; minWidth: number };
export type ConvertKind = 'cover' | 'inline' | 'hero' | 'page' | 'author' | 'poster';

/** Budgets in bytes (250 KB = 250,000). `author` keeps the profile route's own limit of 120 KiB. */
export const PICTURE_SPECS: Readonly<Record<ConvertKind, PictureSpec>> = Object.freeze({
  cover: Object.freeze({ maxSide: 1400, maxBytes: 250_000, minWidth: 600 }),
  inline: Object.freeze({ maxSide: 1400, maxBytes: 250_000, minWidth: 600 }),
  hero: Object.freeze({ maxSide: 1920, maxBytes: 250_000, minWidth: 1280 }),
  page: Object.freeze({ maxSide: 1920, maxBytes: 250_000, minWidth: 1280 }),
  author: Object.freeze({ maxSide: 512, maxBytes: 120 * 1024, minWidth: 256 }),
  poster: Object.freeze({ maxSide: 1280, maxBytes: 150_000, minWidth: 320 }),
});

/** Quality ladder (WebP, 0 to 100): the first that fits the budget; never under the floor. */
export const QUALITY_LADDER: readonly number[] = Object.freeze([86, 82, 78, 74, 70, 66, 62, 60]);
export const QUALITY_FLOOR = 60;
/** The size steps taken, 10% each, only when the floor still does not fit the budget. */
export const SHRINK_STEP = 0.9;
/** The picture is held to this structural similarity (SSIM, luma) against the original at the same size; below it the
 * person is told some detail is softer (the picture is still accepted when it fits the budget). */
export const SSIM_GATE = 0.985;

/** A hero or page picture is a banner: width over height between these (cms-worker media-spec.js BANNER_RATIO). */
export const BANNER_RATIO = Object.freeze({ min: 1.3, max: 2.4 });

/** Video of a post (cms-worker media-spec.js MEDIA_KINDS). */
export const VIDEO_MAX_BYTES = 8_000_000;
export const CAPTIONS_MAX_BYTES = 100_000;
export const VIDEO_HEIGHTS = Object.freeze([720, 480] as const);
export type VideoHeight = (typeof VIDEO_HEIGHTS)[number];
