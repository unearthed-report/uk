/**
 * The plan `/verify` slims a pull request by (docs/submission-store.md, phase 3), and the checks
 * the commit job makes before acting on one. No dependencies, so the job holding the App's key
 * runs it with plain `node`, without installing anything from npm (scripts/verify-commit.ts).
 */

/** A file in a pull request, as GitHub's "list pull request files" gives it. */
export interface PrFile {
  filename: string;
  status: 'added' | 'removed' | 'modified' | 'renamed' | 'copied' | 'changed' | 'unchanged';
  previous_filename?: string;
}

/** Written by the prepare job (scripts/verify-slim.ts) as plan.json, next to files/ and photos/. */
export interface SlimPlan {
  pr: number;
  /** The commit everything was read at: on a fork, the one the commenter approved. */
  sha: string;
  headRef: string;
  /**
   * `branch`: a branch in this repository, moved to the new commit. `replace` (a fork, which the
   * App can't push to): the new commit goes on verified/<pr>, opened as a replacement pull request.
   */
  mode: 'branch' | 'replace';
  /** The repository the pull request's head is in (`owner/name`): this one, or the fork. */
  headRepo: string;
  /** Files of the new commit; `file` is a name in files/. */
  additions: { path: string; file: string }[];
  deletions: string[];
  /** Full photos to store; `file` is a name in photos/. */
  photos: { sha256: string; path: string; file: string }[];
  level: string;
  note?: string;
  /** Who commented `/verify`. */
  by: string;
  /** A fork's new report folders, moved to the names `/verify` gave them (additions use the new paths). */
  moves?: { from: string; to: string }[];
  /** The replacement's title, if it was worked out. */
  title?: string;
  /** Full-size photos that weren't JPEGs, stored as `.jpg`: `from` is the pull request's path, `to` the commit's. */
  renames?: { from: string; to: string }[];
}

const UNDER_DATA = /^data\/(?!(?:.*\/)?\.\.?(?:\/|$))[^\0\\]+$/;
const SHA256 = /^[a-f0-9]{64}$/;
/** A report folder named as `/verify` names them, in its year's folder. */
const REPORT_DIR = /^data\/reports\/(\d{4})\/\1-\d{2}-\d{2}-[a-z0-9]{4,12}$/;

export const isUnderData = (path: string) => UNDER_DATA.test(path);

/** Every path a pull request file touches: its own, and the old one of a rename. */
export const touchedPaths = (files: PrFile[]) => [...new Set(files.flatMap((f) => [f.filename, ...(f.previous_filename ? [f.previous_filename] : [])]))];

/**
 * Paths with anything but letters, digits, `.`, `_`, `-` and `/`: every file in data/ fits that.
 * GitHub's website can leave an invisible character (such as U+200E) in a typed or pasted file
 * name, and `report.md` plus one isn't a report.
 */
export const oddNames = (files: PrFile[]) => touchedPaths(files).filter((p) => !/^[A-Za-z0-9._/-]+$/.test(p));

/** A path with any hidden or unusual characters shown, for a comment. */
export const showPath = (p: string) => JSON.stringify(p).slice(1, -1).replace(/[^\x21-\x7e]/gu, (c) => `\\u{${c.codePointAt(0)!.toString(16)}}`);

/** Why `/verify` won't act, as a comment: each problem, then what to do. */
export const PROBLEMS_MESSAGE = (problems: string[]) =>
  `Not verified, because:\n\n${problems.map((p) => `- ${p}`).join('\n')}\n\n` +
  'Ask the contributor to fix these (on a branch in this repository, a maintainer can), then approve the latest commit if it is a fork, and comment `/verify` again. Nothing was changed.';

/** Paths outside data/: `/verify` only slims data pull requests. */
export const outsideData = (files: PrFile[]) => touchedPaths(files).filter((p) => !isUnderData(p));

/**
 * Files the pull request touches that `main` has changed since the pull request branched from it:
 * each path's blob at the merge base against at `main` (null where it doesn't exist). Exact, file
 * by file, rather than from a list of what changed on main, which GitHub cuts off at 300 files.
 */
export async function staleWith(prFiles: PrFile[], blobAt: (ref: string, path: string) => Promise<string | null>, mergeBase: string, main: string): Promise<string[]> {
  const out: string[] = [];
  for (const p of touchedPaths(prFiles)) if ((await blobAt(mergeBase, p)) !== (await blobAt(main, p))) out.push(p);
  return out;
}

/** The plan's own shape: for this pull request, at a full commit SHA, with file names that stay in the plan directory. */
export function planProblems(plan: SlimPlan, pr: number): string[] {
  const out: string[] = [];
  if (plan.pr !== pr) out.push('the plan is for another pull request');
  if (!/^[0-9a-f]{40}$/.test(plan.sha)) out.push('the plan has no commit SHA');
  if (plan.mode !== 'branch' && plan.mode !== 'replace') out.push('the plan has no mode');
  const moves = plan.moves ?? [];
  if (moves.length && plan.mode !== 'replace') out.push('only a replacement moves report folders');
  for (const m of moves) {
    if (!REPORT_DIR.test(m.to)) out.push(`bad report folder in the plan: ${m.to}`);
    if (!isUnderData(m.from) || !m.from.startsWith('data/reports/')) out.push(`bad folder to move in the plan: ${m.from}`);
  }
  if (new Set(moves.map((m) => m.to)).size !== moves.length) out.push('two report folders moved to one name');
  // A rename only changes a report photo's extension to .jpg (its folder may move too).
  const name = (p: string) => /^data\/reports\/[^/]+\/[^/]+\/photos\/([^/]+)$/.exec(p)?.[1];
  for (const r of plan.renames ?? []) {
    const from = name(r.from);
    const to = name(r.to);
    if (!from || !to || /\.jpe?g$/i.test(from) || to !== `${from.replace(/\.[^.]*$/, '')}.jpg`) out.push(`bad photo rename in the plan: ${r.from} → ${r.to}`);
  }
  for (const a of plan.additions) if (!/^\d+$/.test(a.file)) out.push(`bad file name in the plan: ${a.file}`);
  for (const p of plan.photos) if (!SHA256.test(p.sha256) || p.file !== `${p.sha256}.jpg`) out.push(`bad photo in the plan: ${p.file}`);
  return out;
}

/**
 * The plan against the pull request as GitHub lists it now: every path is under data/ and one the
 * pull request touches, each change is the kind the pull request makes (an addition for a file it
 * adds or changes, a deletion for one it removes or renames away), nothing it changes is left out,
 * and every photo stored replaces one of its files. Returns the problems.
 */
export function checkPlan(plan: Pick<SlimPlan, 'additions' | 'deletions' | 'photos' | 'moves' | 'renames'>, prFiles: PrFile[]): string[] {
  const out: string[] = [];
  const live = new Set(prFiles.filter((f) => f.status !== 'removed').map((f) => f.filename));
  const gone = new Set(touchedPaths(prFiles).filter((p) => !live.has(p)));
  // A moved folder must be a new report's: its report.md one the pull request adds.
  const moves = plan.moves ?? [];
  for (const m of moves) {
    if (!prFiles.some((f) => f.filename === `${m.from}/report.md` && f.status === 'added')) out.push(`${m.from} isn't a report folder the pull request adds`);
  }
  /** A path in the plan, as it is in the pull request: a renamed photo's old name, a moved folder's old path. */
  const original = (p: string) => {
    const r = plan.renames?.find((x) => x.to === p);
    if (r) return r.from;
    const m = moves.find((x) => p.startsWith(`${x.to}/`));
    return m ? m.from + p.slice(m.to.length) : p;
  };
  for (const r of plan.renames ?? []) {
    if (!prFiles.some((f) => f.filename === r.from && f.status !== 'removed')) out.push(`${r.from} isn't a photo the pull request adds or changes`);
    if (!plan.additions.some((a) => a.path === r.to)) out.push(`${r.to} is renamed to but not in the plan`);
  }
  for (const a of plan.additions) {
    if (!isUnderData(a.path)) out.push(`${a.path} is outside data/`);
    else if (!live.has(original(a.path))) out.push(`${a.path} isn't a file the pull request adds or changes`);
  }
  for (const d of plan.deletions) {
    if (!isUnderData(d)) out.push(`${d} is outside data/`);
    else if (!gone.has(d)) out.push(`${d} isn't a file the pull request removes`);
  }
  const added = new Set(plan.additions.map((a) => a.path));
  const addedInPr = new Set(plan.additions.map((a) => original(a.path)));
  for (const p of plan.photos) if (!added.has(p.path)) out.push(`the photo for ${p.path} isn't one of the pull request's files`);
  for (const p of live) if (!addedInPr.has(p)) out.push(`${p} is missing from the plan`);
  for (const p of gone) if (!plan.deletions.includes(p)) out.push(`${p} should be deleted`);
  return out;
}

/** GitHub's noreply address, as web submissions credit people (worker/src/jobs.ts). */
export const coAuthor = (a: { login: string; id: number }) => `Co-authored-by: ${a.login} <${a.id}+${a.login}@users.noreply.github.com>`;

/** Ends the bot's reply, so later steps (and phase 5) know which commit was verified. */
export const verifiedMarker = (pr: number, sha: string, by: string) => `<!-- unearthed:verified pr=${pr} sha=${sha} by=${by} -->`;

/** The temporary branch the commit is built on: only the App can create verified/ branches. */
export const workBranch = (pr: number) => `verified/slim-${pr}`;

/** A fork's replacement pull request's branch. Only maintainers and the App can push to it. */
export const replacementBranch = (pr: number) => `verified/${pr}`;

/** On a pull request /verify has slimmed, and on a fork's replacement. */
export const VERIFIED_LABEL = 'verified';

/** A fork's replacement's labels: a report, from a fork, verified (infra/github.tf defines them). */
export const REPLACEMENT_LABELS = ['submission', 'from fork', VERIFIED_LABEL];

/** A pull request review, as GitHub's "list reviews" gives it. */
export interface Review {
  user: { login: string } | null;
  state: string;
  commit_id: string | null;
}

/**
 * The commit a fork's pull request may be verified at: the one the commenter's latest review
 * approved. Comments don't count, and a later "request changes" (or a dismissed approval, which
 * GitHub lists as DISMISSED) means there's no approval to act on. Reviews come oldest first.
 */
export function approvedCommit(reviews: Review[], actor: string): string | null {
  const mine = reviews.filter((r) => r.user?.login.toLowerCase() === actor.toLowerCase() && ['APPROVED', 'CHANGES_REQUESTED', 'DISMISSED'].includes(r.state));
  const last = mine.at(-1);
  return last?.state === 'APPROVED' && last.commit_id ? last.commit_id : null;
}

export const NOT_APPROVED =
  'This pull request is from a fork, so `/verify` makes a replacement pull request from the commit you approved. ' +
  'Approve the latest commit (Review changes → Approve), then comment `/verify` again. Nothing was changed.';

export const APPROVED_OLDER = (approved: string, head: string) =>
  `You approved ${approved.slice(0, 7)}, but the branch is now at ${head.slice(0, 7)}. ` +
  'Look at the new commits, approve the latest one, then comment `/verify` again. Nothing was changed.';

export const FORK_PENDING = '`/verify pending` does nothing on a fork: a replacement pull request is only made for an accepted report. Nothing was changed.';

export const FORK_NOT_DATA = '`/verify` only works on data pull requests (everything under `data/`). Nothing was changed.';

/** The replacement pull request's description: what it replaces, any folders moved, and the verified commit (the marker). */
export function replacementBody(o: {
  pr: number;
  contributor: string;
  sha: string;
  by: string;
  photos: number;
  level: string;
  moves?: { from: string; to: string }[];
  renames?: { from: string; to: string }[];
}): string {
  const what = o.photos ? `with ${o.photos} full photo(s) replaced by previews (the full photos are in R2), and ` : 'with ';
  const moved = o.moves?.length
    ? `New report folders are named by \`/verify\`, with \`submitted:\` set to the day #${o.pr} was opened and \`submitted_by:\` to its author (or left anonymous):\n` +
      o.moves.map((m) => `- \`${m.from}\` → \`${m.to}\``).join('\n') +
      '\n\n'
    : '';
  const renamed = o.renames?.length
    ? `Full-size photos that weren't JPEGs are stored as JPEGs, renamed in the report to match:\n${o.renames.map((r) => `- \`${r.from}\` → \`${r.to}\``).join('\n')}\n\n`
    : '';
  return (
    `Replaces #${o.pr} by @${o.contributor}, ${what}\`verification: ${o.level}\` set. Made by \`/verify\` for @${o.by} from ${o.sha.slice(0, 7)}, the commit they approved; ` +
    `@${o.contributor} is credited as a co-author.\n\n` +
    moved +
    renamed +
    `Reviewers: check the diff is #${o.pr}'s, with previews in place of photos, and that it undoes nothing on \`main\`; then approve it and add it to the merge queue. ` +
    `If it needs more than a small fix, close it, ask for #${o.pr} to be updated, reopen #${o.pr}, approve it and comment \`/verify\` there again.\n\n` +
    verifiedMarker(o.pr, o.sha, o.by)
  );
}

export const STALE_MESSAGE = (paths: string[]) =>
  `\`main\` has changed ${paths.map((p) => `\`${p}\``).join(', ')} since this branch was made, and a slimmed commit on top of \`main\` would undo that. ` +
  'Update the branch from `main` (merge or rebase), then comment `/verify` again. Nothing was changed.';
