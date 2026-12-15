/**
 * Can we take a submission right now? Submissions are queued and paced to GitHub's limits
 * (pacing.ts), so a rush only makes pull requests slower; these guards are about abuse:
 *   - accounts younger than MIN_ACCOUNT_DAYS (default 30) can't submit online (throwaway accounts)
 *   - per-account daily limit (KV, DAILY_LIMIT, default 5)
 *   - a global hourly ceiling against floods (KV, HOURLY_LIMIT, default 200)
 * The counters are plain KV reads and writes, not atomic: two submissions at the same moment can
 * count as one. That's fine for a ceiling this far above what we expect.
 */
import type { Env } from './env.ts';
import type { Session } from './tokens.ts';
import { RETENTION } from '../../src/lib/retention.ts';

export type Reason = 'busy' | 'account-limit' | 'already-submitted' | 'account-too-new';
export interface Status {
  open: boolean;
  reason?: Reason;
  message?: string;
  fallbackUrl: string;
}

export const fallbackUrl = (env: Env) => `https://github.com/${env.GITHUB_REPO}/issues/new?template=submit-evidence.yml`;

export const MESSAGES: Record<Reason, string> = {
  busy: 'Online submission is very busy right now.',
  'account-limit': 'That’s the most submissions we can take online from one account in a day.',
  'already-submitted': 'You already have a submission in progress for this listing.',
  'account-too-new': 'Your GitHub account is too new to submit online.',
};

export const minAccountDays = (env: Env) => {
  const n = Number(env.MIN_ACCOUNT_DAYS ?? 30);
  return Number.isFinite(n) && n >= 0 ? n : 30;
};

/** Is the account old enough to submit online? Sessions from before we recorded the age are let through. */
export function accountOldEnough(env: Env, user: Session, now = Date.now()): boolean {
  if (!user.created) return true;
  return now - Date.parse(user.created) >= minAccountDays(env) * 86_400_000;
}

/** What to tell someone whose account is too new. */
export const accountTooNewMessage = (env: Env) =>
  `${MESSAGES['account-too-new']} To keep out throwaway accounts, online submission needs an account at least ${minAccountDays(env)} days old.`;

const hourKey = (now = new Date()) => `global:${now.toISOString().slice(0, 13)}`;
const dayKey = (user: Session, now = new Date()) => `submit:${user.id}:${now.toISOString().slice(0, 10)}`;
const count = async (env: Env, key: string) => Number((await env.RATE_LIMIT?.get(key)) ?? 0);

let cached: { at: number; status: Status } | null = null;

/** Overall capacity, cached for a minute per Worker instance. */
export async function capacity(env: Env, now = Date.now()): Promise<Status> {
  if (cached && now - cached.at < 60_000) return cached.status;
  const status: Status =
    (await count(env, hourKey())) >= Number(env.HOURLY_LIMIT || 200)
      ? { open: false, reason: 'busy', message: MESSAGES.busy, fallbackUrl: fallbackUrl(env) }
      : { open: true, fallbackUrl: fallbackUrl(env) };
  cached = { at: now, status };
  return status;
}

export async function underAccountLimit(env: Env, user: Session): Promise<boolean> {
  return (await count(env, dayKey(user))) < Number(env.DAILY_LIMIT || 5);
}

/** Count an accepted submission against the account's day and the global hour. */
export async function recordSubmission(env: Env, user: Session): Promise<void> {
  if (!env.RATE_LIMIT) return;
  const bump = async (key: string, ttl: number) => env.RATE_LIMIT!.put(key, String((await count(env, key)) + 1), { expirationTtl: ttl });
  await Promise.all([bump(dayKey(user), RETENTION.submissionCounts), bump(hourKey(), 2 * 3_600)]);
  if (cached) cached.at = 0; // re-check capacity on the next request
}

/** For tests. */
export const resetCapacityCache = () => (cached = null);
