/**
 * Showing web submissions and where they're up to: on the submission form and /submissions/mine/
 * ("Your submissions"), and on /submissions/ (everything in progress). Data comes from the API Worker.
 */

/** The sign-in session (from `#session=`, after GitHub sign-in), shared by the form and /submissions/mine/ in this tab. */
export const SESSION_KEY = 'unearthed-session';

export type State = 'queued' | 'waiting' | 'failed' | 'open' | 'merged' | 'closed';

export interface PublicSubmission {
  id: string;
  state: State;
  title: string;
  listing: string;
  submittedBy: string;
  createdAt: string;
  updatedAt: string;
  pr?: { number: number; url: string };
  message?: string;
  /** When busy: when its pull request should open. */
  expectedAt?: string;
}

export interface OwnPullRequest {
  number: number;
  url: string;
  title: string;
  state: 'open' | 'merged' | 'closed';
  createdAt: string;
}

export const STATE_LABEL: Record<State, string> = {
  queued: 'Queued: the pull request usually opens within a few minutes',
  waiting: 'Waiting for GitHub: we’ll keep trying',
  failed: 'Couldn’t open a pull request: a maintainer will look at it',
  open: 'Pull request open: waiting for a maintainer to check it',
  merged: 'Accepted',
  closed: 'Closed without being merged',
};

/** Tone for the badge: matches .form-status[data-tone]. */
export const STATE_TONE: Record<State, 'info' | 'ok' | 'error'> = {
  queued: 'info',
  waiting: 'info',
  failed: 'error',
  open: 'info',
  merged: 'ok',
  closed: 'info',
};

/** Still waiting for something to happen (worth polling). */
export const isPending = (s: State) => s === 'queued' || s === 'waiting';

const el = <K extends keyof HTMLElementTagNameMap>(tag: K, props: Partial<HTMLElementTagNameMap[K]> = {}, ...children: (Node | string)[]) => {
  const e = Object.assign(document.createElement(tag), props);
  e.append(...children);
  return e;
};

const date = (iso: string) => new Date(iso).toLocaleDateString('en-GB', { day: 'numeric', month: 'short', year: 'numeric' });

/** "Busy: it should open on GitHub at about 14:20" (with the date if it isn't today), or null if it's due within a few minutes. */
export function expectedText(s: Pick<PublicSubmission, 'state' | 'expectedAt'>, now = new Date()): string | null {
  if (!s.expectedAt || !isPending(s.state)) return null;
  const at = new Date(s.expectedAt);
  if (Number.isNaN(at.getTime()) || at.getTime() - now.getTime() < 5 * 60_000) return null;
  const time = at.toLocaleTimeString('en-GB', { hour: '2-digit', minute: '2-digit' });
  const day = at.toDateString() === now.toDateString() ? '' : ` on ${at.toLocaleDateString('en-GB', { weekday: 'short', day: 'numeric', month: 'short' })}`;
  return `Lots of evidence is coming in, so it’s waiting its turn: it should open on GitHub at about ${time}${day}.`;
}

export function submissionItem(s: PublicSubmission, opts: { showSubmitter?: boolean; highlight?: boolean } = {}): HTMLLIElement {
  const li = el('li', { className: 'card p-4', id: s.id });
  if (opts.highlight) li.classList.add('ring-2', 'ring-hazard');
  const badge = el('p', { className: 'form-status mt-2', textContent: STATE_LABEL[s.state] });
  badge.dataset.tone = STATE_TONE[s.state];
  li.append(
    el('p', {}, el('strong', { textContent: s.title }), ' ', el('span', { className: 'text-muted text-sm', textContent: `(${s.listing})` })),
    el(
      'p',
      { className: 'text-sm text-muted mt-1' },
      `Reference ${s.id} · sent ${date(s.createdAt)}${opts.showSubmitter ? ` · by ${s.submittedBy}` : ''}`,
    ),
    badge,
  );
  if (s.message && s.state !== 'open') li.append(el('p', { className: 'text-sm text-muted mt-1', textContent: s.message }));
  const expected = expectedText(s);
  if (expected) li.append(el('p', { className: 'text-sm text-muted mt-1', textContent: expected }));
  if (s.pr) li.append(el('p', { className: 'mt-2' }, el('a', { href: s.pr.url, textContent: `Pull request #${s.pr.number} on GitHub` })));
  return li;
}

export function pullRequestItem(p: OwnPullRequest): HTMLLIElement {
  return el(
    'li',
    { className: 'card p-4' },
    el('p', {}, el('a', { href: p.url, textContent: p.title })),
    el('p', { className: 'text-sm text-muted mt-1' }, `#${p.number} · opened ${date(p.createdAt)} · ${p.state}`),
  );
}

export const list = (items: HTMLLIElement[]) => el('ul', { className: 'grid gap-3 mt-3 list-none p-0' }, ...items);

/** "Your submissions": the body of GET /api/me/submissions, or null if there's nothing yet. */
export function mineList(body: { submissions?: PublicSubmission[]; pullRequests?: OwnPullRequest[] }): Node[] | null {
  const subs = body.submissions ?? [];
  const prs = body.pullRequests ?? [];
  if (!subs.length && !prs.length) return null;
  const parts: Node[] = [];
  if (subs.length) parts.push(list(subs.map((s) => submissionItem(s))));
  if (prs.length) parts.push(el('h3', { className: 'mt-6', textContent: 'Pull requests you opened on GitHub' }), list(prs.map(pullRequestItem)));
  return parts;
}

/** /submissions/mine/: your own submissions, after signing in with GitHub. */
export function startMySubmissions() {
  const root = document.getElementById('my-submissions-app');
  if (!root) return;
  const api = root.dataset.api!;
  const slot = (name: string) => root.querySelector<HTMLElement>(`[data-slot="${name}"]`)!;
  const out = slot('list');
  const hash = new URLSearchParams(location.hash.slice(1));
  if (hash.get('session')) sessionStorage.setItem(SESSION_KEY, hash.get('session')!);
  if (hash.get('error')) Object.assign(slot('auth-error'), { textContent: hash.get('error')!, hidden: false });
  if (hash.has('session') || hash.has('error')) history.replaceState(null, '', location.pathname + location.search);

  let token = sessionStorage.getItem(SESSION_KEY);
  let refresh: ReturnType<typeof setTimeout> | undefined;
  const showSignedIn = (signedIn: boolean) => root.querySelectorAll<HTMLElement>('[data-when]').forEach((e) => (e.hidden = (e.dataset.when === 'signed-in') !== signedIn));
  const signOut = () => {
    clearTimeout(refresh);
    token = null;
    sessionStorage.removeItem(SESSION_KEY);
    showSignedIn(false);
  };
  root.querySelector('[data-action="sign-out"]')!.addEventListener('click', signOut);

  const get = (path: string) => fetch(`${api}${path}`, { headers: { Authorization: `Bearer ${token}` } });
  async function load() {
    try {
      const [me, mine] = await Promise.all([get('/api/me'), get('/api/me/submissions')]);
      if (me.status === 401 || mine.status === 401) return signOut();
      if (!me.ok || !mine.ok) throw new Error(String(mine.status));
      slot('login').textContent = String(((await me.json()) as { login?: string }).login ?? '');
      const body = (await mine.json()) as { submissions?: PublicSubmission[]; pullRequests?: OwnPullRequest[] };
      out.replaceChildren(...(mineList(body) ?? [el('p', { textContent: 'Nothing yet. What you send through the online form will be listed here.' })]));
      // Something still on its way to GitHub: check again shortly.
      if (body.submissions?.some((s) => isPending(s.state))) refresh = setTimeout(() => void load(), 30_000);
    } catch {
      out.replaceChildren(el('p', { textContent: 'Couldn’t load your submissions just now. Try again later.' }));
    }
  }
  showSignedIn(!!token);
  if (token) void load();
}

/** /submissions/: everything in progress. */
export async function startSubmissionsPage() {
  const root = document.getElementById('submissions-app');
  if (!root) return;
  const api = root.dataset.api!;
  const out = root.querySelector<HTMLElement>('[data-slot="list"]')!;
  const target = decodeURIComponent(location.hash.slice(1));
  try {
    const r = await fetch(`${api}/api/submissions`);
    if (!r.ok) throw new Error(String(r.status));
    const { submissions } = (await r.json()) as { submissions: PublicSubmission[] };
    // Something linked by reference but no longer in progress (e.g. merged): show it too.
    if (target && !submissions.some((s) => s.id === target)) {
      const one = await fetch(`${api}/api/submissions/${encodeURIComponent(target)}`).catch(() => null);
      if (one?.ok) submissions.unshift(((await one.json()) as { submission: PublicSubmission }).submission);
    }
    if (!submissions.length) {
      out.replaceChildren(el('p', { textContent: 'Nothing in progress right now.' }));
      return;
    }
    const groups: [string, State[]][] = [
      ['Not yet on GitHub', ['queued', 'waiting', 'failed']],
      ['Pull request open', ['open']],
      ['Finished', ['merged', 'closed']],
    ];
    out.replaceChildren(
      ...groups.flatMap(([heading, states]) => {
        const items = submissions.filter((s) => states.includes(s.state));
        return items.length ? [el('h2', { textContent: `${heading} (${items.length})`, className: 'mt-6' }), list(items.map((s) => submissionItem(s, { showSubmitter: true, highlight: s.id === target })))] : [];
      }),
    );
    if (target) document.getElementById(target)?.scrollIntoView();
  } catch {
    out.replaceChildren(el('p', { textContent: 'Couldn’t reach the submission service. Try again later.' }));
  }
}
