/**
 * The last of .github/workflows/slim.yml's jobs: the only one with the submission App's key, so it
 * runs with plain `node` (Node strips the types) and installs nothing from npm. It imports only
 * Node's own modules and two files with no dependencies (scripts/lib/verify-plan.ts, verify-github.ts).
 *
 * Checks the plan the prepare job wrote against the pull request as GitHub lists it now, and that
 * nobody has pushed since; makes one GitHub-signed commit on top of main on a verified/ branch;
 * checks again; then
 *   - a branch in this repository: moves the pull request's branch to that commit, labels, replies;
 *   - a fork: opens the verified/<N> branch as a replacement pull request (as the App, so CI runs;
 *     never auto-merged), labels it, and closes the original with a link.
 *
 * Env: REPO, PR_NUMBER, PLAN_DIR (default "slim"), APP_TOKEN (contents: write; pull requests:
 * write for a fork), GITHUB_TOKEN (comments, labels, closing the original), PHOTOS_URL (for the
 * reply's links).
 */
import fs from 'node:fs';
import path from 'node:path';
import { apiPath, getPull, gh, mainSha, openPullsFrom, pathExists, prFiles, staleFiles } from './lib/verify-github.ts';
import {
  REPLACEMENT_LABELS,
  STALE_MESSAGE,
  VERIFIED_LABEL,
  checkPlan,
  coAuthor,
  planProblems,
  replacementBody,
  replacementBranch,
  verifiedMarker,
  workBranch,
  type SlimPlan,
} from './lib/verify-plan.ts';

const env = (k: string) => {
  const v = process.env[k];
  if (!v) throw new Error(`${k} is not set`);
  return v;
};
const repo = env('REPO');
const pr = Number(env('PR_NUMBER'));
const dir = path.resolve(process.env.PLAN_DIR || 'slim');
const app = env('APP_TOKEN');
const comments = env('GITHUB_TOKEN');
const photosUrl = (process.env.PHOTOS_URL || 'https://api.unearthed.org.uk/photos').replace(/\/+$/, '');

/** Stopped on purpose, having said why on the pull request. */
class Stopped extends Error {}
const reply = (text: string) => gh(comments, 'POST', `/repos/${repo}/issues/${pr}/comments`, { body: text });
const stop = async (text: string): Promise<never> => {
  await reply(text);
  throw new Stopped();
};
const MOVED = 'New commits arrived while this was being slimmed, so nothing was changed. Comment `/verify` again.';
const MOVED_FORK = 'New commits arrived while this was being verified, so nothing was changed. Approve the latest commit, then comment `/verify` again.';

type Content = { path: string; contents: string };

/** One GitHub-signed commit on `branch`, which must be at `parent`. Returns its SHA. */
async function commitOn(branch: string, parent: string, headline: string, body: string, additions: Content[], deletions: string[]): Promise<string> {
  const res = await gh<{ data?: { createCommitOnBranch?: { commit: { oid: string } } }; errors?: { message: string }[] }>(app, 'POST', '/graphql', {
    query: 'mutation($input: CreateCommitOnBranchInput!) { createCommitOnBranch(input: $input) { commit { oid } } }',
    variables: {
      input: {
        branch: { repositoryNameWithOwner: repo, branchName: branch },
        expectedHeadOid: parent,
        message: { headline, body },
        fileChanges: { additions, deletions: deletions.map((p) => ({ path: p })) },
      },
    },
  });
  const oid = res.data?.createCommitOnBranch?.commit.oid;
  if (!oid) throw new Error(`createCommitOnBranch: ${res.errors?.map((e) => e.message).join('; ') ?? 'no commit'}`);
  return oid;
}

/** Point a branch the App owns at `sha`, making it if it isn't there. */
const setBranch = (branch: string, sha: string) =>
  gh(app, 'POST', `/repos/${repo}/git/refs`, { ref: `refs/heads/${branch}`, sha }).catch(() =>
    gh(app, 'PATCH', `/repos/${repo}/git/refs/heads/${apiPath(branch)}`, { sha, force: true }),
  );
const deleteBranch = (branch: string) => gh(app, 'DELETE', `/repos/${repo}/git/refs/heads/${apiPath(branch)}`).catch(() => undefined);

async function commit() {
  const plan = JSON.parse(fs.readFileSync(path.join(dir, 'plan.json'), 'utf8')) as SlimPlan;
  const shape = planProblems(plan, pr);
  if (shape.length) throw new Error(shape.join('\n'));
  const replace = plan.mode === 'replace';
  const moved = replace ? MOVED_FORK : MOVED;

  const pull = await getPull(app, repo, pr);
  const headRepo = pull.head.repo?.full_name ?? '';
  // The mode must still fit the pull request: a branch here is moved, anything else replaced.
  if (pull.state !== 'open' || headRepo !== plan.headRepo || pull.head.ref !== plan.headRef || replace === (headRepo === repo)) {
    await stop('This pull request changed before it could be verified, so nothing was changed. Comment `/verify` again.');
  }
  if (pull.head.sha !== plan.sha) await stop(moved);
  const files = await prFiles(app, repo, pr);
  const problems = checkPlan(plan, files);
  if (problems.length) throw new Error(`the plan doesn't match the pull request:\n${problems.join('\n')}`);
  // Checked against the very commit of main the new commit is built on.
  const main = await mainSha(app, repo);
  const stale = await staleFiles(app, repo, plan.sha, main, files);
  if (stale.length) await stop(STALE_MESSAGE(stale));
  // A photo stored as .jpg in place of another format: that name must be free on main too.
  for (const r of plan.renames ?? []) {
    if (await pathExists(app, repo, main, r.to)) {
      await stop(`\`${r.to}\` is already on \`main\`, so \`${r.from}\` can't be stored under that name. Rename it, then comment \`/verify\` again. Nothing was changed.`);
    }
  }

  const credit = pull.user.type === 'Bot' ? '' : `\n\n${coAuthor(pull.user)}`;
  const additions = plan.additions.map((a) => ({ path: a.path, contents: fs.readFileSync(path.join(dir, 'files', a.file)).toString('base64') }));
  const links = plan.photos.map((p) => `- \`${p.path}\`: ${photosUrl}/${p.sha256}.jpg`).join('\n');
  const level = `\`verification: ${plan.level}\`${plan.note ? ' with a note' : ''}`;

  if (replace) {
    const branch = replacementBranch(pr);
    const open = await openPullsFrom(app, repo, branch);
    if (open.length) await stop(`There's already a replacement for this pull request, #${open[0]!.number}. Close it first if a new one should be made. Nothing was changed.`);
    // The names given to new report folders must still be free on the main the commit is built on.
    for (const m of plan.moves ?? []) {
      if (await pathExists(app, repo, main, m.to)) await stop(`\`${m.to}\` was taken while this was being verified, so nothing was changed. Comment \`/verify\` again.`);
    }
    const title = (plan.title || pull.title).slice(0, 250);
    await setBranch(branch, main);
    let opened: { number: number; html_url: string } | undefined;
    try {
      const slimmed = plan.photos.length ? `, ${plan.photos.length} full photo(s) replaced by previews (stored in R2 by SHA-256)` : '';
      await commitOn(branch, main, `${title} (#${pr})`.slice(0, 250), `From #${pr} at ${plan.sha}, verified by ${plan.by}${slimmed}.${credit}`, additions, plan.deletions);
      // Last look before opening it: a push since means the reviewer hasn't seen what's on the fork now.
      if ((await getPull(app, repo, pr)).head.sha !== plan.sha) await stop(MOVED_FORK);
      // Opened by the App, so CI runs on it. Auto-merge is never turned on: a reviewer approves it.
      opened = await gh<{ number: number; html_url: string }>(app, 'POST', `/repos/${repo}/pulls`, {
        title,
        head: branch,
        base: 'main',
        body: replacementBody({ pr, contributor: pull.user.login, sha: plan.sha, by: plan.by, photos: plan.photos.length, level: plan.level, ...(plan.moves && { moves: plan.moves }), ...(plan.renames && { renames: plan.renames }) }),
        maintainer_can_modify: false,
      });
    } finally {
      if (!opened) await deleteBranch(branch);
    }
    await gh(comments, 'POST', `/repos/${repo}/issues/${opened.number}/labels`, { labels: REPLACEMENT_LABELS });
    // A push in the last few seconds: the replacement is still what was approved, but leave the
    // original open so the new commits aren't lost without anyone seeing them.
    if ((await getPull(app, repo, pr)).head.sha !== plan.sha) {
      await reply(
        `Opened #${opened.number} from ${plan.sha.slice(0, 7)}, the commit you approved, but new commits arrived meanwhile, so this pull request was left open. ` +
          `Close #${opened.number} and verify again if the new commits should be in it; otherwise close this one.`,
      );
      return;
    }
    await reply(
      `Moved to #${opened.number}. Thank you, @${pull.user.login}: you're credited as a co-author of its commit. ` +
        `It has this pull request's changes at ${plan.sha.slice(0, 7)}, with ${level} set` +
        (plan.photos.length ? ` and ${plan.photos.length} full photo(s) replaced by previews.\n\nFull photos:\n${links}` : '.') +
        `\n\n${verifiedMarker(pr, plan.sha, plan.by)}`,
    );
    await gh(comments, 'PATCH', `/repos/${repo}/pulls/${pr}`, { state: 'closed' });
    return;
  }

  const work = workBranch(pr);
  // Built on a branch of its own: moving the pull request's branch to main first could make GitHub
  // think the pull request had merged. Only the App can create verified/ branches.
  await setBranch(work, main);
  try {
    const oid = await commitOn(work, main, `Slim #${pr}: previews in place of full photos`, `The full photos are stored in R2 by SHA-256. Made by /verify for ${plan.by} from ${plan.sha}.${credit}`, additions, plan.deletions);

    // Last look before moving the branch: a push since would be lost.
    if ((await getPull(app, repo, pr)).head.sha !== plan.sha) await stop(MOVED);
    await gh(app, 'PATCH', `/repos/${repo}/git/refs/heads/${apiPath(plan.headRef)}`, { sha: oid, force: true });

    await gh(comments, 'POST', `/repos/${repo}/issues/${pr}/labels`, { labels: [VERIFIED_LABEL] });
    await reply(
      `Set ${level}, and slimmed it: ${plan.photos.length} full photo(s) are now in R2, with previews in their place. The branch is now one commit on top of \`main\` ` +
        `(${oid.slice(0, 7)}), made from ${plan.sha.slice(0, 7)}. Approve it, then add it to the merge queue. ` +
        `If anything is pushed after this, comment \`/verify\` again: a new full photo is slimmed then, and the new commit needs approving like any other.\n\nFull photos:\n${links}\n\n${verifiedMarker(pr, plan.sha, plan.by)}`,
    );
  } finally {
    await deleteBranch(work);
  }
}

try {
  await commit();
} catch (e) {
  if (!(e instanceof Stopped)) throw e;
}
