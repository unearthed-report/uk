/**
 * Where each web submission is up to, in KV:
 *
 *   sub:<id>                 the record (value and metadata)
 *   active:<id>              while it isn't finished (queued, waiting, failed, or an open pull request): the site-wide list
 *   user:<githubId>:<id>     the submitter's own list
 *   open:<githubId>:<listing>  → id, so one person can't send the same listing twice while it's in progress
 *   photos:<id>              → JSON list of its photos' SHA-256 (kept apart: 12 hashes don't fit in KV metadata)
 *   cleanup:<id>             → its pull request was closed unmerged; metadata { due }: when its photos may go (cleanup.ts)
 *
 * Records are copied into each key's metadata so lists need no extra reads. KV lists can lag by up
 * to a minute, which is fine for these pages.
 */
import { errorText, log } from './log.ts';
import type { Env, KVLike } from './env.ts';
import { gh, githubFields } from './github.ts';
import { notifySubmitter } from './notify.ts';
import { RETENTION } from '../../src/lib/retention.ts';

export type State =
  /** Saved and queued; the pull request hasn't been opened yet. */
  | 'queued'
  /** GitHub refused or failed; we'll try again. */
  | 'waiting'
  /** We gave up; a maintainer needs to look. */
  | 'failed'
  | 'open'
  | 'merged'
  | 'closed';

export const ACTIVE: readonly State[] = ['queued', 'waiting', 'failed', 'open'];
const IN_PROGRESS: readonly State[] = ['queued', 'waiting', 'open'];

export interface SubmissionRecord {
  id: string;
  state: State;
  /** Product name, as shown in the pull request title. */
  title: string;
  /** `marketplace/listingId` */
  listing: string;
  userId: number;
  login: string;
  /** False when the contributor chose not to be credited: their login isn't shown publicly. */
  credited: boolean;
  createdAt: string;
  updatedAt: string;
  /** When the pull request's state was last read from GitHub. */
  checkedAt?: string;
  pr?: { number: number; url: string };
  /** When its pull request was opened (for how long the queue and the review took). */
  prOpenedAt?: string;
  /** The product's slug, once the pull request is open (for the "published" email's link). */
  product?: string;
  /** Why it's waiting or failed. */
  message?: string;
  /** When busy: when its pull request should open (its booked slot, see pacing.ts). */
  expectedAt?: string;
  /** When its unpublished photos were deleted from R2 (closed without merging; see cleanup.ts). */
  photosRemovedAt?: string;
}

/** What anyone may see. */
export interface PublicRecord {
  id: string;
  state: State;
  title: string;
  listing: string;
  submittedBy: string;
  createdAt: string;
  updatedAt: string;
  pr?: { number: number; url: string };
  message?: string;
  expectedAt?: string;
}

export const toPublic = (r: SubmissionRecord): PublicRecord => ({
  id: r.id,
  state: r.state,
  title: r.title,
  listing: r.listing,
  submittedBy: r.credited ? `@${r.login}` : 'anonymous',
  createdAt: r.createdAt,
  updatedAt: r.updatedAt,
  ...(r.pr && { pr: r.pr }),
  ...(r.message && { message: r.message }),
  ...(r.expectedAt && (r.state === 'queued' || r.state === 'waiting') && { expectedAt: r.expectedAt }),
});

const DAY = 86_400;
const KEEP_FINISHED = RETENTION.finishedSubmission;
/** A closed, unmerged submission's photos are deleted this long after it closes (in case it's reopened or redone). */
export const PHOTO_GRACE_DAYS = RETENTION.rejectedPhotos / DAY;

export const photosKey = (id: string) => `photos:${id}`;
export const cleanupKey = (id: string) => `cleanup:${id}`;

export async function rememberPhotos(kv: KVLike, id: string, hashes: string[]): Promise<void> {
  await kv.put(photosKey(id), JSON.stringify(hashes), { expirationTtl: 400 * DAY });
}

export async function photosOf(kv: KVLike, id: string): Promise<string[]> {
  const v = await kv.get(photosKey(id));
  try {
    const list: unknown = v ? JSON.parse(v) : [];
    return Array.isArray(list) ? list.filter((h): h is string => typeof h === 'string' && /^[a-f0-9]{64}$/.test(h)) : [];
  } catch {
    return [];
  }
}

/** Called when a submission's pull request closes: schedule (closed) or forget (merged: they're published) its photos. */
async function afterFinished(kv: KVLike, rec: SubmissionRecord, now: Date): Promise<void> {
  if (rec.state === 'closed') {
    const due = new Date(now.getTime() + PHOTO_GRACE_DAYS * DAY * 1000).toISOString();
    await kv.put(cleanupKey(rec.id), '', { metadata: { due } });
  } else if (rec.state === 'merged') {
    await kv.delete?.(photosKey(rec.id));
  }
}
/** Failed submissions drop off the site-wide list after this. */
const KEEP_FAILED_ACTIVE = 30 * DAY;

/** KV metadata is capped at 1024 bytes. */
function compact(r: SubmissionRecord): SubmissionRecord {
  return { ...r, title: r.title.slice(0, 120), ...(r.message && { message: r.message.slice(0, 200) }) };
}

export async function saveRecord(kv: KVLike, rec: SubmissionRecord): Promise<void> {
  const r = compact(rec);
  const value = JSON.stringify(r);
  const finished = !ACTIVE.includes(r.state);
  const ttl = finished ? { expirationTtl: KEEP_FINISHED } : {};
  const writes: Promise<unknown>[] = [
    kv.put(`sub:${r.id}`, value, { ...ttl, metadata: r }),
    kv.put(`user:${r.userId}:${r.id}`, '', { ...ttl, metadata: r }),
  ];
  if (finished) writes.push(kv.delete?.(`active:${r.id}`) ?? Promise.resolve());
  else writes.push(kv.put(`active:${r.id}`, '', { ...(r.state === 'failed' && { expirationTtl: KEEP_FAILED_ACTIVE }), metadata: r }));
  const openKey = `open:${r.userId}:${r.listing}`;
  if (IN_PROGRESS.includes(r.state)) writes.push(kv.put(openKey, r.id));
  else writes.push((async () => ((await kv.get(openKey)) === r.id ? kv.delete?.(openKey) : undefined))());
  await Promise.all(writes);
}

export async function getRecord(kv: KVLike, id: string): Promise<SubmissionRecord | null> {
  const v = await kv.get(`sub:${id}`);
  return v ? (JSON.parse(v) as SubmissionRecord) : null;
}

export async function updateRecord(kv: KVLike, id: string, patch: Partial<SubmissionRecord>, now = new Date()): Promise<SubmissionRecord | null> {
  const rec = await getRecord(kv, id);
  if (!rec) return null;
  const next = { ...rec, ...patch, updatedAt: now.toISOString() };
  await saveRecord(kv, next);
  return next;
}

export async function listRecords(kv: KVLike, prefix: string, max = 200): Promise<SubmissionRecord[]> {
  if (!kv.list) return [];
  const out: SubmissionRecord[] = [];
  let cursor: string | undefined;
  do {
    const page = await kv.list<SubmissionRecord>({ prefix, cursor, limit: 1000 });
    for (const k of page.keys) if (k.metadata) out.push(k.metadata);
    cursor = page.list_complete ? undefined : page.cursor;
  } while (cursor && out.length < max);
  return out.sort((a, b) => b.createdAt.localeCompare(a.createdAt)).slice(0, max);
}

export const activeRecords = (kv: KVLike) => listRecords(kv, 'active:');
export const userRecords = (kv: KVLike, userId: number) => listRecords(kv, `user:${userId}:`, 100);

/** The person's in-progress submission for this listing, if any (refreshed from GitHub if it has a pull request). */
export async function inProgressFor(env: Env, token: () => Promise<string>, userId: number, listing: string): Promise<SubmissionRecord | null> {
  const id = await env.TRACKING.get(`open:${userId}:${listing}`);
  if (!id) return null;
  let rec = await getRecord(env.TRACKING, id);
  if (!rec) return null;
  if (rec.state === 'open') rec = await refreshPullRequest(env, token, rec, 0);
  return IN_PROGRESS.includes(rec.state) ? rec : null;
}

/**
 * For a record with an open pull request, read whether it has since been merged or closed.
 * Skipped if it was checked within `maxAgeMs`.
 */
export async function refreshPullRequest(
  env: Env,
  token: () => Promise<string>,
  rec: SubmissionRecord,
  maxAgeMs = 15 * 60_000,
  now = new Date(),
): Promise<SubmissionRecord> {
  if (rec.state !== 'open' || !rec.pr) return rec;
  if (rec.checkedAt && now.getTime() - Date.parse(rec.checkedAt) < maxAgeMs) return rec;
  try {
    const pr = await gh<{ state: string; merged_at: string | null; closed_at?: string | null }>(await token(), 'GET', `/repos/${env.GITHUB_REPO}/pulls/${rec.pr.number}`);
    const state: State = pr.merged_at ? 'merged' : pr.state === 'closed' ? 'closed' : 'open';
    return await settle(env, token, rec, state, { at: pr.merged_at ?? pr.closed_at, via: 'hourly', now });
  } catch (e) {
    log('submission.refresh-failed', { app: 'submission', id: rec.id, pr: rec.pr.number, error: errorText(e), ...githubFields(e) }, 'warn');
    return rec; // GitHub unavailable: show what we last knew
  }
}

/**
 * The review App's webhook says a pull request from `submission/<id>` closed. Settles the
 * submission straight away, instead of at the next hourly check. Null if it isn't that
 * submission's open pull request (a fork can use the same branch name, so the number must match).
 */
export async function submissionClosed(
  env: Env,
  token: () => Promise<string>,
  pr: { id: string; number: number; merged: boolean; at?: string | null },
  now = new Date(),
): Promise<SubmissionRecord | null> {
  const rec = await getRecord(env.TRACKING, pr.id);
  if (!rec || rec.state !== 'open' || rec.pr?.number !== pr.number) return null;
  return settle(env, token, rec, pr.merged ? 'merged' : 'closed', { at: pr.at, via: 'webhook', now });
}

/**
 * The review App's webhook says a submission's pull request was reopened: track it as open again.
 * Null if it isn't that submission's closed pull request. The caller also cancels the photo
 * cleanup (cleanup.ts `cancelCleanup`), which would otherwise notice at its next run.
 */
export async function submissionReopened(env: Env, pr: { id: string; number: number }, now = new Date()): Promise<SubmissionRecord | null> {
  const rec = await getRecord(env.TRACKING, pr.id);
  if (!rec || rec.state !== 'closed' || rec.pr?.number !== pr.number) return null;
  const next: SubmissionRecord = { ...rec, state: 'open', checkedAt: now.toISOString(), updatedAt: now.toISOString() };
  await saveRecord(env.TRACKING, next);
  log('submission.state', { id: rec.id, pr: pr.number, from: rec.state, to: 'open', via: 'webhook' });
  return next;
}

/** Save the pull request's state; when it has just finished, log how long its review took, tell the submitter and tidy up. */
async function settle(
  env: Env,
  token: () => Promise<string>,
  rec: SubmissionRecord,
  state: State,
  o: { at?: string | null; via: 'hourly' | 'webhook'; now: Date },
): Promise<SubmissionRecord> {
  const { now } = o;
  // The webhook and the hourly check can both see the same pull request finish: whichever comes
  // second finds the record no longer open and leaves it be (no second log, email or tidy-up).
  const current = await getRecord(env.TRACKING, rec.id);
  if (current && current.state !== 'open') return current;
  if (current) rec = current;
  const next = { ...rec, state, checkedAt: now.toISOString(), ...(state !== rec.state && { updatedAt: now.toISOString() }) };
  await saveRecord(env.TRACKING, next);
  if (state !== rec.state) {
    const end = Date.parse(o.at ?? '') || now.getTime();
    const start = Date.parse(rec.prOpenedAt ?? '');
    log('submission.state', { id: rec.id, pr: rec.pr?.number, from: rec.state, to: state, via: o.via, ms: Number.isFinite(start) ? Math.max(0, end - start) : undefined });
    await afterFinished(env.TRACKING, next, now);
    await notifySubmitter(env, next);
  }
  // Tidy up the branch the App made (GitHub may already have deleted it on merge). A closed one is
  // kept until its photos are due for deletion (cleanup.ts), so the pull request can be reopened.
  if (state === 'merged') await deleteSubmissionBranch(env, token, rec.id);
  return next;
}

/** Delete the `submission/<id>` branch, if it's still there. Never throws. */
export async function deleteSubmissionBranch(env: Env, token: () => Promise<string>, id: string): Promise<void> {
  await token()
    .then((t) => gh(t, 'DELETE', `/repos/${env.GITHUB_REPO}/git/refs/heads/submission/${id}`))
    .catch(() => undefined);
}

const GAUGED: readonly State[] = ['queued', 'waiting', 'open', 'failed'];

/**
 * The hourly measure of submissions in progress: how many in each state, and how long the oldest
 * has been there (for `open`, since its pull request opened: how long it's been waiting for review).
 */
export function measureInProgress(recs: SubmissionRecord[], now = new Date()): Record<string, { count: number; oldestMs: number }> {
  const out: Record<string, { count: number; oldestMs: number }> = {};
  for (const state of GAUGED) {
    const these = recs.filter((r) => r.state === state);
    const ages = these.map((r) => now.getTime() - Date.parse((state === 'open' && r.prOpenedAt) || r.createdAt)).filter(Number.isFinite);
    out[state] = { count: these.length, oldestMs: ages.length ? Math.max(0, ...ages) : 0 };
  }
  return out;
}

/** Refresh up to `limit` of these records, oldest-checked first. */
export async function refreshSome(env: Env, token: () => Promise<string>, recs: SubmissionRecord[], limit: number, maxAgeMs?: number): Promise<SubmissionRecord[]> {
  const stale = recs
    .filter((r) => r.state === 'open')
    .sort((a, b) => (a.checkedAt ?? '').localeCompare(b.checkedAt ?? ''))
    .slice(0, limit);
  const fresh = new Map<string, SubmissionRecord>();
  for (const r of stale) fresh.set(r.id, await refreshPullRequest(env, token, r, maxAgeMs));
  return recs.map((r) => fresh.get(r.id) ?? r);
}
