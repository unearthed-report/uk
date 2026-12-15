/**
 * How long a "no problems found" check counts as current; after that it shows its age. Used by the
 * model, the pages and the browser's "Is it already on Unearthed?" box. No heavy imports.
 */
import { describeDuration } from './duration.ts';

export const CHECK_CURRENT_DAYS = 365;

/** The same, in words: "a year". */
export const CHECK_CURRENT_FOR = describeDuration(CHECK_CURRENT_DAYS * 86_400);
