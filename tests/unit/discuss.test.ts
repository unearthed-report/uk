import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { discussRequest, marker, type DiscussDeps } from '../../worker/src/discuss.ts';
import { setWriteGap } from '../../worker/src/github.ts';
import type { Env } from '../../worker/src/env.ts';
import type { ApiProduct } from '../../worker/src/watch.ts';

const lamp: ApiProduct = {
  slug: 'example-lamp',
  name: 'Black @metal desk lamp',
  page: 'https://example.org/products/example-lamp/',
  status: 'on-sale',
  listing_count: 1,
  report_count: 1,
};

const env = (over: Partial<Env> = {}) => ({ SUBMIT_PAGE: 'https://example.org/guides/submit/online/', GITHUB_REPO: 'owner/repo', ...over }) as Env;

/** A repository's discussions, as GitHub's GraphQL API answers for them. */
function fakeGitHub(opts: { discussions?: { url: string; body: string }[]; category?: boolean; enabled?: boolean; fail?: boolean } = {}) {
  const discussions = [...(opts.discussions ?? [])];
  const calls: { query: string; variables: Record<string, any> }[] = [];
  vi.stubGlobal('fetch', async (input: string, init: RequestInit = {}) => {
    expect(String(input)).toBe('https://api.github.com/graphql');
    const { query, variables } = JSON.parse(String(init.body)) as { query: string; variables: Record<string, any> };
    calls.push({ query, variables });
    if (opts.fail) return new Response('oops', { status: 502 });
    const ok = (data: unknown) => new Response(JSON.stringify({ data }), { headers: { 'Content-Type': 'application/json' } });
    if (query.includes('discussionCategory')) {
      return ok({ repository: { id: 'R_1', hasDiscussionsEnabled: opts.enabled ?? true, discussionCategory: (opts.category ?? true) ? { id: 'C_1' } : null } });
    }
    if (query.includes('discussions(')) {
      // Pages of two, to exercise paging.
      const start = variables.after ? Number(variables.after) : 0;
      const nodes = discussions.slice(start, start + 2);
      return ok({ repository: { discussions: { nodes, pageInfo: { hasNextPage: start + 2 < discussions.length, endCursor: String(start + 2) } } } });
    }
    if (query.includes('createDiscussion')) {
      const url = `https://github.com/owner/repo/discussions/${discussions.length + 1}`;
      discussions.push({ url, body: variables.input.body });
      return ok({ createDiscussion: { discussion: { url } } });
    }
    throw new Error(`unexpected query: ${query}`);
  });
  return { calls, discussions, created: () => calls.filter((c) => c.query.includes('createDiscussion')) };
}

function deps(over: Partial<DiscussDeps> = {}): DiscussDeps & { cache: Map<string, unknown> } {
  const cache = new Map<string, unknown>();
  return {
    cache,
    findProduct: async (slug) => (slug === lamp.slug ? lamp : undefined),
    token: async () => 'tok',
    cached: async (name, make) => {
      if (cache.has(name)) return cache.get(name) as never;
      const { value, seconds } = await make();
      if (seconds > 0) cache.set(name, value);
      return value;
    },
    ...over,
  };
}

const ask = (body: unknown, origin = 'https://example.org', headers: Record<string, string> = {}) =>
  new Request('https://api.example.org/api/discuss', { method: 'POST', headers: { Origin: origin, 'Content-Type': 'application/json', ...headers }, body: JSON.stringify(body) });

beforeEach(() => setWriteGap(0));
afterEach(() => {
  vi.unstubAllGlobals();
  setWriteGap(1000);
});

describe('discuss on GitHub', () => {
  it('opens a discussion on the first request, and sends everyone after to the same one', async () => {
    const gh = fakeGitHub({ discussions: [{ url: 'https://github.com/owner/repo/discussions/1', body: `About something else\n${marker('other-lamp')}` }] });
    const d = deps();
    const res = await discussRequest(ask({ product: 'example-lamp' }), env(), d);
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ url: 'https://github.com/owner/repo/discussions/2' });

    const [made] = gh.created();
    expect(made!.variables.input).toMatchObject({ repositoryId: 'R_1', categoryId: 'C_1', title: 'Black @metal desk lamp (example-lamp)' });
    const body = made!.variables.input.body as string;
    expect(body).toContain('(https://example.org/products/example-lamp/)');
    expect(body).toContain('(https://example.org/guides/submit/)');
    expect(body).toContain('(https://example.org/about/right-of-reply/)');
    expect(body).not.toContain('@metal'); // no mentions from product names
    expect(body.endsWith(marker('example-lamp'))).toBe(true);

    // Remembered: the next request doesn't ask GitHub at all.
    const before = gh.calls.length;
    expect(await (await discussRequest(ask({ product: 'example-lamp' }), env(), d)).json()).toEqual({ url: 'https://github.com/owner/repo/discussions/2' });
    expect(gh.calls.length).toBe(before);

    // Elsewhere (nothing remembered), GitHub's list finds it, and nothing new is opened.
    expect(await (await discussRequest(ask({ product: 'example-lamp' }), env(), deps())).json()).toEqual({ url: 'https://github.com/owner/repo/discussions/2' });
    expect(gh.created()).toHaveLength(1);
  });

  it('finds a discussion by the marker in its body, however it was renamed, and looks through every page', async () => {
    const gh = fakeGitHub({
      discussions: [
        { url: 'https://github.com/owner/repo/discussions/1', body: marker('a') },
        { url: 'https://github.com/owner/repo/discussions/2', body: marker('b') },
        { url: 'https://github.com/owner/repo/discussions/3', body: `Renamed by a maintainer\n${marker('example-lamp')}` },
        { url: 'https://github.com/owner/repo/discussions/4', body: `A duplicate\n${marker('example-lamp')}` },
      ],
    });
    const res = await discussRequest(ask({ product: 'example-lamp' }), env({ DISCUSSION_CATEGORY: 'lamps' }), deps());
    expect(await res.json()).toEqual({ url: 'https://github.com/owner/repo/discussions/3' });
    expect(gh.created()).toHaveLength(0);
    expect(gh.calls[0]!.variables).toMatchObject({ owner: 'owner', name: 'repo', category: 'lamps' });
  });

  it('only takes requests from the site, for products it lists, within the rate limit', async () => {
    const gh = fakeGitHub();
    expect((await discussRequest(ask({ product: 'example-lamp' }, 'https://evil.example'), env(), deps())).status).toBe(403);
    expect((await discussRequest(ask({ product: 'not-on-the-site' }), env(), deps())).status).toBe(400);
    expect((await discussRequest(ask({ product: 'Not A Slug!' }), env(), deps())).status).toBe(400);
    expect((await discussRequest(new Request('https://api.example.org/api/discuss', { method: 'POST', headers: { Origin: 'https://example.org' }, body: '{' }), env(), deps())).status).toBe(400);
    const limited = env({ DISCUSS_LIMIT: { limit: async ({ key }) => ({ success: key !== 'discuss:192.0.2.1' }) } });
    expect((await discussRequest(ask({ product: 'example-lamp' }, undefined, { 'CF-Connecting-IP': '192.0.2.1' }), limited, deps())).status).toBe(429);
    expect(gh.calls).toHaveLength(0);
  });

  it('says it isn’t available, and remembers nothing, until Discussions and the category are set up', async () => {
    for (const setup of [{ category: false }, { enabled: false }, { fail: true }]) {
      const gh = fakeGitHub(setup);
      const d = deps();
      const res = await discussRequest(ask({ product: 'example-lamp' }), env(), d);
      expect(res.status).toBe(503);
      expect(((await res.json()) as { message: string }).message).toMatch(/aren’t available/);
      expect(d.cache.size).toBe(0);
      expect(gh.created()).toHaveLength(0);
    }
    // The App hasn't been granted Discussions yet: no token.
    fakeGitHub();
    const noToken = deps({ token: () => Promise.reject(new Error('GitHub POST /app/installations/1/access_tokens: 422')) });
    expect((await discussRequest(ask({ product: 'example-lamp' }), env(), noToken)).status).toBe(503);
  });
});
