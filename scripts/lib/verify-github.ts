/**
 * The GitHub calls `/verify`'s slimming makes (scripts/verify-slim.ts, scripts/verify-commit.ts).
 * Only `fetch`, so the commit job runs it with plain `node` and nothing from npm.
 */
import { staleWith, type PrFile, type Review } from './verify-plan.ts';

export async function gh<T>(token: string, method: string, url: string, body?: unknown, accept = 'application/vnd.github+json'): Promise<T> {
  const res = await fetch(url.startsWith('https://') ? url : `https://api.github.com${url}`, {
    method,
    headers: {
      Authorization: `Bearer ${token}`,
      Accept: accept,
      'X-GitHub-Api-Version': '2022-11-28',
      'User-Agent': 'unearthed-verify',
      ...(body !== undefined && { 'Content-Type': 'application/json' }),
    },
    ...(body !== undefined && { body: JSON.stringify(body) }),
  });
  if (!res.ok) throw new Error(`${method} ${url}: ${res.status} ${await res.text()}`);
  if (accept.endsWith('.raw')) return new Uint8Array(await res.arrayBuffer()) as T;
  return (res.status === 204 ? undefined : await res.json()) as T;
}

export interface Pull {
  number: number;
  state: string;
  created_at: string;
  title: string;
  html_url: string;
  user: { login: string; id: number; type: string };
  head: { ref: string; sha: string; repo: { full_name: string } | null };
}

export const getPull = (token: string, repo: string, pr: number) => gh<Pull>(token, 'GET', `/repos/${repo}/pulls/${pr}`);

/** A pull request's files, every page (GitHub lists up to 3,000). */
export async function prFiles(token: string, repo: string, pr: number): Promise<PrFile[]> {
  const out: PrFile[] = [];
  for (let page = 1; ; page++) {
    const batch = await gh<PrFile[]>(token, 'GET', `/repos/${repo}/pulls/${pr}/files?per_page=100&page=${page}`);
    out.push(...batch);
    if (batch.length < 100) return out;
  }
}

/** A pull request's reviews, oldest first, every page. */
export async function reviews(token: string, repo: string, pr: number): Promise<Review[]> {
  const out: Review[] = [];
  for (let page = 1; ; page++) {
    const batch = await gh<Review[]>(token, 'GET', `/repos/${repo}/pulls/${pr}/reviews?per_page=100&page=${page}`);
    out.push(...batch);
    if (batch.length < 100) return out;
  }
}

/** Open pull requests from a branch of this repository. */
export const openPullsFrom = (token: string, repo: string, branch: string) =>
  gh<{ number: number; html_url: string }[]>(token, 'GET', `/repos/${repo}/pulls?state=open&head=${encodeURIComponent(`${repo.split('/')[0]}:${branch}`)}`);

/** The commit `main` points at now. */
export const mainSha = async (token: string, repo: string) => (await gh<{ object: { sha: string } }>(token, 'GET', `/repos/${repo}/git/ref/heads/main`)).object.sha;

/** Whether anything (a file or a folder) is at a path at a commit. */
export async function pathExists(token: string, repo: string, ref: string, p: string): Promise<boolean> {
  try {
    await gh(token, 'GET', `/repos/${repo}/contents/${apiPath(p)}?ref=${ref}`);
    return true;
  } catch (e) {
    if (/: 404 /.test(String(e))) return false;
    throw e;
  }
}

/** The blob SHA of a file at a commit, or null if it isn't there (or is a directory). */
async function blobAt(token: string, repo: string, ref: string, p: string): Promise<string | null> {
  try {
    const c = await gh<{ type?: string; sha?: string }>(token, 'GET', `/repos/${repo}/contents/${apiPath(p)}?ref=${ref}`);
    return c.type === 'file' && c.sha ? c.sha : null;
  } catch (e) {
    if (/: 404 /.test(String(e))) return null;
    throw e;
  }
}

/** Files the pull request touches that `main` (at the commit given) has changed since `sha` branched from it. */
export async function staleFiles(token: string, repo: string, sha: string, main: string, files: PrFile[]): Promise<string[]> {
  const base = await gh<{ merge_base_commit: { sha: string } }>(token, 'GET', `/repos/${repo}/compare/${main}...${sha}?per_page=1`);
  return staleWith(files, (ref, p) => blobAt(token, repo, ref, p), base.merge_base_commit.sha, main);
}

/** A path for the REST API, each segment encoded. */
export const apiPath = (p: string) => p.split('/').map(encodeURIComponent).join('/');
