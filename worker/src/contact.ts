/**
 * Mail to contact@unearthed.org.uk. Email Routing hands it to this Worker (the rule is in
 * infra/cloudflare.tf; nothing else is accepted: there's no catch-all). We forward it to the
 * maintainers' inbox (CONTACT_FORWARD_TO, a verified Email Routing destination) and reply once, to
 * say that anything about a product, listing, seller or report goes through the public forms.
 *
 * The reply is careful not to make noise: never to automated mail, mailing lists or bounces, and
 * at most once a week per sender. A failed reply never stops the forward.
 */
import { log } from './log.ts';
import type { Env } from './env.ts';
import { hmacHex, randomToken } from './email.ts';
import { RETENTION } from '../../src/lib/retention.ts';

/** What Email Routing gives an `email()` handler (the parts we use). */
export interface IncomingEmail {
  readonly from: string;
  readonly to: string;
  readonly headers: Headers;
  forward(rcptTo: string, headers?: Headers): Promise<void>;
  reply(message: unknown): Promise<void>;
  setReject(reason: string): void;
}

/** Builds the runtime's EmailMessage (cloudflare:email). Passed in so tests don't need the runtime. */
export type MakeMessage = (from: string, to: string, raw: string) => unknown;

const REPLY_EVERY_SECONDS = RETENTION.contactReply;
const AUTOMATED_SENDER = /^(?:mailer-daemon|postmaster|no-?reply|do-?not-?reply|bounces?|notifications?)[@+.-]/i;

/** True for mail that must never get an automatic reply (RFC 3834). */
export function isAutomated(msg: Pick<IncomingEmail, 'from' | 'headers'>): boolean {
  const h = msg.headers;
  const auto = h.get('Auto-Submitted');
  if (auto && auto.trim().toLowerCase() !== 'no') return true;
  if (/^(?:bulk|list|junk|auto_reply)$/i.test(h.get('Precedence')?.trim() ?? '')) return true;
  if (h.has('List-Id') || h.has('List-Unsubscribe') || h.has('X-Autoreply') || h.has('X-Autorespond')) return true;
  if (!msg.from || msg.from === '<>' || AUTOMATED_SENDER.test(msg.from)) return true;
  return false;
}

const oneLine = (s: string, max: number) => s.replace(/[\r\n\t]+/g, ' ').replace(/[^\x20-\x7e]/g, '?').trim().slice(0, max);

export function replyText(env: Env): string {
  const repo = `https://github.com/${env.GITHUB_REPO}`;
  const site = new URL(env.SUBMIT_PAGE).origin;
  return [
    'Thank you for your email. A person reads this inbox, though a reply may take a while.',
    '',
    'This address is for questions about Unearthed itself. We don’t act on emails about a product, listing, seller or report. Please use the public forms instead, so every request and what we did about it are on the record:',
    '',
    `- To correct something, complain, or ask for something to be removed: ${repo}/issues/new?template=correction.yml`,
    `- If you’re named on the site and want to respond: ${repo}/issues/new?template=right-of-reply.yml`,
    `- To send evidence about a product you bought: ${site}/guides/submit/`,
    '',
    'If it’s about private information (for example something readable in a photo), say which photo and what kind of information, without repeating it.',
    '',
    '--',
    'Unearthed',
    site,
  ].join('\n');
}

/** The reply as a raw RFC 5322 message: plain text, threaded, marked as automatic. */
export function replyMime(env: Env, msg: Pick<IncomingEmail, 'from' | 'to' | 'headers'>, now = new Date()): string {
  const subject = oneLine(msg.headers.get('Subject') ?? '', 150);
  const inReplyTo = oneLine(msg.headers.get('Message-ID') ?? '', 300);
  const domain = msg.to.split('@')[1] ?? 'unearthed.org.uk';
  const headers = [
    `From: Unearthed <${msg.to}>`,
    `To: ${msg.from}`,
    `Subject: ${/^re:/i.test(subject) ? subject : `Re: ${subject || 'your email'}`}`,
    `Date: ${now.toUTCString()}`,
    `Message-ID: <${randomToken(12)}@${domain}>`,
    ...(inReplyTo ? [`In-Reply-To: ${inReplyTo}`, `References: ${inReplyTo}`] : []),
    'Auto-Submitted: auto-replied',
    'MIME-Version: 1.0',
    'Content-Type: text/plain; charset=utf-8',
    'Content-Transfer-Encoding: 8bit',
  ];
  return `${headers.join('\r\n')}\r\n\r\n${replyText(env).replace(/\n/g, '\r\n')}\r\n`;
}

/** Once a week per sender, counted in RATE_LIMIT under an HMAC of the address. */
async function firstThisWeek(env: Env, from: string): Promise<boolean> {
  if (!env.RATE_LIMIT) return true;
  const key = `contact-reply:${(await hmacHex(env.SESSION_SECRET, `contact:${from.toLowerCase()}`)).slice(0, 32)}`;
  if (await env.RATE_LIMIT.get(key)) return false;
  await env.RATE_LIMIT.put(key, '1', { expirationTtl: REPLY_EVERY_SECONDS });
  return true;
}

export async function handleContactEmail(msg: IncomingEmail, env: Env, makeMessage: MakeMessage): Promise<{ forwarded: boolean; replied: boolean }> {
  if (!env.CONTACT_FORWARD_TO) {
    msg.setReject('This address is not accepting mail at the moment.');
    log('contact.rejected', { reason: 'no forwarding address' }, 'warn');
    return { forwarded: false, replied: false };
  }
  await msg.forward(env.CONTACT_FORWARD_TO);
  let replied = false;
  const automated = isAutomated(msg);
  try {
    if (!automated && (await firstThisWeek(env, msg.from))) {
      await msg.reply(makeMessage(msg.to, msg.from, replyMime(env, msg)));
      replied = true;
    }
  } catch (e) {
    // Never the sender's address in logs.
    log('contact.reply-failed', { error: (e as Error).message }, 'warn');
  }
  log('contact.received', { forwarded: true, replied, automated });
  return { forwarded: true, replied };
}
