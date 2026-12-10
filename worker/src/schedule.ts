/**
 * The Worker's daily jobs, by cron. Must match the entries in wrangler.jsonc's triggers.
 * Kept out of index.ts: the runtime treats every named export of the main module as a handler, and
 * `wrangler dev` refuses to start if one is a plain value.
 */
export const LISTING_CHECKS_CRON = '40 5 * * *';
export const WATCH_DIGEST_CRON = '10 17 * * *';
