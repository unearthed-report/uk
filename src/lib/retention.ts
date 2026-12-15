/**
 * How long the API Worker keeps things. The Worker sets these as expiry times, and the privacy page
 * (src/pages/about/privacy.astro) words them with describeDuration, so the two can't disagree.
 * All in seconds.
 */
const HOUR = 3_600;
const DAY = 86_400;

export const RETENTION = {
  /** A sign-in (worker/src/index.ts). */
  session: 2 * HOUR,
  /** The short record of a finished submission, for "Your submissions" (worker/src/tracking.ts). */
  finishedSubmission: 365 * DAY,
  /** A closed, unpublished submission's full-size photos, before deletion (worker/src/tracking.ts, cleanup.ts). */
  rejectedPhotos: 7 * DAY,
  /** The email address for updates about a submission, at most (worker/src/notify.ts). */
  submissionEmail: 120 * DAY,
  /** Per-account counts that limit submissions (worker/src/capacity.ts). */
  submissionCounts: 2 * DAY,
  /** An unconfirmed product watch's address (worker/src/watch.ts). */
  unconfirmedWatch: 2 * DAY,
  /** The hashed sender of an email to the contact address, to auto-reply at most once (worker/src/contact.ts). */
  contactReply: 7 * DAY,
} as const;

export { describeDuration } from './duration.ts';
