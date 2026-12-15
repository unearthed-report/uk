/**
 * Emails about a web submission, for submitters who ask for them on the form: when it's received,
 * when its pull request opens, when it's published or closed, and if it fails.
 *
 * The address is kept in TRACKING at notify:<id>, apart from the submission (which ends up in R2
 * and in a public pull request) and only until the submission is finished. Each email can stop
 * the rest: a link to the site's alerts page, and a one-click unsubscribe header.
 */
import { errorText, log } from './log.ts';
import { apiOrigin, type Env } from './env.ts';
import { footer, hmacHex, sameString, sendEmail, sitePage } from './email.ts';
import type { State, SubmissionRecord } from './tracking.ts';
import { RETENTION } from '../../src/lib/retention.ts';

const notifyKey = (id: string) => `notify:${id}`;
/** Long enough for a slow review; a finished submission's address is deleted straight away. */
const KEEP_ADDRESS = RETENTION.submissionEmail;
const FINAL: readonly State[] = ['merged', 'closed'];

export async function rememberAddress(env: Env, id: string, email: string): Promise<void> {
  await env.TRACKING.put(notifyKey(id), email, { expirationTtl: KEEP_ADDRESS });
}

export async function forgetAddress(env: Env, id: string): Promise<void> {
  await env.TRACKING.delete?.(notifyKey(id));
}

export const stopKey = (env: Env, id: string) => hmacHex(env.SESSION_SECRET, `stop-submission:${id}`);

export async function stopLinks(env: Env, id: string): Promise<{ page: string; oneClick: string }> {
  const k = await stopKey(env, id);
  return {
    page: `${sitePage(env, 'alerts/')}#${new URLSearchParams({ submission: id, k })}`,
    oneClick: `${apiOrigin(env)}/api/email/stop-submission?${new URLSearchParams({ id, k })}`,
  };
}

/** True if the key is right for this submission (and the address is then deleted). */
export async function stopSubmissionEmails(env: Env, id: string, k: string): Promise<boolean> {
  if (!/^\d{4}-\d{2}-\d{2}-[a-z0-9]{4}$/.test(id) || !sameString(k, await stopKey(env, id))) return false;
  await forgetAddress(env, id);
  return true;
}

function message(env: Env, rec: SubmissionRecord): { subject: string; body: string } | null {
  const ref = `Reference: ${rec.id}`;
  const status = `${sitePage(env, 'submissions/')}#${rec.id}`;
  const what = `your evidence about “${rec.title}”`;
  switch (rec.state) {
    case 'queued':
      return {
        subject: `We’ve got your evidence (${rec.id})`,
        body: `Thank you for sending ${what}.\n\nWe’re turning it into a pull request on GitHub, where a maintainer will check it. That usually takes a few minutes. We’ll email you when it opens, and again when it’s published or closed.\n\nFollow it here: ${status}\n\n${ref}`,
      };
    case 'open':
      return {
        subject: `Your evidence is waiting for review (${rec.id})`,
        body: `The pull request for ${what} is open${rec.pr ? `: ${rec.pr.url}` : ''}.\n\nA maintainer will check the photos and details against the evidence standard. They may ask questions there.\n\n${ref}`,
      };
    case 'merged': {
      const page = rec.product ? sitePage(env, `products/${rec.product}/`) : sitePage(env, 'products/');
      return {
        subject: `Published: ${rec.title}`,
        body: `${what.charAt(0).toUpperCase()}${what.slice(1)} has been checked and published. It will be on the site within a few minutes:\n\n${page}\n\nThank you. Evidence like yours is what gets dangerous listings taken down.\n\n${ref}`,
      };
    }
    case 'closed':
      return {
        subject: `Closed without publishing (${rec.id})`,
        body: `The pull request for ${what} was closed without being published.${rec.pr ? ` The reason should be in the comments: ${rec.pr.url}` : ''}\n\nIf you can add what was missing, you’re welcome to send it again.\n\n${ref}`,
      };
    case 'failed':
      return {
        subject: `We couldn’t process your evidence yet (${rec.id})`,
        body: `Something went wrong turning ${what} into a pull request. Nothing is lost: a maintainer has been told and will sort it out.\n\nFollow it here: ${status}\n\n${ref}`,
      };
    default:
      return null;
  }
}

/**
 * Email the submitter, if they asked, about the record's new state. Call when the state changes.
 * Never throws; the address is deleted once the submission is finished.
 */
export async function notifySubmitter(env: Env, rec: SubmissionRecord): Promise<boolean> {
  try {
    const to = await env.TRACKING.get(notifyKey(rec.id));
    if (!to) return false;
    const m = message(env, rec);
    let sent = false;
    if (m) {
      const stop = await stopLinks(env, rec.id);
      sent = await sendEmail(env, {
        to,
        kind: `submission-${rec.state}`,
        about: `Submission ${rec.id}`,
        subject: m.subject,
        text: `${m.body}\n${footer([`You asked for emails about this submission. Stop them: ${stop.page}`])}`,
        unsubscribe: stop.oneClick,
      });
    }
    if (FINAL.includes(rec.state)) await forgetAddress(env, rec.id);
    return sent;
  } catch (e) {
    log('email.not-sent', { kind: 'submission', id: rec.id, error: errorText(e) }, 'warn');
    return false;
  }
}
