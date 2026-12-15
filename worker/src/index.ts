/**
 * Unearthed API (Cloudflare Worker) on api.unearthed.org.uk.
 *
 *   GET  /auth/login               → GitHub sign-in (the site's "Sign in with GitHub" button links here)
 *   GET  /auth/callback            → back from GitHub; redirects to the site with a session token in the URL fragment
 *   GET  /api/me                   → who is signed in
 *   GET  /api/me/submissions       → the signed-in person's web submissions and pull requests
 *   POST /api/lookup               → { url } → marketplace, listing ID, whether it's recorded, details from the page,
 *                                    and optional AI suggestions from the page's title (ai.ts)
 *   GET  /api/status               → { open, reason?, message?, fallbackUrl }: can we take submissions right now?
 *   POST /api/submit               → multipart: `data` (JSON), `photos` and `previews` (JPEGs, in order) → 202, queued
 *   GET  /api/submissions          → every submission still in progress (queued, waiting, failed, open pull request)
 *   GET  /api/submissions/<id>     → one submission's progress
 *   GET  /photos/<sha256>.jpg      → a full-size evidence photo (older links; new ones point at PHOTOS_URL, see photos.ts)
 *   GET  /api/version              → { commit, release }: what's deployed (the deploy workflow compares commits; the site's footer shows the release)
 *   GET  /api/health               → when each cron job last ran; 503 if one is late (health.ts, the Health workflow)
 *   POST /api/events/listing-check → a beacon from "Is it already on Unearthed?": outcome and website, never the link (events.ts)
 *   POST /api/github/webhook       → the review App's webhooks (signed by GitHub): post the "Review rules" check (review-rules.ts)
 *
 * Queue consumer: opens the pull request for each submission, paced to GitHub's limits (see jobs.ts
 * and pacing.ts).
 * Cron: hourly, refreshes the state of open submission pull requests, deletes the photos of ones
 * closed without merging (see cleanup.ts) and moves old photos to the public bucket (photos.ts);
 * daily, checks every recorded listing and commits what changed (see checks.ts). Hourly too, embeds new
 * products for "similar description" matches (ai.ts), and checks open pull requests against the
 * review rules (review-rules.ts).
 *
 * The GitHub user token is only used to read who signed in, then thrown away. Pull requests are
 * opened by the GitHub App, with the user as co-author of its commit so they're credited.
 */
import { checkOpenPullRequests, reviewOptions, reviewToken, webhookRequest } from './review-rules.ts';
import { errorText, gauge, log, setupLogging } from './log.ts';
import { lookUpListing } from '../../scripts/lib/marketplaces/index.ts';
import { randomSuffix } from '../../scripts/lib/scaffold.ts';
import type { WorkerData } from '../../scripts/lib/worker-data.ts';
import { parseListingUrl } from '../../src/lib/marketplaces.ts';
import data from './generated/data.json' with { type: 'json' };
import { apiOrigin, siteOrigin, type Env, type SubmissionMessage } from './env.ts';
import { MESSAGES, accountOldEnough, accountTooNewMessage, capacity, fallbackUrl, recordSubmission, underAccountLimit } from './capacity.ts';
import { DISCUSSION_PERMISSIONS, GitHubError, installationToken, pullRequestsBy, readFile, githubFields } from './github.ts';
import { discussRequest } from './discuss.ts';
import { runListingChecks } from './checks.ts';
import { removeUnpublishedPhotos } from './cleanup.ts';
import { acceptSubmission, handleMessage } from './jobs.ts';
import { movePhotosToPublicBucket, servePhoto } from './photos.ts';
import { listingCheck } from './events.ts';
import { aiEnabled, refreshProductEmbeddings, suggest as aiSuggest, type Suggestion } from './ai.ts';
import { productCandidates } from './product-index.ts';
import { lookupContext } from './lookups.ts';
import { stripJpegMetadata } from './jpeg.ts';
import { LIMITS, SubmissionError, checkSubmission, lookupListing, submissionSchema, type RepoReader } from './submission.ts';
import { sign, verify, verifySession, type Session } from './tokens.ts';
import { healthRequest, raiseProblems, recordRuns } from './health.ts';
import { activeRecords, getRecord, inProgressFor, measureInProgress, refreshSome, toPublic, userRecords, type SubmissionRecord } from './tracking.ts';
import { emailEnabled, isEmail, normaliseEmail } from './email.ts';
import { handleContactEmail, type IncomingEmail } from './contact.ts';
import { notifySubmitter, rememberAddress, stopSubmissionEmails } from './notify.ts';
import { confirmRequest, productsFromSite, sendWatchDigest, stopRequest, watchRequest } from './watch.ts';
import { LISTING_CHECKS_CRON, WATCH_DIGEST_CRON } from './schedule.ts';
import { RETENTION } from '../../src/lib/retention.ts';

const DATA = data as WorkerData;
const SESSION_TTL = RETENTION.session;
const STATE_COOKIE = 'unearthed_oauth_state';

type Handler = (req: Request, env: Env, url: URL) => Promise<Response>;

function json(body: unknown, status = 200, headers: HeadersInit = {}): Response {
  return new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json; charset=utf-8', ...headers } });
}
const fail = (status: number, code: string, message: string, fallback?: string) =>
  json({ error: { code, message, ...(fallback && { fallbackUrl: fallback }) } }, status);

/**
 * On every response. The API serves JSON, redirects and photos, never pages, so it allows nothing
 * to load or frame it. Photos may be embedded anywhere (reports are meant to be shared); the rest
 * only by the site (same-site).
 */
function secure(res: Response, opts: { photo: boolean }): Response {
  const h = new Headers(res.headers);
  h.set('Strict-Transport-Security', 'max-age=31536000');
  h.set('X-Content-Type-Options', 'nosniff');
  h.set('Referrer-Policy', 'no-referrer');
  h.set('Content-Security-Policy', "default-src 'none'; frame-ancestors 'none'; base-uri 'none'; form-action 'none'");
  h.set('X-Frame-Options', 'DENY');
  h.set('Cross-Origin-Resource-Policy', opts.photo ? 'cross-origin' : 'same-site');
  return new Response(res.body, { status: res.status, statusText: res.statusText, headers: h });
}

function cors(env: Env, res: Response): Response {
  const h = new Headers(res.headers);
  h.set('Access-Control-Allow-Origin', siteOrigin(env));
  h.set('Access-Control-Allow-Headers', 'Authorization, Content-Type');
  h.set('Access-Control-Allow-Methods', 'GET, POST, OPTIONS');
  h.set('Access-Control-Max-Age', '86400');
  h.set('Vary', 'Origin');
  return new Response(res.body, { status: res.status, headers: h });
}

/**
 * Pages sign-in may return to besides the online form, relative to it (SUBMIT_PAGE is
 * <site>/guides/submit/online/). A fixed list, never an address from the request.
 */
const RETURN_PAGES = { mine: '../../../submissions/mine/' } as const;
type ReturnPage = keyof typeof RETURN_PAGES;
const returnPage = (v: unknown): ReturnPage | undefined => (v === 'mine' ? v : undefined);

function redirectToSite(env: Env, fragment: Record<string, string>, extraHeaders: HeadersInit = {}, to?: ReturnPage): Response {
  const page = to ? new URL(RETURN_PAGES[to], env.SUBMIT_PAGE).href : env.SUBMIT_PAGE;
  const target = `${page}#${new URLSearchParams(fragment)}`;
  return new Response(null, { status: 302, headers: { Location: target, 'Cache-Control': 'no-store', ...extraHeaders } });
}

async function session(req: Request, env: Env): Promise<Session | null> {
  const m = req.headers.get('Authorization')?.match(/^Bearer (.+)$/);
  return m ? verifySession(m[1]!, env.SESSION_SECRET) : null;
}

const repoOf = (env: Env) => ({ repo: env.GITHUB_REPO, base: env.GITHUB_BASE_BRANCH || 'main', dataPath: env.DATA_PATH || 'data' });

const appToken = (env: Env) => () => installationToken(env.GITHUB_APP_ID, env.GITHUB_APP_PRIVATE_KEY, env.GITHUB_REPO);

/**
 * Something worth keeping for a while in this data centre's cache (Workers Cache API), under a key
 * on our own origin that no request can reach (every request to it runs this Worker first).
 * `make` says whether its answer is worth keeping, and for how long.
 */
async function edgeCached<T>(env: Env, name: string, make: () => Promise<{ value: T; seconds: number }>): Promise<T> {
  const cache = (globalThis as unknown as { caches?: { default: Cache } }).caches?.default;
  const key = `${apiOrigin(env)}/_cache/${name}`;
  const hit = await cache?.match(key).catch(() => undefined);
  if (hit) return (await hit.json()) as T;
  const { value, seconds } = await make();
  if (cache && seconds > 0) {
    await cache.put(key, new Response(JSON.stringify(value), { headers: { 'Content-Type': 'application/json', 'Cache-Control': `public, max-age=${seconds}` } })).catch(() => undefined);
  }
  return value;
}

async function repoReader(env: Env): Promise<RepoReader> {
  const token = await appToken(env)();
  const { repo, base } = repoOf(env);
  return { read: (p: string) => readFile(token, repo, base, p) };
}

// --- Routes ---------------------------------------------------------------------------------------

const login: Handler = async (_req, env, url) => {
  const nonce = crypto.randomUUID();
  // Where to come back to (`?to=mine`), kept in the signed state so the callback can trust it.
  const to = returnPage(url.searchParams.get('to'));
  const state = await sign('oauth-state', { nonce, ...(to && { to }) }, env.SESSION_SECRET, 600);
  const gh = new URL('https://github.com/login/oauth/authorize');
  gh.searchParams.set('client_id', env.GITHUB_CLIENT_ID);
  gh.searchParams.set('redirect_uri', `${url.origin}/auth/callback`);
  gh.searchParams.set('state', state);
  gh.searchParams.set('allow_signup', 'true');
  return new Response(null, {
    status: 302,
    headers: {
      Location: gh.href,
      'Set-Cookie': `${STATE_COOKIE}=${nonce}; Path=/auth; Max-Age=600; HttpOnly; Secure; SameSite=Lax`,
      'Cache-Control': 'no-store',
    },
  });
};

const callback: Handler = async (req, env, url) => {
  const clearCookie = { 'Set-Cookie': `${STATE_COOKIE}=; Path=/auth; Max-Age=0; HttpOnly; Secure; SameSite=Lax` };
  const cookieNonce = req.headers.get('Cookie')?.match(new RegExp(`(?:^|;\\s*)${STATE_COOKIE}=([^;]+)`))?.[1];
  const state = await verify('oauth-state', url.searchParams.get('state') ?? '', env.SESSION_SECRET);
  const to = returnPage(state?.to);
  const refused = (reason: string, message: string) => {
    log('auth.sign-in-failed', { app: 'submission', reason }, 'warn');
    return redirectToSite(env, { error: message }, clearCookie, to);
  };
  if (!state || !cookieNonce || state.nonce !== cookieNonce) return refused('state', 'Sign-in expired. Please try again.');
  const code = url.searchParams.get('code');
  if (!code) return refused('cancelled', 'GitHub sign-in was cancelled.');

  const tokenRes = await fetch('https://github.com/login/oauth/access_token', {
    method: 'POST',
    headers: { Accept: 'application/json', 'Content-Type': 'application/json', 'User-Agent': 'unearthed-submit' },
    body: JSON.stringify({ client_id: env.GITHUB_CLIENT_ID, client_secret: env.GITHUB_CLIENT_SECRET, code, redirect_uri: `${url.origin}/auth/callback` }),
  });
  const tok = (await tokenRes.json()) as { access_token?: string; error_description?: string };
  if (!tok.access_token) return refused('token', tok.error_description ?? 'GitHub sign-in failed.');

  const userRes = await fetch('https://api.github.com/user', {
    headers: { Authorization: `Bearer ${tok.access_token}`, Accept: 'application/vnd.github+json', 'User-Agent': 'unearthed-submit' },
  });
  if (!userRes.ok) return refused(`profile ${userRes.status}`, 'Could not read your GitHub profile.');
  const user = (await userRes.json()) as { id: number; login: string; name?: string | null; created_at?: string };
  log('auth.signed-in', { app: 'submission', userId: user.id });
  const token = await sign(
    'session',
    { id: user.id, login: user.login, name: user.name || user.login, ...(user.created_at && { created: user.created_at }) } satisfies Session,
    env.SESSION_SECRET,
    SESSION_TTL,
  );
  return redirectToSite(env, { session: token }, clearCookie, to);
};

const me: Handler = async (req, env) => {
  const s = await session(req, env);
  if (!s) return fail(401, 'signed-out', 'Please sign in with GitHub.');
  return json({
    login: s.login,
    name: s.name,
    // Told up front, so they don't fill in the form for nothing.
    ...(!accountOldEnough(env, s) && { notice: { code: 'account-too-new', message: accountTooNewMessage(env), fallbackUrl: fallbackUrl(env) } }),
  });
};

const SIGNED_OUT = () => fail(401, 'signed-out', 'Please sign in with GitHub.');
const listingKey = (url: string) => {
  const r = parseListingUrl(url, DATA.marketplaces);
  return r.ok ? `${r.marketplace}/${r.id}` : null;
};
const statusUrl = (env: Env, id: string) => `${new URL(env.SUBMIT_PAGE).origin}/submissions/#${id}`;
const alreadySubmitted = (rec: SubmissionRecord) =>
  json(
    {
      error: {
        code: 'already-submitted',
        message: `${MESSAGES['already-submitted']} ${rec.pr ? 'Add anything new to its pull request instead.' : 'It’s queued; you can add to its pull request once it opens.'}`,
        submission: toPublic(rec),
      },
    },
    409,
  );

const lookup: Handler = async (req, env) => {
  const user = await session(req, env);
  if (!user) return SIGNED_OUT();
  const body = (await req.json().catch(() => ({}))) as { url?: unknown };
  if (typeof body.url !== 'string' || body.url.length > 2000) return fail(400, 'invalid', 'Send { "url": "…" }.');
  if (env.LOOKUP_LIMIT && !(await env.LOOKUP_LIMIT.limit({ key: `lookup:${user.id}` })).success) {
    return fail(429, 'slow-down', 'That’s a lot of lookups in a minute. Wait a moment and try again.');
  }
  // GitHub only tells us whether the listing is already recorded; carry on without it if it's down.
  const reader: RepoReader = await repoReader(env).catch(() => ({ read: async () => null }));
  const found = await lookupListing(body.url, DATA, reader, repoOf(env).dataPath);
  const mine = await inProgressFor(env, appToken(env), user.id, `${found.marketplace}/${found.listingId}`).catch(() => null);
  const fromPage = found.existing ? null : await listingPage(env, found.canonicalUrl, found.marketplace, found.listingId);
  const title = fromPage?.details?.title;
  const suggestion = title ? await suggestFor(env, user, title) : null;
  return json({
    ...found,
    ...fromPage,
    ...(suggestion && { suggestion }),
    ...(mine && { yourSubmission: toPublic(mine) }),
  });
};

/** How long a listing's details from its page are kept: they rarely change, and fetching them again is how marketplaces notice us. */
const LISTING_DETAILS_CACHE = { found: 24 * 60 * 60, notFound: 15 * 60 };

/**
 * The listing's details and its seller's, from the marketplace's API or page
 * (scripts/lib/marketplaces/), kept per listing (when a product is in the news, many people look up
 * the same listing). A listing we couldn't read is kept for a few minutes only.
 */
const listingPage = (env: Env, canonicalUrl: string, marketplace: string, listingId: string) =>
  edgeCached(env, `listing?v=2&url=${encodeURIComponent(canonicalUrl)}`, async () => {
    const r = await lookUpListing(canonicalUrl, marketplace, listingId, lookupContext(env, 'lookup', { timeoutMs: 8000 }));
    return {
      value: { details: r.ok ? r.details : undefined, seller: r.ok ? r.seller : undefined, detailsError: r.ok ? undefined : r.message },
      seconds: r.ok ? LISTING_DETAILS_CACHE.found : LISTING_DETAILS_CACHE.notFound,
    };
  });

/**
 * Optional AI help for the form, from the title on the marketplace's own page (never text sent
 * by the browser): a plain name and category, and products with a similar description. Only for
 * people who could submit (account old enough), rate limited per account, and it only ever
 * answers with words from the title, one of our categories and slugs of our own products (ai.ts).
 * Any problem is no suggestion, never an error.
 */
async function suggestFor(env: Env, user: Session, title: string): Promise<Suggestion | null> {
  if (!accountOldEnough(env, user) || !aiEnabled(env)) return null;
  if (env.SUGGEST_LIMIT && !(await env.SUGGEST_LIMIT.limit({ key: `suggest:${user.id}` }).catch(() => ({ success: false }))).success) return null;
  const s = await aiSuggest(env, title, () => productCandidates(env)).catch(() => null);
  return s && (s.name || s.category || s.similar.length) ? s : null;
}

/** A hint for the form, the same for everyone; `/api/submit` checks the limits exactly. */
const status: Handler = async (_req, env) => publicCached(env, 'status', async () => json(await capacity(env), 200, { 'Cache-Control': PUBLIC_CACHE }));

/** Read and check a list of JPEG files, stripping their metadata. */
async function readJpegs(files: File[], label: string, maxBytes: number): Promise<Uint8Array[] | Response> {
  const out: Uint8Array[] = [];
  for (const [i, f] of files.entries()) {
    if (f.size > maxBytes) return fail(413, 'too-large', `${label} ${i + 1} is over ${Math.round(maxBytes / 1000)} KB.`);
    try {
      out.push(stripJpegMetadata(new Uint8Array(await f.arrayBuffer())));
    } catch (e) {
      return fail(400, 'invalid', `${label} ${i + 1}: ${(e as Error).message}.`);
    }
  }
  return out;
}

const submit: Handler = async (req, env) => {
  const user = await session(req, env);
  if (!user) return SIGNED_OUT();
  if (!accountOldEnough(env, user)) return fail(403, 'account-too-new', `${accountTooNewMessage(env)} You can still send it through GitHub’s form.`, fallbackUrl(env));
  const form = await req.formData().catch(() => null);
  const raw = form?.get('data');
  if (!form || typeof raw !== 'string') return fail(400, 'invalid', 'Expected a form with a "data" field.');
  let parsedJson: unknown;
  try {
    parsedJson = JSON.parse(raw);
  } catch {
    return fail(400, 'invalid', '"data" is not valid JSON.');
  }
  const parsed = submissionSchema.safeParse(parsedJson);
  if (!parsed.success) {
    const i = parsed.error.issues[0]!;
    return fail(400, 'invalid', `${i.path.join('.') || 'form'}: ${i.message}`);
  }
  const input = parsed.data;
  const rawEmail = form.get('notifyEmail');
  const notifyEmail = typeof rawEmail === 'string' && rawEmail.trim() ? normaliseEmail(rawEmail) : '';
  if (notifyEmail && !isEmail(notifyEmail)) return fail(400, 'invalid', 'notifyEmail: that doesn’t look like an email address.');
  // Problems the contributor can fix are reported now, not after queueing.
  checkSubmission(input, DATA);
  const listing = listingKey(input.listingUrl)!;
  if (!input.listing || (!input.product && !input.existingProduct)) {
    const found = await repoReader(env)
      .then((reader) => lookupListing(input.listingUrl, DATA, reader, repoOf(env).dataPath))
      .catch((e) => (e instanceof SubmissionError ? Promise.reject(e) : null)); // GitHub down: let the queue sort it out
    if (found && !found.existing) {
      throw new SubmissionError('needs-listing-details', "This listing isn't recorded yet, so we need its title, seller and a short product description.");
    }
  }
  if (input.existingProduct && !input.product) {
    const path = `${repoOf(env).dataPath}/products/${input.existingProduct}.yaml`;
    const exists = await repoReader(env)
      .then((reader) => reader.read(path))
      .then((yaml) => yaml !== null)
      .catch(() => true); // GitHub down: the queue checks again
    if (!exists) throw new SubmissionError('invalid', 'The product you chose isn’t on Unearthed. Choose “a different product” and describe it.');
  }

  const files = (name: string) => form.getAll(name).filter((f): f is File => typeof f !== 'string');
  const photos = files('photos');
  const previews = files('previews');
  if (photos.length !== input.photos.length) return fail(400, 'invalid', `Expected ${input.photos.length} photo(s), got ${photos.length}.`);
  if (previews.length !== photos.length) return fail(400, 'invalid', `Expected a preview for each photo (${photos.length}), got ${previews.length}.`);
  const full = await readJpegs(photos, 'Photo', LIMITS.photoBytes);
  if (full instanceof Response) return full;
  const small = await readJpegs(previews, 'Preview', LIMITS.previewBytes);
  if (small instanceof Response) return small;

  const fallback = fallbackUrl(env);
  const mine = await inProgressFor(env, appToken(env), user.id, listing);
  if (mine) return alreadySubmitted(mine);
  if (!(await underAccountLimit(env, user))) return fail(429, 'account-limit', `${MESSAGES['account-limit']} You can still send this one through GitHub’s form.`, fallback);
  const cap = await capacity(env);
  if (!cap.open) return fail(503, cap.reason!, `${cap.message} Nothing was sent. You can send it through GitHub’s form instead.`, fallback);

  const today = new Date().toISOString().slice(0, 10);
  let suffix = randomSuffix();
  while (await getRecord(env.TRACKING, `${today}-${suffix}`)) suffix = randomSuffix();
  const id = `${today}-${suffix}`;
  const title = input.product?.name ?? input.listing?.title ?? listing;
  const rec = await acceptSubmission(env, { id, today, suffix, input, user, title, listing, full, previews: small });
  await recordSubmission(env, user).catch(() => undefined);
  log('submission.accepted', { id, userId: user.id, listing, photos: full.length, credit: input.credit, emailUpdates: Boolean(notifyEmail) });
  // Optional: kept apart from the submission, which becomes public. Never stops it going through.
  if (notifyEmail && emailEnabled(env)) {
    await rememberAddress(env, id, notifyEmail).catch(() => undefined);
    await notifySubmitter(env, rec);
  }
  return json({ reportId: id, submission: toPublic(rec), statusUrl: statusUrl(env, id) }, 202);
};

const NO_STORE = { 'Cache-Control': 'no-store' };

/**
 * Public answers, the same for everyone (no session, no cookie): `/api/status` and the
 * submission lists and pages. Cached for 30 seconds per Cloudflare data centre, so heavy reading
 * reaches KV about twice a minute per data centre, whatever the traffic. They never call GitHub:
 * the review App's webhook settles merged and closed pull requests at once, and the hourly check
 * is the backstop. Only successful answers are kept; a 404 can mean "not listed yet".
 */
const PUBLIC_CACHE = 'public, max-age=30';

async function publicCached(env: Env, name: string, make: () => Promise<Response>): Promise<Response> {
  const cache = (globalThis as unknown as { caches?: { default: Cache } }).caches?.default;
  const key = `${apiOrigin(env)}/_cache/public/${name}`;
  const hit = await cache?.match(key).catch(() => undefined);
  if (hit) return hit;
  const res = await make();
  if (res.ok) await cache?.put(key, res.clone()).catch(() => undefined);
  return res;
}

const submissionsList: Handler = async (_req, env) =>
  publicCached(env, 'submissions', async () => {
    const recs = await activeRecords(env.TRACKING);
    return json({ submissions: recs.filter((r) => r.state !== 'merged' && r.state !== 'closed').map(toPublic) }, 200, { 'Cache-Control': PUBLIC_CACHE });
  });

const oneSubmission = async (env: Env, id: string) =>
  publicCached(env, `submissions/${id}`, async () => {
    const rec = await getRecord(env.TRACKING, id);
    if (!rec) return fail(404, 'not-found', 'No submission with that reference. It can take a minute to appear.');
    return json({ submission: toPublic(rec) }, 200, { 'Cache-Control': PUBLIC_CACHE });
  });

const mySubmissions: Handler = async (req, env) => {
  const user = await session(req, env);
  if (!user) return SIGNED_OUT();
  const recs = await refreshSome(env, appToken(env), await userRecords(env.TRACKING, user.id), 10);
  const viaWeb = new Set(recs.flatMap((r) => (r.pr ? [r.pr.number] : [])));
  // Pull requests they opened themselves on GitHub (not through this form). GitHub's search allows
  // 30 requests a minute, so each person's answer is kept for a few minutes.
  const others = await edgeCached(env, `prs-by?v=1&login=${user.login.toLowerCase()}`, () =>
    appToken(env)()
      .then((t) => pullRequestsBy(t, env.GITHUB_REPO, user.login))
      .then((value) => ({ value, seconds: MY_PRS_CACHE }))
      .catch(() => ({ value: [], seconds: 0 })),
  );
  return json(
    {
      submissions: recs.map(toPublic),
      pullRequests: others.filter((p) => !viaWeb.has(p.number)),
    },
    200,
    NO_STORE,
  );
};

const routes: Record<string, Handler> = {
  'GET /auth/login': login,
  'GET /auth/callback': callback,
  'GET /api/me': me,
  'GET /api/me/submissions': mySubmissions,
  'GET /api/status': status,
  'GET /api/version': async (_req, env) => json({ commit: env.GIT_COMMIT || null, release: env.RELEASE_TAG || null }, 200, NO_STORE),
  'GET /api/health': healthRequest,
  'GET /api/submissions': submissionsList,
  'POST /api/lookup': lookup,
  'POST /api/submit': submit,
  'POST /api/events/listing-check': listingCheck,
  'POST /api/watch': (req, env) => watchRequest(req, env, async (slug) => (await productsFromSite(env)).find((p) => p.slug === slug)),
  'POST /api/watch/confirm': confirmRequest,
  'POST /api/watch/stop': stopRequest,
  'POST /api/discuss': (req, env) =>
    discussRequest(req, env, {
      findProduct: async (slug) => (await productsFromSite(env)).find((p) => p.slug === slug),
      token: () => installationToken(env.GITHUB_APP_ID, env.GITHUB_APP_PRIVATE_KEY, env.GITHUB_REPO, DISCUSSION_PERMISSIONS),
      cached: (name, make) => edgeCached(env, name, make),
    }),
  'POST /api/email/stop-submission': stopSubmissionRequest,
  'POST /api/github/webhook': webhookRequest,
};

/** From the alerts page (JSON), or a mail client's one-click unsubscribe (query string). */
async function stopSubmissionRequest(req: Request, env: Env, url: URL): Promise<Response> {
  let id = url.searchParams.get('id');
  let k = url.searchParams.get('k');
  if (!id && req.headers.get('Origin') === siteOrigin(env)) {
    const b = (await req.json().catch(() => null)) as { id?: unknown; k?: unknown } | null;
    id = typeof b?.id === 'string' ? b.id : null;
    k = typeof b?.k === 'string' ? b.k : null;
  }
  const ok = !!id && !!k && (await stopSubmissionEmails(env, id, k));
  return ok ? json({ ok: true }, 200, NO_STORE) : fail(400, 'invalid', 'That link isn’t valid.');
}


const PHOTO_PATH = /^\/photos\/([a-f0-9]{64})\.jpg$/;
const SUBMISSION_PATH = /^\/api\/submissions\/(\d{4}-\d{2}-\d{2}-[a-z0-9]{4})$/;

async function route(req: Request, env: Env, url: URL): Promise<Response> {
  // HEAD gets what GET would, without the body (uptime checks, link checkers). Not for /auth/*,
  // which has side effects.
  const head = req.method === 'HEAD' && !url.pathname.startsWith('/auth/');
  const res = await routeAs(head ? 'GET' : req.method, req, env, url);
  return head ? new Response(null, { status: res.status, headers: res.headers }) : res;
}

async function routeAs(method: string, req: Request, env: Env, url: URL): Promise<Response> {
  const handler = routes[`${method} ${url.pathname}`];
  if (handler) return handler(req, env, url);
  if (method === 'GET') {
    const p = url.pathname.match(PHOTO_PATH);
    if (p) return servePhoto(env, p[1]!);
    const s = url.pathname.match(SUBMISSION_PATH);
    if (s) return oneSubmission(env, s[1]!);
  }
  return url.pathname === '/' ? new Response('Unearthed API.\n') : fail(404, 'not-found', 'Not found.');
}

interface QueueMessage<T> {
  body: T;
  attempts: number;
  ack(): void;
  retry(opts?: { delaySeconds?: number }): void;
}

/** A person's own GitHub pull requests (the search behind /api/me/submissions) are kept this long. */
const MY_PRS_CACHE = 5 * 60;

export default {
  async fetch(req: Request, env: Env): Promise<Response> {
    setupLogging(env);
    const url = new URL(req.url);
    const isApi = url.pathname.startsWith('/api/');
    let res: Response;
    try {
      res = req.method === 'OPTIONS' && isApi ? new Response(null, { status: 204 }) : await route(req, env, url);
    } catch (e) {
      if (e instanceof SubmissionError) res = fail(400, e.code, e.message);
      else {
        log('api.error', { method: req.method, path: url.pathname, error: errorText(e), ...githubFields(e), version: env.GIT_COMMIT?.slice(0, 7) || undefined }, 'error');
        const gh = e instanceof GitHubError ? ` (GitHub ${e.status})` : '';
        res = fail(502, 'server', `Something went wrong on our side${gh}. Nothing was submitted. Try again later, or send it through GitHub’s form.`, fallbackUrl(env));
      }
    }
    // Every refusal from the API, with its reason (the error code the site shows a message for).
    if (isApi && res.status >= 400 && res.headers.get('Content-Type')?.includes('json')) {
      const code = await res
        .clone()
        .json()
        .then((b) => (b as { error?: { code?: string } | string }).error)
        .then((err) => (typeof err === 'string' ? err : err?.code))
        .catch(() => undefined);
      log('api.refused', { method: req.method, path: url.pathname, status: res.status, code }, res.status >= 500 ? 'error' : 'info');
    }
    return secure(isApi ? cors(env, res) : res, { photo: PHOTO_PATH.test(url.pathname) });
  },

  async queue(batch: { messages: readonly QueueMessage<SubmissionMessage>[] }, env: Env): Promise<void> {
    setupLogging(env);
    for (const msg of batch.messages) {
      try {
        // Waits and retries are new messages (see jobs.ts), so this one is always finished with.
        await handleMessage(env, msg.body, { data: DATA, token: appToken(env), reader: () => repoReader(env) });
        msg.ack();
      } catch (e) {
        // KV or the queue itself failed: let Cloudflare deliver it again.
        log('queue.retry', { id: msg.body.id, error: errorText(e), ...githubFields(e) }, 'error');
        msg.retry({ delaySeconds: 60 });
      }
    }
  },

  /** Mail to contact@ (Email Routing → this Worker): forward it, and reply once (contact.ts). */
  async email(message: IncomingEmail, env: Env): Promise<void> {
    setupLogging(env);
    const { makeMessage } = await import('./runtime-email.ts');
    await handleContactEmail(message, env, makeMessage);
  },

  async scheduled(event: { cron: string }, env: Env): Promise<void> {
    setupLogging(env);
    const started = Date.now();
    log('cron.start', { cron: event.cron, version: env.GIT_COMMIT?.slice(0, 7) || undefined });
    const ran: Parameters<typeof recordRuns>[1] = ['cron'];
    // Hourly: notice merged or closed submission pull requests, so they leave the in-progress lists.
    const active = await refreshSome(env, appToken(env), await activeRecords(env.TRACKING), 50, 0);
    // How many are in progress, measured each hour (a gauge), from what we just read.
    const progress = measureInProgress(active);
    for (const [state, m] of Object.entries(progress)) gauge('submissions.in-progress', state, m.count, m.oldestMs);
    log('submissions.in-progress', Object.fromEntries(Object.entries(progress).flatMap(([s, m]) => [[s, m.count], [`${s}OldestMs`, m.oldestMs || undefined]])));
    const cleanup = await removeUnpublishedPhotos(env, appToken(env)).catch((e: unknown) => ({ error: errorText(e) }));
    if ('error' in cleanup) log('photos.cleanup-failed', { error: cleanup.error }, 'error');
    else if (cleanup.skipped) log('photos.cleanup-skipped', { reason: cleanup.skipped }, 'warn');
    else if (cleanup.done.length || cleanup.cancelled.length || cleanup.hidden.length)
      log('photos.cleanup', {
        hidden: cleanup.hidden.length,
        submissions: cleanup.done,
        removed: cleanup.removed.length,
        kept: cleanup.kept.length,
        cancelled: cleanup.cancelled,
      });
    const moved = await movePhotosToPublicBucket(env).catch((e: unknown) => ({ error: errorText(e) }));
    if ('error' in moved) log('photos.move-failed', { error: moved.error }, 'error');
    else if (moved.moved || moved.skipped.length) log('photos.moved', { moved: moved.moved, skipped: moved.skipped }, moved.skipped.length ? 'warn' : 'info');
    // Backstop for the "Review rules" check, in case a webhook didn't arrive. Fails quietly until
    // the review App is set up (docs/apps/review-app.md).
    const reviewed = await reviewToken(env)
      .then((t) => checkOpenPullRequests(t, env.GITHUB_REPO, reviewOptions(env)))
      .catch((e: unknown) => ({ error: errorText(e) }));
    if (typeof reviewed === 'object') log('review.backstop-failed', { app: 'review', error: reviewed.error }, 'warn');
    // Optional: embeddings for "similar description" matches. Never in the way of anything else.
    const embedded = await refreshProductEmbeddings(env, await productCandidates(env)).catch((e: unknown) => ({ error: errorText(e) }));
    if (embedded && 'error' in embedded) log('ai.embeddings-failed', { error: embedded.error }, 'warn');
    else if (embedded?.embedded || embedded?.removed) log('ai.embeddings', { made: embedded.embedded, removed: embedded.removed });
    if (event.cron === WATCH_DIGEST_CRON && env.WATCHES) {
      // Optional, like every email: a failure here is logged and nothing else waits on it.
      const digest = await productsFromSite(env)
        .then((products) => sendWatchDigest(env, products))
        .catch((e: unknown) => ({ error: errorText(e) }));
      if ('error' in digest) log('watch.digest-failed', { error: digest.error }, 'warn');
      else (log('watch.digest', { changed: digest.changed, emails: digest.emails }), ran.push('watchDigest'));
    }
    if (!env.WATCHES || !emailEnabled(env)) ran.push('watchDigest'); // nothing to send, so never late
    if (event.cron === LISTING_CHECKS_CRON) {
      const today = new Date().toISOString().slice(0, 10);
      const run = await runListingChecks(env, await appToken(env)(), { today });
      const count = (o: string) => run.results.filter((r) => r.outcome === o).length;
      // Counted as run only when it ran: one stuck behind an open pull request shows as late after a day.
      if (run.waitingFor) log('listing-checks.not-run', { app: 'submission', reason: 'last pull request still open', waitingFor: run.waitingFor });
      else {
        log('listing-checks.run', {
          app: 'submission',
          recorded: count('recorded'),
          unchanged: count('unchanged'),
          skipped: count('skipped'),
          pr: run.pr?.number,
          leftOut: run.skipped.length ? run.skipped : undefined,
        });
        ran.push('listingChecks');
      }
    }
    // When each job last ran (GET /api/health), and an issue for anything a maintainer should deal with.
    try {
      const health = await recordRuns(env.TRACKING, ran);
      const raised = await raiseProblems(env, appToken(env), { health, active });
      if (raised.length) log('health.problems', { problems: raised }, 'warn');
    } catch (e) {
      log('health.failed', { error: errorText(e) }, 'error');
    }
    log('cron.done', { cron: event.cron, ms: Date.now() - started });
  },
};
