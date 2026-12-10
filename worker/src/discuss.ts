/**
 * "Discuss on GitHub": one GitHub Discussion per product, opened by the App the first time someone
 * asks for it, not when the product is added (most products would never get one). The product page
 * POSTs here and goes to the address in the answer.
 *
 * Discussions are found again by the marker at the end of their body, not by title, so maintainers
 * can rename them. Each data centre keeps the answer for a day (the Cache API), so most requests
 * don't reach GitHub, and a discussion a maintainer deletes is replaced the next day. Listing the
 * category is exact (search isn't, as it lags), but two first requests at the same moment can still
 * open two discussions: close one as a duplicate.
 *
 * What stops abuse: requests only from the site's own pages, a per-IP rate limit, and only products
 * the site lists, each with at most one discussion. The worst anyone can do is open one for every
 * product.
 */
import { gh, GitHubError, githubFields } from './github.ts';
import { log } from './log.ts';
import { mdText } from './markdown.ts';
import { sitePage } from './email.ts';
import { siteOrigin, type Env } from './env.ts';
import type { ApiProduct } from './watch.ts';

/** The category's slug; maintainers make it in the repository's Discussions settings (GitHub has no API for that). */
export const DEFAULT_CATEGORY = 'products';
/** How long each data centre remembers a product's discussion. */
export const DISCUSSION_CACHE = 86_400;
const SLUG = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;
/** Pages of 100 discussions to look through before giving up (a runaway guard, not a real limit). */
const MAX_PAGES = 20;

export const marker = (slug: string) => `<!-- unearthed:product=${slug} -->`;

export interface DiscussDeps {
  findProduct: (slug: string) => Promise<ApiProduct | undefined>;
  /** An installation token with discussions: write. */
  token: () => Promise<string>;
  /** Remember a value in this data centre for `seconds` (index.ts's edgeCached); 0 seconds: don't. */
  cached: <T>(name: string, make: () => Promise<{ value: T; seconds: number }>) => Promise<T>;
}

interface GraphQLAnswer<T> {
  data?: T;
  errors?: { type?: string; message: string }[];
}

async function graphql<T>(token: string, query: string, variables: Record<string, unknown>): Promise<T> {
  const res = await gh<GraphQLAnswer<T>>(token, 'POST', '/graphql', { query, variables });
  if (res.errors?.length || !res.data) throw new GitHubError(200, `GitHub GraphQL: ${res.errors?.map((e) => e.message).join('; ') ?? 'no data'}`);
  return res.data;
}

interface Where {
  repositoryId: string;
  categoryId: string;
}

/** The repository's and the category's IDs, or null when the category doesn't exist (yet). */
async function where(token: string, repo: string, category: string): Promise<Where | null> {
  const [owner, name] = repo.split('/');
  const d = await graphql<{ repository: { id: string; hasDiscussionsEnabled: boolean; discussionCategory: { id: string } | null } | null }>(
    token,
    'query($owner: String!, $name: String!, $category: String!) { repository(owner: $owner, name: $name) { id hasDiscussionsEnabled discussionCategory(slug: $category) { id } } }',
    { owner, name, category },
  );
  const r = d.repository;
  return r?.hasDiscussionsEnabled && r.discussionCategory ? { repositoryId: r.id, categoryId: r.discussionCategory.id } : null;
}

/** The oldest discussion in the category with this product's marker. */
async function findDiscussion(token: string, repo: string, categoryId: string, slug: string): Promise<string | undefined> {
  const [owner, name] = repo.split('/');
  const mark = marker(slug);
  let after: string | null = null;
  for (let page = 0; page < MAX_PAGES; page++) {
    const d: {
      repository: { discussions: { nodes: { url: string; body: string }[]; pageInfo: { hasNextPage: boolean; endCursor: string | null } } };
    } = await graphql(
      token,
      'query($owner: String!, $name: String!, $category: ID!, $after: String) { repository(owner: $owner, name: $name) { discussions(first: 100, after: $after, categoryId: $category, orderBy: { field: CREATED_AT, direction: ASC }) { nodes { url body } pageInfo { hasNextPage endCursor } } } }',
      { owner, name, category: categoryId, after },
    );
    const found = d.repository.discussions.nodes.find((n) => n.body.includes(mark));
    if (found) return found.url;
    if (!d.repository.discussions.pageInfo.hasNextPage) return undefined;
    after = d.repository.discussions.pageInfo.endCursor;
  }
  log('discuss.too-many', { pages: MAX_PAGES }, 'warn');
  return undefined;
}

export function discussionBody(env: Env, p: ApiProduct): string {
  return [
    `**[${mdText(p.name)}](${p.page})** on Unearthed.`,
    '',
    `Questions and comments about this product. To add evidence of your own, such as photos of one you bought, [submit it](${sitePage(env, 'guides/submit/')}): only checked reports are published on the product page. If you make or sell it, see [right of reply](${sitePage(env, 'about/right-of-reply/')}).`,
    '',
    'Please stick to what you’ve seen yourself, and don’t post anyone’s personal details. Maintainers may hide comments or lock the discussion.',
    '',
    marker(p.slug),
  ].join('\n');
}

export const discussionTitle = (p: ApiProduct) => `${p.name} (${p.slug})`;

/** The product's discussion, opened now if it has none. Null: Discussions or the category aren't set up. */
export async function discussionFor(env: Env, token: string, p: ApiProduct): Promise<{ url: string; created: boolean } | null> {
  const at = await where(token, env.GITHUB_REPO, env.DISCUSSION_CATEGORY || DEFAULT_CATEGORY);
  if (!at) return null;
  const existing = await findDiscussion(token, env.GITHUB_REPO, at.categoryId, p.slug);
  if (existing) return { url: existing, created: false };
  const d = await graphql<{ createDiscussion: { discussion: { url: string } } }>(
    token,
    'mutation($input: CreateDiscussionInput!) { createDiscussion(input: $input) { discussion { url } } }',
    { input: { ...at, title: discussionTitle(p), body: discussionBody(env, p) } },
  );
  return { url: d.createDiscussion.discussion.url, created: true };
}

const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' } });
async function body(req: Request): Promise<{ product?: unknown } | null> {
  const text = await req.text().catch(() => '');
  if (text.length > 500) return null;
  try {
    const v = JSON.parse(text) as unknown;
    return v && typeof v === 'object' ? (v as { product?: unknown }) : null;
  } catch {
    return null;
  }
}

const UNAVAILABLE = () => json({ error: 'unavailable', message: 'Discussions aren’t available at the moment. Try again later.' }, 503);

export async function discussRequest(req: Request, env: Env, deps: DiscussDeps): Promise<Response> {
  if (req.headers.get('Origin') !== siteOrigin(env)) return json({ error: 'forbidden' }, 403);
  const ip = req.headers.get('CF-Connecting-IP') ?? 'unknown';
  if (env.DISCUSS_LIMIT && !(await env.DISCUSS_LIMIT.limit({ key: `discuss:${ip}` })).success) {
    return json({ error: 'busy', message: 'Too many requests. Try again in a minute.' }, 429);
  }
  const b = await body(req);
  const slug = typeof b?.product === 'string' && SLUG.test(b.product) ? b.product : undefined;
  const product = slug ? await deps.findProduct(slug) : undefined;
  if (!product) return json({ error: 'unknown-product', message: 'That product isn’t on Unearthed.' }, 400);

  try {
    const url = await deps.cached(`discussion?v=1&product=${product.slug}`, async () => {
      const found = await discussionFor(env, await deps.token(), product);
      if (found) log('discuss.opened', { product: product.slug, created: found.created });
      else log('discuss.not-set-up', { category: env.DISCUSSION_CATEGORY || DEFAULT_CATEGORY }, 'error');
      return { value: found?.url ?? null, seconds: found ? DISCUSSION_CACHE : 0 };
    });
    return url ? json({ url }) : UNAVAILABLE();
  } catch (e) {
    log('discuss.failed', { product: product.slug, error: e instanceof Error ? e.message : String(e), ...githubFields(e) }, 'error');
    return UNAVAILABLE();
  }
}
