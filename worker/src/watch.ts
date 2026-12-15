/**
 * "Email me about this product": opt-in alerts, with double opt-in, and one email a day at most.
 *
 * KV (WATCHES):
 *   pending:<token>     → { email, product }, 2 days: waiting for the person to confirm
 *   w:<product>:<h>     → the address; metadata { since }: one confirmed watch
 *   a:<h>               → { email, products }: everything one address watches, to delete it all
 *   fp:<product>        → what the product looked like at the last digest (see fingerprint)
 *   asked:<h>:<date>    → confirmation emails sent to this address today (at most 3)
 *
 * <h> is an HMAC of the address, so keys never hold it. Confirm and stop links go to the site's
 * alerts page with their tokens in the URL fragment, which isn't sent to any server; the page then
 * POSTs them here. A link scanner opening the email can't confirm or stop anything.
 */
import { log } from './log.ts';
import { apiOrigin, siteOrigin, type Env, type KVLike } from './env.ts';
import { footer, hmacHex, isEmail, normaliseEmail, randomToken, sameString, sendEmail, sitePage } from './email.ts';
import { RETENTION } from '../../src/lib/retention.ts';

const PENDING_TTL = RETENTION.unconfirmedWatch;
const CONFIRMS_PER_DAY = 3;
const SLUG = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;
const HASH = /^[a-f0-9]{32}$/;

export const addressHash = async (env: Env, email: string) => (await hmacHex(env.SESSION_SECRET, `addr:${email}`)).slice(0, 32);
export const stopKey = async (env: Env, h: string) => (await hmacHex(env.SESSION_SECRET, `stop-watch:${h}`)).slice(0, 32);

interface Address {
  email: string;
  products: string[];
}

/** A product as the public API lists it (the fields the digest needs). */
export interface ApiProduct {
  slug: string;
  name: string;
  page: string;
  status: 'on-sale' | 'removed' | 'unknown';
  kind?: 'problems' | 'checked';
  listing_count: number;
  report_count: number;
  last_checked_no_problems?: { date: string; current: boolean } | null;
}

export async function productsFromSite(env: Env): Promise<ApiProduct[]> {
  const res = await fetch(sitePage(env, 'api/v1/products.json'), { headers: { Accept: 'application/json' } });
  if (!res.ok) throw new Error(`products.json: HTTP ${res.status}`);
  return ((await res.json()) as { products: ApiProduct[] }).products;
}

const kv = (env: Env): KVLike => {
  if (!env.WATCHES) throw new Error('WATCHES is not bound');
  return env.WATCHES;
};

async function stopLinks(env: Env, h: string) {
  const k = await stopKey(env, h);
  return {
    page: `${sitePage(env, 'alerts/')}#${new URLSearchParams({ stop: h, k })}`,
    oneClick: `${apiOrigin(env)}/api/watch/stop?${new URLSearchParams({ h, k })}`,
  };
}

// --- Asking -------------------------------------------------------------------------------------

export type AskResult = 'sent' | 'invalid-email' | 'unknown-product' | 'not-sent';

/** Send a confirmation email. 'sent' even when today's limit for the address is reached (it doesn't say why). */
export async function askToWatch(env: Env, rawEmail: string, product: ApiProduct | undefined, now = new Date()): Promise<AskResult> {
  const email = normaliseEmail(rawEmail);
  if (!isEmail(email)) return 'invalid-email';
  if (!product) return 'unknown-product';
  const h = await addressHash(env, email);
  const askedKey = `asked:${h}:${now.toISOString().slice(0, 10)}`;
  const asked = Number((await kv(env).get(askedKey)) ?? 0);
  if (asked >= CONFIRMS_PER_DAY) return 'sent';
  await kv(env).put(askedKey, String(asked + 1), { expirationTtl: 2 * 86_400 });

  const token = randomToken();
  await kv(env).put(`pending:${token}`, JSON.stringify({ email, product: product.slug }), { expirationTtl: PENDING_TTL });
  const confirm = `${sitePage(env, 'alerts/')}#${new URLSearchParams({ confirm: token })}`;
  const sent = await sendEmail(
    env,
    {
      to: email,
      kind: 'watch-confirm',
      about: `Product ${product.slug}`,
      subject: `Confirm email updates about ${product.name}`,
      text:
        `Someone, hopefully you, asked for email updates about “${product.name}” on Unearthed:\n${product.page}\n\n` +
        `To start them, open this link and press Confirm:\n${confirm}\n\n` +
        `If it wasn’t you, ignore this email. Nothing happens unless the link is used, and it stops working in 2 days.` +
        footer([]),
    },
    now,
  );
  return sent ? 'sent' : 'not-sent';
}

// --- Confirming and stopping ---------------------------------------------------------------------

export async function confirmWatch(env: Env, token: string, now = new Date()): Promise<{ product: string } | null> {
  if (!/^[A-Za-z0-9_-]{16,64}$/.test(token)) return null;
  const raw = await kv(env).get(`pending:${token}`);
  if (!raw) return null;
  const { email, product } = JSON.parse(raw) as { email: string; product: string };
  const h = await addressHash(env, email);
  const addr: Address = JSON.parse((await kv(env).get(`a:${h}`)) ?? 'null') ?? { email, products: [] };
  if (!addr.products.includes(product)) addr.products.push(product);
  await kv(env).put(`w:${product}:${h}`, email, { metadata: { since: now.toISOString().slice(0, 10) } });
  await kv(env).put(`a:${h}`, JSON.stringify(addr));
  await kv(env).delete?.(`pending:${token}`);
  return { product };
}

/** Stop one product's emails, or (no product) all of them and forget the address. False if the key is wrong. */
export async function stopWatching(env: Env, h: string, k: string, product?: string): Promise<boolean> {
  if (!HASH.test(h) || !sameString(k, await stopKey(env, h))) return false;
  if (product !== undefined && !SLUG.test(product)) return false;
  const addr: Address | null = JSON.parse((await kv(env).get(`a:${h}`)) ?? 'null');
  const products = product ? [product] : (addr?.products ?? []);
  await Promise.all(products.map((p) => kv(env).delete?.(`w:${p}:${h}`)));
  const left = (addr?.products ?? []).filter((p) => !products.includes(p));
  if (left.length && addr) await kv(env).put(`a:${h}`, JSON.stringify({ ...addr, products: left }));
  else await kv(env).delete?.(`a:${h}`);
  return true;
}

// --- The daily digest -----------------------------------------------------------------------------

export interface Fingerprint {
  reports: number;
  listings: number;
  status: ApiProduct['status'];
  checked: string | null;
}

export const fingerprint = (p: ApiProduct): Fingerprint => ({
  reports: p.report_count,
  listings: p.listing_count,
  status: p.status,
  checked: p.last_checked_no_problems?.date ?? null,
});

const plural = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;

/** What changed, in words. Empty when nothing worth an email did. */
export function describeChanges(before: Fingerprint, after: Fingerprint): string[] {
  const out: string[] = [];
  if (after.reports > before.reports) out.push(`${plural(after.reports - before.reports, 'new report')} published.`);
  if (after.listings > before.listings) out.push(`Found on ${plural(after.listings - before.listings, 'more listing')}.`);
  if (before.status !== 'removed' && after.status === 'removed') out.push('No longer on sale on any listing we know of.');
  if (before.status === 'removed' && after.status === 'on-sale') out.push('Back on sale.');
  if (after.checked && after.checked !== before.checked) out.push(`Checked on ${after.checked}: no problems found. (That’s one buyer’s unit, not a safety certificate.)`);
  return out;
}

async function listAll(store: KVLike, prefix: string): Promise<{ name: string }[]> {
  if (!store.list) return [];
  const out: { name: string }[] = [];
  let cursor: string | undefined;
  do {
    const page = await store.list({ prefix, cursor, limit: 1000 });
    out.push(...page.keys);
    cursor = page.list_complete ? undefined : page.cursor;
  } while (cursor);
  return out;
}

/**
 * Compare every product with yesterday, and email each watcher once about the ones that changed.
 * A product seen for the first time is only remembered.
 */
export async function sendWatchDigest(env: Env, products: ApiProduct[], now = new Date()): Promise<{ changed: number; emails: number }> {
  const store = kv(env);
  const changed: { p: ApiProduct; lines: string[] }[] = [];
  for (const p of products) {
    const now_ = fingerprint(p);
    const before = await store.get(`fp:${p.slug}`);
    if (before === JSON.stringify(now_)) continue;
    await store.put(`fp:${p.slug}`, JSON.stringify(now_));
    if (!before) continue;
    const lines = describeChanges(JSON.parse(before) as Fingerprint, now_);
    if (lines.length) changed.push({ p, lines });
  }
  const byAddress = new Map<string, { email: string; items: typeof changed }>();
  for (const c of changed) {
    for (const k of await listAll(store, `w:${c.p.slug}:`)) {
      const h = k.name.slice(`w:${c.p.slug}:`.length);
      const email = await store.get(k.name);
      if (!email) continue;
      const entry = byAddress.get(h) ?? { email, items: [] };
      entry.items.push(c);
      byAddress.set(h, entry);
    }
  }
  let emails = 0;
  for (const [h, { email, items }] of byAddress) {
    const stop = await stopLinks(env, h);
    const body = items.map(({ p, lines }) => `${p.name}\n${lines.map((l) => `- ${l}`).join('\n')}\n${p.page}`).join('\n\n');
    const ok = await sendEmail(
      env,
      {
        to: email,
        kind: 'watch-digest',
        about: items.length === 1 ? `Product ${items[0]!.p.slug}` : `Products ${items.map((i) => i.p.slug).join(', ')}`,
        subject: items.length === 1 ? `Update: ${items[0]!.p.name}` : `Updates on ${items.length} products you follow`,
        text: `${body}\n${footer([`You asked for updates about ${items.length === 1 ? 'this product' : 'these products'}. Stop them all and delete your address: ${stop.page}`])}`,
        unsubscribe: stop.oneClick,
      },
      now,
    );
    if (ok) emails++;
  }
  return { changed: changed.length, emails };
}

// --- HTTP ---------------------------------------------------------------------------------------

const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' } });
const fromSite = (req: Request, env: Env) => req.headers.get('Origin') === siteOrigin(env);

async function body(req: Request): Promise<Record<string, unknown> | null> {
  const text = await req.text().catch(() => '');
  if (text.length > 2000) return null;
  try {
    const v = JSON.parse(text) as unknown;
    return v && typeof v === 'object' ? (v as Record<string, unknown>) : null;
  } catch {
    return null;
  }
}

export async function watchRequest(req: Request, env: Env, findProduct: (slug: string) => Promise<ApiProduct | undefined>): Promise<Response> {
  if (!fromSite(req, env)) return json({ error: 'forbidden' }, 403);
  if (!env.WATCHES || !env.EMAIL || env.EMAIL_ENABLED === '0') return json({ error: 'unavailable', message: 'Email updates aren’t available at the moment.' }, 503);
  const ip = req.headers.get('CF-Connecting-IP') ?? 'unknown';
  if (env.WATCH_LIMIT && !(await env.WATCH_LIMIT.limit({ key: `watch:${ip}` })).success) return json({ error: 'busy', message: 'Too many requests. Try again in a minute.' }, 429);
  const b = await body(req);
  const product = typeof b?.product === 'string' && SLUG.test(b.product) ? await findProduct(b.product) : undefined;
  const result = await askToWatch(env, typeof b?.email === 'string' ? b.email : '', product);
  if (result === 'invalid-email') return json({ error: 'invalid-email', message: 'That doesn’t look like an email address.' }, 400);
  if (result === 'unknown-product') return json({ error: 'unknown-product', message: 'That product isn’t on Unearthed.' }, 400);
  if (result === 'not-sent') return json({ error: 'unavailable', message: 'We couldn’t send the email just now. Try again later.' }, 503);
  log('watch.requested', { product: product?.slug, result: String(result) });
  return json({ ok: true }, 202);
}

export async function confirmRequest(req: Request, env: Env): Promise<Response> {
  if (!fromSite(req, env)) return json({ error: 'forbidden' }, 403);
  if (!env.WATCHES) return json({ error: 'unavailable' }, 503);
  const b = await body(req);
  const done = typeof b?.token === 'string' ? await confirmWatch(env, b.token) : null;
  if (done) log('watch.confirmed', { product: done.product });
  return done ? json({ ok: true, product: done.product }) : json({ error: 'expired', message: 'That link has expired or was already used.' }, 400);
}

/** From the alerts page (JSON), or a mail client's one-click unsubscribe (query string, RFC 8058). */
export async function stopRequest(req: Request, env: Env, url: URL): Promise<Response> {
  if (!env.WATCHES) return json({ error: 'unavailable' }, 503);
  const q = url.searchParams;
  const b = q.has('h') ? { h: q.get('h'), k: q.get('k') } : fromSite(req, env) ? await body(req) : null;
  const ok =
    typeof b?.h === 'string' && typeof b?.k === 'string' && (await stopWatching(env, b.h, b.k, typeof b.product === 'string' ? b.product : undefined));
  if (ok) log('watch.stopped', { product: typeof b?.product === 'string' ? b.product : 'all', oneClick: q.has('h') });
  return ok ? json({ ok: true }) : json({ error: 'invalid', message: 'That link isn’t valid.' }, 400);
}
