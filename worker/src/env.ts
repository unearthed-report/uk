/** Minimal Workers binding interfaces (avoids pulling in @cloudflare/workers-types). */
import type { AiLike } from './ai.ts';
import type { EmailBinding } from './email.ts';

export interface KVLike {
  get(key: string): Promise<string | null>;
  put(key: string, value: string, opts?: { expirationTtl?: number; metadata?: unknown }): Promise<void>;
  delete?(key: string): Promise<void>;
  list?<M = unknown>(opts: { prefix: string; cursor?: string; limit?: number }): Promise<{
    keys: { name: string; metadata?: M }[];
    list_complete: boolean;
    cursor?: string;
  }>;
}

export interface R2ObjectLike {
  body: ReadableStream;
  size: number;
  httpEtag: string;
  arrayBuffer(): Promise<ArrayBuffer>;
  text(): Promise<string>;
}
export interface R2Like {
  put(
    key: string,
    value: ArrayBuffer | Uint8Array | string,
    opts?: { httpMetadata?: { contentType?: string; cacheControl?: string }; customMetadata?: Record<string, string> },
  ): Promise<unknown>;
  get(key: string): Promise<R2ObjectLike | null>;
  head(key: string): Promise<unknown | null>;
  delete(key: string | string[]): Promise<void>;
  list?(opts: { prefix?: string; cursor?: string; limit?: number }): Promise<{ objects: { key: string }[]; truncated: boolean; cursor?: string }>;
}

export interface QueueLike<T> {
  send(body: T, opts?: { delaySeconds?: number }): Promise<void>;
}

/** Workers Analytics Engine dataset binding. */
export interface AnalyticsEngineLike {
  writeDataPoint(point: { blobs?: string[]; doubles?: number[]; indexes?: string[] }): void;
}

/** Workers rate limiting binding. */
export interface RateLimiterLike {
  limit(opts: { key: string }): Promise<{ success: boolean }>;
}

/** A queued web submission: the report ID; everything else is in R2 at submissions/<id>.json. */
export interface SubmissionMessage {
  id: string;
  /** GitHub writes it will take (pacing.ts); missing on messages from before pacing. */
  writes?: number;
  /** Its booked slot in GitHub's budget (ms since the epoch). */
  slotAt?: number;
  /** Real failures so far (not waits for a slot or a rate limit). */
  failures?: number;
}

export interface Env {
  /** Full URL of the site's online submission page, e.g. https://unearthed.org.uk/guides/submit/online/ */
  SUBMIT_PAGE: string;
  /** The git commit this Worker was deployed from (set by the deploy workflow). */
  GIT_COMMIT?: string;
  /** The release this Worker was deployed from, e.g. v2026.12.10.3 (set by the deploy workflow). */
  RELEASE_TAG?: string;
  /** This Worker's public origin, e.g. https://api.unearthed.org.uk. */
  API_URL?: string;
  /**
   * Where full-size photos are served, e.g. https://photos.unearthed.org.uk (the public bucket's
   * own domain, cached by Cloudflare). Unset: this Worker serves them at <API_URL>/photos/.
   */
  PHOTOS_URL?: string;
  /** `owner/name` of the data repository. */
  GITHUB_REPO: string;
  GITHUB_BASE_BRANCH?: string;
  /** Where data/ lives in the repository. */
  DATA_PATH?: string;
  GITHUB_APP_ID: string;
  GITHUB_CLIENT_ID: string;
  /** The submission App's slug: its pull requests are by <slug>[bot] (review-rules.ts). */
  SUBMIT_APP_SLUG?: string;
  /**
   * The review App (docs/apps/review-app.md), which alone posts the "Review rules" check. Set with
   * `wrangler secret put` and kept nowhere else, unlike the submission App's key.
   */
  REVIEW_APP_ID?: string;
  REVIEW_APP_PRIVATE_KEY?: string;
  /** The review App's webhook secret: GitHub signs each delivery with it. */
  REVIEW_WEBHOOK_SECRET?: string;
  /** Secrets */
  GITHUB_CLIENT_SECRET: string;
  GITHUB_APP_PRIVATE_KEY: string;
  SESSION_SECRET: string;
  /** KV: per-user daily limits and the hourly cap. */
  RATE_LIMIT?: KVLike;
  DAILY_LIMIT?: string;
  /** Submissions accepted per hour across everyone: a ceiling against floods, not GitHub's pace (pacing.ts). */
  HOURLY_LIMIT?: string;
  /** GitHub writes per hour the submission queue may use (pacing.ts). */
  GITHUB_WRITES_PER_HOUR?: string;
  /** GitHub accounts younger than this many days can't submit online (throwaway accounts); they can use the issue form. */
  MIN_ACCOUNT_DAYS?: string;
  /** KV: where each web submission is up to (queued → pull request → merged). */
  TRACKING: KVLike;
  /** R2, private: previews (previews/<sha256>.jpg) and queued jobs (submissions/<id>.json). Full-size photos used to be here too (photos/<sha256>.jpg). */
  PHOTOS: R2Like;
  /** R2, public: full-size photos only (<sha256>.jpg), served on PHOTOS_URL. Nothing else may go in it. */
  PUBLIC_PHOTOS: R2Like;
  /** Queue that opens the pull requests. */
  SUBMISSIONS: QueueLike<SubmissionMessage>;
  /** Listing lookups per account (they fetch marketplace pages for us). */
  LOOKUP_LIMIT?: RateLimiterLike;
  /** Analytics Engine: what people check with "Is it already on Unearthed?" (events.ts). */
  EVENTS?: AnalyticsEngineLike;
  /** Events per IP address (events.ts). */
  EVENT_LIMIT?: RateLimiterLike;
  /** Workers AI (ai.ts): optional; nothing depends on it. */
  AI?: AiLike;
  /** "0" turns AI off everywhere (the kill switch; repository variable AI_ENABLED). */
  AI_ENABLED?: string;
  /** AI Gateway the calls go through (caching, rate limit, daily budget). */
  AI_GATEWAY?: string;
  /** AI calls per day across everyone, at most. */
  AI_DAILY_CALLS?: string;
  /** KV: product embeddings for "similar products" (ai.ts). */
  AI_INDEX?: KVLike;
  /** AI suggestions per account (in /api/lookup). */
  SUGGEST_LIMIT?: RateLimiterLike;
  /** Analytics Engine: every request to a marketplace or the Wayback Machine, timed (lookups.ts). */
  LOOKUPS?: AnalyticsEngineLike;
  /** Days a web submission's pull request may wait for review before the hourly job opens a health issue (health.ts). Default 7. */
  REVIEW_ALERT_DAYS?: string;
  /** Counts of every logged event (src/log.ts). */
  METRICS?: AnalyticsEngineLike;
  /** eBay Browse API keys (secrets), optional: without them eBay listings are read from the page. */
  EBAY_CLIENT_ID?: string;
  EBAY_CLIENT_SECRET?: string;
  /** Cloudflare Email Service (email.ts): optional; nothing depends on it. */
  EMAIL?: EmailBinding;
  /** "0" turns email off (repository variable EMAIL_ENABLED). */
  EMAIL_ENABLED?: string;
  /** The sender, on the sending subdomain. */
  EMAIL_FROM?: string;
  /** Emails per day across everyone, at most. */
  EMAIL_DAILY_LIMIT?: string;
  /** KV: product watches and their addresses (watch.ts). */
  WATCHES?: KVLike;
  /** "Email me about this product" requests per IP address. */
  WATCH_LIMIT?: RateLimiterLike;
  /** The Discussions category (its slug) for "Discuss on GitHub" (discuss.ts). Default "products". */
  DISCUSSION_CATEGORY?: string;
  /** "Discuss on GitHub" requests per IP address. */
  DISCUSS_LIMIT?: RateLimiterLike;
  /** Where mail to contact@ is forwarded (secret; a verified Email Routing destination, infra/cloudflare.tf). */
  CONTACT_FORWARD_TO?: string;
}

export const siteOrigin = (env: Env) => new URL(env.SUBMIT_PAGE).origin;
export const apiOrigin = (env: Env) => (env.API_URL || 'https://api.unearthed.org.uk').replace(/\/+$/, '');
/** Where full-size photo links point: <origin>/<sha256>.jpg. */
export const photosOrigin = (env: Env) => (env.PHOTOS_URL || `${apiOrigin(env)}/photos`).replace(/\/+$/, '');
