/**
 * Limits on evidence photos, shared by the online form (src/scripts/submit-online.ts), the API
 * Worker (worker/src/submission.ts), the photo tools (scripts/lib/images.ts) and the pages that
 * describe them. No imports, so the browser, Node and the Worker can all use it.
 */

/** The most photos one submission can have. */
export const MAX_PHOTOS = 12;

/** Photos are shrunk so their longest side is at most this many pixels. */
export const MAX_EDGE = 2000;
