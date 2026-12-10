/** GitHub REST calls: the App's installation token, and the git data API to open a pull request. */
import { base64ToBytes, base64url, bytesToBase64, utf8 } from './base64.ts';
import { appName, errorText, log } from './log.ts';

const API = 'https://api.github.com';
const UA = 'unearthed-submit';

export class GitHubError extends Error {
  constructor(
    readonly status: number,
    message: string,
    /** Set when GitHub is limiting us: seconds until we may try again, or 0 if it didn't say. */
    readonly retryAfter?: number,
    /** GitHub's X-GitHub-Request-Id for the call, which GitHub support can trace. */
    readonly requestId?: string,
  ) {
    super(message);
  }
  get rateLimited(): boolean {
    return this.retryAfter !== undefined;
  }
}

/** For log lines about a failed call: GitHub's status and request ID, if it was GitHub that failed. */
export const githubFields = (e: unknown): { github?: number; ghRequest?: string } =>
  e instanceof GitHubError ? { github: e.status, ghRequest: e.requestId } : {};

/**
 * Is this response GitHub limiting us, and for how long (seconds; 0 if it didn't say)? Primary
 * limits send `x-ratelimit-remaining: 0` and a reset time; secondary ("abuse") limits send
 * `retry-after`, or nothing, in which case GitHub asks for at least a minute, longer each time.
 * https://docs.github.com/en/rest/using-the-rest-api/rate-limits-for-the-rest-api
 */
export function rateLimitWait(status: number, headers: Headers, text: string, now = Date.now()): number | undefined {
  if (status !== 403 && status !== 429) return undefined;
  const after = Number(headers.get('retry-after'));
  if (headers.has('retry-after') && Number.isFinite(after)) return Math.max(1, Math.ceil(after));
  if (headers.get('x-ratelimit-remaining') === '0') {
    const reset = Number(headers.get('x-ratelimit-reset')) * 1000;
    return Number.isFinite(reset) && reset > now ? Math.ceil((reset - now) / 1000) + 1 : 0;
  }
  if (status === 429 || /rate limit|abuse/i.test(text)) return 0;
  return undefined;
}

/**
 * GitHub asks integrations to make writes one at a time, at least a second apart, to stay clear of
 * its secondary limits. Each Worker instance keeps to that; the submission queue runs one job at a
 * time on top (see pacing.ts).
 */
let writeGapMs = 1000;
let lastWrite = 0;
/** For tests. */
export const setWriteGap = (ms: number) => {
  writeGapMs = ms;
  lastWrite = 0;
};
async function spaceWrites(): Promise<void> {
  const wait = lastWrite + writeGapMs - Date.now();
  if (wait > 0) await new Promise((r) => setTimeout(r, wait));
  lastWrite = Date.now();
}

export async function gh<T>(token: string, method: string, path: string, body?: unknown): Promise<T> {
  if (method !== 'GET' && method !== 'HEAD' && writeGapMs > 0) await spaceWrites();
  const res = await fetch(`${API}${path}`, {
    method,
    headers: {
      Authorization: `Bearer ${token}`,
      Accept: 'application/vnd.github+json',
      'X-GitHub-Api-Version': '2022-11-28',
      'User-Agent': UA,
      ...(body !== undefined && { 'Content-Type': 'application/json' }),
    },
    ...(body !== undefined && { body: JSON.stringify(body) }),
  });
  const remaining = Number(res.headers.get('x-ratelimit-remaining') ?? NaN);
  const limit = Number(res.headers.get('x-ratelimit-limit') ?? NaN);
  // Each hour's budget once, as it runs low (a tenth left), and every time GitHub refuses a call.
  if (remaining < limit / 10 && remaining % 50 === 0) {
    log('github.rate-limit-low', { remaining, limit, resource: res.headers.get('x-ratelimit-resource') ?? undefined }, 'warn');
  }
  if (!res.ok) {
    const text = await res.text();
    const retryAfter = rateLimitWait(res.status, res.headers, text);
    const requestId = res.headers.get('x-github-request-id') ?? undefined;
    if (retryAfter !== undefined) log('github.rate-limited', { method, path: path.split('?')[0], status: res.status, retryAfter, ghRequest: requestId }, 'warn');
    throw new GitHubError(res.status, `GitHub ${method} ${path}: ${res.status} ${text}`, retryAfter, requestId);
  }
  return (res.status === 204 ? undefined : await res.json()) as T;
}

// --- App authentication -------------------------------------------------------------------------

function derLength(n: number): number[] {
  if (n < 0x80) return [n];
  const bytes: number[] = [];
  for (let v = n; v > 0; v >>= 8) bytes.unshift(v & 0xff);
  return [0x80 | bytes.length, ...bytes];
}

/** GitHub issues App keys as PKCS#1 ("BEGIN RSA PRIVATE KEY"); WebCrypto only imports PKCS#8. */
export function pemToPkcs8(pem: string): Uint8Array {
  const normalised = pem.replace(/\\n/g, '\n');
  const b64 = normalised.replace(/-----[^-]+-----/g, '').replace(/\s+/g, '');
  const der = base64ToBytes(b64);
  if (!/BEGIN RSA PRIVATE KEY/.test(normalised)) return der;
  const algId = [0x30, 0x0d, 0x06, 0x09, 0x2a, 0x86, 0x48, 0x86, 0xf7, 0x0d, 0x01, 0x01, 0x01, 0x05, 0x00];
  const inner = [0x02, 0x01, 0x00, ...algId, 0x04, ...derLength(der.length)];
  const head = [0x30, ...derLength(inner.length + der.length), ...inner];
  const out = new Uint8Array(head.length + der.length);
  out.set(head, 0);
  out.set(der, head.length);
  return out;
}

export async function appJwt(appId: string, privateKeyPem: string, now = Date.now()): Promise<string> {
  const key = await crypto.subtle.importKey(
    'pkcs8',
    pemToPkcs8(privateKeyPem) as BufferSource,
    { name: 'RSASSA-PKCS1-v1_5', hash: 'SHA-256' },
    false,
    ['sign'],
  );
  const t = Math.floor(now / 1000);
  const enc = (o: unknown) => base64url(utf8(JSON.stringify(o)));
  const unsigned = `${enc({ alg: 'RS256', typ: 'JWT' })}.${enc({ iat: t - 60, exp: t + 540, iss: appId })}`;
  const sig = new Uint8Array(await crypto.subtle.sign('RSASSA-PKCS1-v1_5', key, utf8(unsigned)));
  return `${unsigned}.${base64url(sig)}`;
}

/** Installation tokens last an hour; reuse one while the Worker instance is warm (saves 2 API calls and an RSA signature). */
const tokenCache = new Map<string, { token: string; expires: number }>();

/** What the submission queue, listing checks and photo moves use. */
export const SUBMISSION_PERMISSIONS: Record<string, string> = { contents: 'write', pull_requests: 'write', issues: 'write' };
/** "Discuss on GitHub" (discuss.ts): finding and opening product discussions, nothing else. */
export const DISCUSSION_PERMISSIONS: Record<string, string> = { discussions: 'write' };

/**
 * A token limited to `permissions`. Each set gets its own token, so asking for one the App hasn't
 * been granted yet (it fails) doesn't stop the others.
 */
export async function installationToken(appId: string, privateKeyPem: string, repo: string, permissions = SUBMISSION_PERMISSIONS): Promise<string> {
  const key = `${appId} ${repo} ${JSON.stringify(permissions)}`;
  const cached = tokenCache.get(key);
  if (cached && cached.expires > Date.now() + 5 * 60_000) return cached.token;
  const jwt = await appJwt(appId, privateKeyPem);
  const inst = await gh<{ id: number }>(jwt, 'GET', `/repos/${repo}/installation`);
  const tok = await gh<{ token: string; expires_at: string }>(jwt, 'POST', `/app/installations/${inst.id}/access_tokens`, {
    repositories: [repo.split('/')[1]],
    permissions,
  });
  tokenCache.set(key, { token: tok.token, expires: Date.parse(tok.expires_at) || Date.now() + 30 * 60_000 });
  log('github.token', { app: appName(appId), appId, permissions: Object.entries(permissions).map(([k, v]) => `${k}:${v}`) });
  return tok.token;
}

// --- Repository access --------------------------------------------------------------------------

/** Read a text file from the base branch, or null if it doesn't exist. */
export async function readFile(token: string, repo: string, ref: string, path: string): Promise<string | null> {
  try {
    const f = await gh<{ content: string; encoding: string }>(token, 'GET', `/repos/${repo}/contents/${path.split('/').map(encodeURIComponent).join('/')}?ref=${encodeURIComponent(ref)}`);
    return new TextDecoder().decode(base64ToBytes(f.content.replace(/\s/g, '')));
  } catch (e) {
    if (e instanceof GitHubError && e.status === 404) return null;
    throw e;
  }
}

export interface NewFile {
  path: string;
  content: string | Uint8Array;
}

export interface PullRequestInput {
  repo: string;
  base: string;
  branch: string;
  files: NewFile[];
  message: string;
  /** Credited with a Co-authored-by line: the commit itself is the App's, so GitHub signs it. */
  coAuthor: { name: string; email: string };
  title: string;
  body: string;
  labels?: string[];
}

/**
 * Point `branch` at `baseSha` (creating it, or resetting one left by an earlier failed attempt),
 * then make one commit on it with GraphQL's createCommitOnBranch. GitHub signs commits made that
 * way, so they pass the "signed commits" rule on main; commits made through the REST Git API with
 * an author of our choosing, or pushed with git, wouldn't be. Returns the commit's SHA.
 */
export async function commitOnNewBranch(
  token: string,
  repo: string,
  branch: string,
  baseSha: string,
  message: string,
  additions: NewFile[],
  deletions: string[] = [],
): Promise<string> {
  const r = `/repos/${repo}`;
  try {
    await gh(token, 'POST', `${r}/git/refs`, { ref: `refs/heads/${branch}`, sha: baseSha });
  } catch (e) {
    if (!(e instanceof GitHubError && e.status === 422)) throw e;
    // Left over from an earlier attempt that failed before the pull request was opened.
    await gh(token, 'PATCH', `${r}/git/refs/heads/${branch}`, { sha: baseSha, force: true });
  }
  const [headline, ...rest] = message.split('\n');
  const res = await gh<{ data?: { createCommitOnBranch?: { commit: { oid: string } } }; errors?: { message: string }[] }>(token, 'POST', '/graphql', {
    query: 'mutation($input: CreateCommitOnBranchInput!) { createCommitOnBranch(input: $input) { commit { oid } } }',
    variables: {
      input: {
        branch: { repositoryNameWithOwner: repo, branchName: branch },
        expectedHeadOid: baseSha,
        message: { headline, body: rest.join('\n').replace(/^\n+/, '') },
        fileChanges: {
          additions: additions.map((a) => ({ path: a.path, contents: typeof a.content === 'string' ? bytesToBase64(new TextEncoder().encode(a.content)) : bytesToBase64(a.content) })),
          deletions: deletions.map((path) => ({ path })),
        },
      },
    },
  });
  const oid = res?.data?.createCommitOnBranch?.commit.oid;
  if (!oid) throw new Error(`createCommitOnBranch on ${branch}: ${res?.errors?.map((e) => e.message).join('; ') ?? 'no commit'}`);
  return oid;
}

/** An existing pull request from this branch (open or not). */
async function findPullRequest(token: string, repo: string, branch: string): Promise<{ url: string; number: number } | null> {
  const owner = repo.split('/')[0]!;
  const prs = await gh<{ html_url: string; number: number }[]>(token, 'GET', `/repos/${repo}/pulls?state=all&head=${encodeURIComponent(`${owner}:${branch}`)}`);
  return prs[0] ? { url: prs[0].html_url, number: prs[0].number } : null;
}

/**
 * One commit on a new branch, then a pull request. Safe to repeat after a partial failure: if the
 * branch already has a pull request it is returned; if only the branch exists it is reset to the
 * new commit.
 */
export async function openPullRequest(token: string, p: PullRequestInput): Promise<{ url: string; number: number }> {
  const r = `/repos/${p.repo}`;
  const existing = await findPullRequest(token, p.repo, p.branch);
  if (existing) return existing;
  const baseRef = await gh<{ object: { sha: string } }>(token, 'GET', `${r}/git/ref/heads/${encodeURIComponent(p.base)}`);
  const message = `${p.message.trimEnd()}\n\nCo-authored-by: ${p.coAuthor.name.replace(/[<>\n]/g, '')} <${p.coAuthor.email}>`;
  await commitOnNewBranch(token, p.repo, p.branch, baseRef.object.sha, message, p.files);
  let pr: { url: string; number: number };
  try {
    const made = await gh<{ html_url: string; number: number }>(token, 'POST', `${r}/pulls`, { title: p.title, head: p.branch, base: p.base, body: p.body });
    pr = { url: made.html_url, number: made.number };
  } catch (e) {
    const again = e instanceof GitHubError && e.status === 422 ? await findPullRequest(token, p.repo, p.branch) : null;
    if (!again) throw e;
    return again;
  }
  if (p.labels?.length) await gh(token, 'POST', `${r}/issues/${pr.number}/labels`, { labels: p.labels }).catch(() => undefined);
  return pr;
}

/** Pull requests in the repository opened by this GitHub user (newest first). */
export async function pullRequestsBy(token: string, repo: string, login: string): Promise<{ number: number; url: string; title: string; state: 'open' | 'merged' | 'closed'; createdAt: string }[]> {
  const q = encodeURIComponent(`repo:${repo} is:pr author:${login}`);
  const res = await gh<{ items: { number: number; html_url: string; title: string; state: string; created_at: string; pull_request?: { merged_at: string | null } }[] }>(
    token,
    'GET',
    `/search/issues?q=${q}&sort=created&order=desc&per_page=30`,
  );
  return res.items.map((i) => ({
    number: i.number,
    url: i.html_url,
    title: i.title,
    state: i.pull_request?.merged_at ? 'merged' : i.state === 'closed' ? 'closed' : 'open',
    createdAt: i.created_at,
  }));
}

/** Every file path under `prefix` on a branch (one call for the whole tree). */
export async function listFiles(token: string, repo: string, ref: string, prefix: string): Promise<string[]> {
  const t = await gh<{ tree: { path: string; type: string }[]; truncated: boolean }>(token, 'GET', `/repos/${repo}/git/trees/${encodeURIComponent(ref)}?recursive=1`);
  return t.tree.filter((e) => e.type === 'blob' && e.path.startsWith(prefix)).map((e) => e.path);
}

/** Open pull requests from branches starting with `prefix` (the App's own, e.g. "checks/"). */
export async function openPullRequestsFrom(token: string, repo: string, prefix: string): Promise<{ url: string; number: number }[]> {
  const prs = await gh<{ html_url: string; number: number; head: { ref: string } }[]>(token, 'GET', `/repos/${repo}/pulls?state=open&per_page=100`);
  return prs.filter((p) => p.head.ref.startsWith(prefix)).map((p) => ({ url: p.html_url, number: p.number }));
}

/**
 * Propose changes to `base` as a pull request that merges itself once CI passes (through the merge
 * queue), rather than committing to it directly: the App has no way past the branch's rules.
 * `files` were read at commit `readAt`; any of them changed on `base` since then are left out
 * rather than overwritten. Returns the pull request and the paths left out (no pull request if
 * nothing is left). If auto-merge can't be switched on, the pull request stays open for a person.
 */
export async function proposeChanges(
  token: string,
  p: {
    repo: string;
    base: string;
    branch: string;
    readAt: string;
    files: { path: string; content: string }[];
    message: (files: { path: string }[]) => string;
    title: (files: { path: string }[]) => string;
    labels?: string[];
  },
): Promise<{ pr: { url: string; number: number; sha: string } | null; skipped: string[] }> {
  const r = `/repos/${p.repo}`;
  const head = await gh<{ object: { sha: string } }>(token, 'GET', `${r}/git/ref/heads/${encodeURIComponent(p.base)}`);
  let files = p.files;
  let skipped: string[] = [];
  if (head.object.sha !== p.readAt) {
    const cmp = await gh<{ files?: { filename: string }[] }>(token, 'GET', `${r}/compare/${p.readAt}...${head.object.sha}`);
    const touched = new Set((cmp.files ?? []).map((f) => f.filename));
    skipped = files.filter((f) => touched.has(f.path)).map((f) => f.path);
    files = files.filter((f) => !touched.has(f.path));
  }
  if (!files.length) return { pr: null, skipped };
  const message = p.message(files);
  const sha = await commitOnNewBranch(token, p.repo, p.branch, head.object.sha, message, files);
  const made = await gh<{ html_url: string; number: number; node_id: string }>(token, 'POST', `${r}/pulls`, {
    title: p.title(files),
    head: p.branch,
    base: p.base,
    body: message.split('\n').slice(2).join('\n'),
  });
  if (p.labels?.length) await gh(token, 'POST', `${r}/issues/${made.number}/labels`, { labels: p.labels }).catch(() => undefined);
  log('github.pr-opened', { pr: made.number, branch: p.branch, files: files.length, skipped: skipped.length ? skipped : undefined });
  await enableAutoMerge(token, made.node_id).catch((e) => log('github.auto-merge-failed', { pr: made.number, error: errorText(e), ...githubFields(e) }, 'warn'));
  return { pr: { url: made.html_url, number: made.number, sha }, skipped };
}

/** Merge the pull request once its checks pass (with a merge queue: join the queue then). */
async function enableAutoMerge(token: string, pullRequestId: string): Promise<void> {
  const res = await gh<{ errors?: { message: string }[] }>(token, 'POST', '/graphql', {
    query: 'mutation($id: ID!) { enablePullRequestAutoMerge(input: { pullRequestId: $id, mergeMethod: MERGE }) { clientMutationId } }',
    variables: { id: pullRequestId },
  });
  if (res?.errors?.length) throw new Error(res.errors.map((e) => e.message).join('; '));
}

/**
 * Open an issue, unless an open one with the same title and label already exists (so a recurring
 * problem doesn't open a new issue every day). Returns the issue's URL.
 */
export async function openIssueOnce(token: string, repo: string, p: { title: string; body: string; label: string }): Promise<string> {
  const open = await gh<{ number: number; title: string; html_url: string; pull_request?: unknown }[]>(
    token,
    'GET',
    `/repos/${repo}/issues?state=open&labels=${encodeURIComponent(p.label)}&per_page=100`,
  );
  const same = open.find((i) => !i.pull_request && i.title === p.title);
  if (same) {
    log('github.issue', { issue: same.number, label: p.label, title: p.title, existing: true });
    return same.html_url;
  }
  const made = await gh<{ number: number; html_url: string }>(token, 'POST', `/repos/${repo}/issues`, { title: p.title, body: p.body, labels: [p.label] });
  log('github.issue', { issue: made.number, label: p.label, title: p.title, existing: false });
  return made.html_url;
}
