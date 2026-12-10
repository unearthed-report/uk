/**
 * Queued web submissions.
 *
 * `acceptSubmission` (in the request): stores the photos in R2 by SHA-256, saves the job, records
 * it as queued and puts its ID on the queue. Nothing here needs GitHub, so submissions still work
 * when GitHub is down or limiting us.
 *
 * `handleMessage` (the queue consumer): books a slot in GitHub's budget (pacing.ts) and, when it
 * comes, `processSubmission` reads the job, builds the files and opens the pull request, with the
 * previews in git and the full photos linked from R2. Safe to repeat.
 *
 * Messages are re-sent rather than retried, so Cloudflare's own attempt count doesn't apply: a
 * message carries its booked slot and how many real failures it has had. Waiting for a slot, or
 * for GitHub to lift a rate limit, never counts as a failure, however long it takes.
 */
import { errorText, log } from './log.ts';
import { sha256Hex } from './base64.ts';
import { photosOrigin, type Env, type SubmissionMessage } from './env.ts';
import { GitHubError, openIssueOnce, openPullRequest, githubFields } from './github.ts';
import { MAX_DELAY_SECONDS, book, pause, readPace, savePace, succeeded, writesFor, writesPerHour } from './pacing.ts';
import { planSubmission, pullRequestBody, SubmissionError, type RepoReader, type Submission } from './submission.ts';
import { mdText } from './markdown.ts';
import { possibleMatches } from './product-index.ts';
import type { Session } from './tokens.ts';
import { getRecord, rememberPhotos, saveRecord, updateRecord, type SubmissionRecord } from './tracking.ts';
import { notifySubmitter } from './notify.ts';
import type { WorkerData } from '../../scripts/lib/worker-data.ts';

export interface Job {
  id: string;
  today: string;
  suffix: string;
  input: Submission;
  user: Session;
  /** SHA-256 of each full photo, in order; previews are at previews/<sha>.jpg. */
  photos: string[];
  createdAt: string;
}

/** A full-size photo in the public bucket (PUBLIC_PHOTOS), served at <photos origin>/<sha256>.jpg. */
export const publicPhotoKey = (sha: string) => `${sha}.jpg`;
/** Where full-size photos used to be kept, in the private bucket; moved by `movePhotosToPublicBucket`. */
export const photoKey = (sha: string) => `photos/${sha}.jpg`;
/**
 * Where a photo is kept in the Workers cache. Versioned: bump it when the cached headers change, so
 * copies stored under the old rules (which may last a year) are never used again. Client query
 * strings are ignored, so they can't bypass the cache either.
 */
export const photoCacheKey = (apiOrigin: string, sha: string) => `${apiOrigin}/photos/${sha}.jpg?cache=v2`;
/** A day, not a year, though the bytes never change: a photo can be deleted (unmerged, or a takedown). */
export const PHOTO_CACHE = 'public, max-age=86400';
export const previewKey = (sha: string) => `previews/${sha}.jpg`;
const jobKey = (id: string) => `submissions/${id}.json`;

/** Give up and mark the submission failed after this many attempts. */
export const MAX_ATTEMPTS = 8;
/** Wait before retry n (1-based): 1, 2, 4 … minutes, at most an hour. */
export const retryDelay = (attempt: number) => Math.min(60 * 2 ** (attempt - 1), 3600);

export async function acceptSubmission(
  env: Env,
  p: { id: string; today: string; suffix: string; input: Submission; user: Session; title: string; listing: string; full: Uint8Array[]; previews: Uint8Array[] },
  now = new Date(),
): Promise<SubmissionRecord> {
  const hashes = await Promise.all(p.full.map((b) => sha256Hex(b)));
  await Promise.all(
    hashes.flatMap((sha, i) => [
      putOnce(env.PUBLIC_PHOTOS, publicPhotoKey(sha), p.full[i]!, { contentType: 'image/jpeg', cacheControl: PHOTO_CACHE }),
      putOnce(env.PHOTOS, previewKey(sha), p.previews[i]!, { contentType: 'image/jpeg' }),
    ]),
  );
  const job: Job = { id: p.id, today: p.today, suffix: p.suffix, input: p.input, user: p.user, photos: hashes, createdAt: now.toISOString() };
  await env.PHOTOS.put(jobKey(p.id), JSON.stringify(job), { httpMetadata: { contentType: 'application/json' } });
  const rec: SubmissionRecord = {
    id: p.id,
    state: 'queued',
    title: p.title,
    listing: p.listing,
    userId: p.user.id,
    login: p.user.login,
    credited: p.input.credit === 'github',
    createdAt: now.toISOString(),
    updatedAt: now.toISOString(),
  };
  await rememberPhotos(env.TRACKING, p.id, hashes);
  await saveRecord(env.TRACKING, rec);
  await env.SUBMISSIONS.send({ id: p.id, writes: writesFor(hashes.length) } satisfies SubmissionMessage);
  return rec;
}

async function putOnce(bucket: Env['PHOTOS'], key: string, body: Uint8Array, http: { contentType: string; cacheControl?: string }) {
  if (await bucket.head(key)) return;
  await bucket.put(key, body, { httpMetadata: http });
}

export type Outcome =
  | { done: true }
  /** A real failure: try again after this long. */
  | { done: false; retryInSeconds: number }
  /** GitHub is limiting us: pause everything (seconds; 0 if GitHub didn't say). */
  | { done: false; rateLimited: number };

interface Deps {
  data: WorkerData;
  token: () => Promise<string>;
  reader: () => Promise<RepoReader>;
}

/** Put a message back on the queue, to be delivered after `ms` (in steps of up to 12 hours). */
const sendLater = (env: Env, body: SubmissionMessage, ms: number) =>
  env.SUBMISSIONS.send(body, { delaySeconds: Math.min(Math.max(Math.ceil(ms / 1000), 0), MAX_DELAY_SECONDS) });

/**
 * The queue consumer, for one message. Throws only if KV or the queue fail (Cloudflare then
 * retries the message as it is).
 */
export async function handleMessage(env: Env, body: SubmissionMessage, deps: Deps, now = Date.now()): Promise<void> {
  const rec = await getRecord(env.TRACKING, body.id);
  if (rec && rec.state !== 'queued' && rec.state !== 'waiting') return; // already handled
  const writes = body.writes ?? writesFor(12);
  let pace = await readPace(env.RATE_LIMIT);
  let slotAt = body.slotAt;
  // No slot yet, or GitHub paused us since it was booked: book the next free one.
  if (slotAt === undefined || (slotAt < pace.pausedUntil && now < pace.pausedUntil)) {
    const booked = book(pace, writes, writesPerHour(env.GITHUB_WRITES_PER_HOUR), now);
    ({ pace, at: slotAt } = booked);
    await savePace(env.RATE_LIMIT, pace);
  }
  if (slotAt > now + 1000) {
    log('submission.scheduled', { id: body.id, at: new Date(slotAt).toISOString(), writes });
    await sendLater(env, { ...body, writes, slotAt }, slotAt - now);
    if (rec && rec.expectedAt !== new Date(slotAt).toISOString()) await updateRecord(env.TRACKING, body.id, { expectedAt: new Date(slotAt).toISOString() });
    return;
  }

  const failures = body.failures ?? 0;
  const out = await processSubmission(env, { id: body.id, failures, ...deps });
  if (out.done) {
    const latest = await readPace(env.RATE_LIMIT);
    if (latest.pauses) await savePace(env.RATE_LIMIT, succeeded(latest));
  } else if ('rateLimited' in out) {
    const t = Date.now();
    const paused = pause(await readPace(env.RATE_LIMIT), out.rateLimited, t);
    await savePace(env.RATE_LIMIT, paused);
    log('submission.paused', { app: 'submission', id: body.id, until: new Date(paused.pausedUntil).toISOString() }, 'warn');
    await sendLater(env, { id: body.id, writes, failures }, paused.pausedUntil - t);
  } else {
    await sendLater(env, { id: body.id, writes, failures: failures + 1 }, out.retryInSeconds * 1000);
  }
}

/**
 * Open the pull request for a queued submission. Returns whether it's finished with; real errors
 * that might be temporary are retried, up to MAX_ATTEMPTS.
 */
export async function processSubmission(env: Env, ctx: { id: string; failures: number } & Deps): Promise<Outcome> {
  const rec = await getRecord(env.TRACKING, ctx.id);
  if (rec && rec.state !== 'queued' && rec.state !== 'waiting') return { done: true }; // already handled
  const obj = await env.PHOTOS.get(jobKey(ctx.id));
  if (!obj) {
    await updateRecord(env.TRACKING, ctx.id, { state: 'failed', message: 'The saved submission is missing.' });
    log('submission.failed', { id: ctx.id, reason: 'saved job missing' }, 'error');
    return { done: true };
  }
  const job = JSON.parse(await obj.text()) as Job;
  try {
    const token = await ctx.token();
    const dataPath = env.DATA_PATH || 'data';
    const plan = await planSubmission(job.input, job.user, {
      data: ctx.data,
      repo: await ctx.reader(),
      dataPath,
      today: job.today,
      suffix: job.suffix,
      photoHashes: job.photos,
    });
    const previews = await Promise.all(
      job.photos.map(async (sha) => {
        const p = await env.PHOTOS.get(previewKey(sha));
        if (!p) throw new SubmissionError('invalid', `the preview of photo ${sha.slice(0, 8)} is missing`);
        return new Uint8Array(await p.arrayBuffer());
      }),
    );
    const { user } = job;
    const pr = await openPullRequest(token, {
      repo: env.GITHUB_REPO,
      base: env.GITHUB_BASE_BRANCH || 'main',
      branch: `submission/${plan.reportId}`,
      files: [...plan.files, ...plan.photoPaths.map((path, i) => ({ path, content: previews[i]! }))],
      message: `Add report ${plan.reportId}: ${plan.title}\n\nSubmitted through the website.`,
      coAuthor: { name: user.login, email: `${user.id}+${user.login}@users.noreply.github.com` },
      title: `Report: ${plan.title}`,
      // SUBMIT_PAGE is …/guides/submit/online/
      body: pullRequestBody(
        plan,
        user,
        new URL('../../evidence-standard/', env.SUBMIT_PAGE).href,
        job.photos.map((sha) => `${photosOrigin(env)}/${publicPhotoKey(sha)}`),
        await possibleMatches(env, job.input),
      ),
      labels: ['submission', 'from website'],
    });
    const opened = await updateRecord(env.TRACKING, ctx.id, {
      state: 'open',
      pr,
      prOpenedAt: new Date().toISOString(),
      title: plan.title,
      product: plan.product.slug,
      message: undefined,
      expectedAt: undefined,
      checkedAt: new Date().toISOString(),
    });
    const accepted = Date.parse(rec?.createdAt ?? '');
    log('submission.pr-opened', { app: 'submission', id: ctx.id, pr: pr.number, attempt: ctx.failures + 1, ms: Number.isFinite(accepted) ? Date.now() - accepted : undefined });
    if (opened) await notifySubmitter(env, opened);
    // The job holds the contributor's GitHub identity; the pull request is now the record.
    await env.PHOTOS.delete(jobKey(ctx.id)).catch(() => undefined);
    return { done: true };
  } catch (e) {
    if (e instanceof SubmissionError) {
      log('submission.failed', { id: ctx.id, reason: e.code, error: errorText(e) }, 'warn');
      await failed(env, ctx, job, e.message, e.message);
      return { done: true };
    }
    if (e instanceof GitHubError && e.rateLimited) {
      await updateRecord(env.TRACKING, ctx.id, { state: 'waiting', message: 'GitHub asked us to slow down. It’s still in the queue and will go through.' });
      log('submission.rate-limited', { app: 'submission', id: ctx.id, retryAfter: e.retryAfter }, 'warn');
      return { done: false, rateLimited: e.retryAfter! };
    }
    const attempt = ctx.failures + 1;
    log('submission.attempt-failed', { app: 'submission', id: ctx.id, attempt, of: MAX_ATTEMPTS, error: errorText(e), ...githubFields(e) }, 'error');
    if (attempt >= MAX_ATTEMPTS) {
      log('submission.failed', { id: ctx.id, reason: 'attempts used up' }, 'error');
      await failed(env, ctx, job, 'We couldn’t open the pull request on GitHub. A maintainer will look at it.', String((e as Error).message ?? e));
      return { done: true };
    }
    await updateRecord(env.TRACKING, ctx.id, { state: 'waiting', message: 'GitHub didn’t accept it yet; we’ll try again shortly.' });
    return { done: false, retryInSeconds: retryDelay(attempt) };
  }
}

export const FAILED_LABEL = 'submission-failed';

/**
 * Mark a submission failed and tell the maintainers with a GitHub issue. The saved job stays in R2
 * (submissions/<id>.json) so it can be recovered. The issue is public: it names the contributor
 * only if they chose to be credited.
 */
async function failed(env: Env, ctx: { id: string; token: () => Promise<string> }, job: Job, message: string, detail: string) {
  const rec = await updateRecord(env.TRACKING, ctx.id, { state: 'failed', message });
  if (rec) await notifySubmitter(env, rec);
  try {
    const who = job.input.credit === 'github' ? `@${job.user.login}` : 'an anonymous contributor';
    await openIssueOnce(await ctx.token(), env.GITHUB_REPO, {
      title: `Web submission ${ctx.id} failed`,
      label: FAILED_LABEL,
      body: [
        `A web submission from ${who} couldn’t be turned into a pull request.`,
        '',
        `- **Reference:** \`${ctx.id}\` (${mdText(rec?.title ?? 'untitled')}, listing \`${rec?.listing ?? '?'}\`)`,
        `- **Shown to the contributor:** ${mdText(message)}`,
        `- **Error:** ${mdText(detail.slice(0, 500))}`,
        '',
        `The submission is saved in R2 at \`submissions/${ctx.id}.json\`, with its previews under \`previews/\` and its full-size photos in the public photo bucket. Close this issue once it’s dealt with.`,
      ].join('\n'),
    });
  } catch (e) {
    log('submission.issue-failed', { app: 'submission', id: ctx.id, error: errorText(e), ...githubFields(e) }, 'error');
  }
}
