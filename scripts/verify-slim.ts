/**
 * `/verify` slimming a pull request, or on a fork replacing it: the first two of
 * .github/workflows/slim.yml's jobs (the third is scripts/verify-commit.ts).
 *
 *   prepare  no secrets (GH_TOKEN read-only). Reads the pull request once, at its head SHA (on a
 *            fork, only if that's the commit the commenter approved), and writes a plan to
 *            PLAN_DIR (scripts/lib/verify-slim.ts), or says why not.
 *            Outputs slim=true|false, refuse=<message> and mode=branch|replace.
 *   upload   R2 only. Stores the plan's full photos in the public bucket, each checked against its hash.
 *
 * Env: REPO, PR_NUMBER, PLAN_DIR (default "slim"); prepare: GH_TOKEN, ACTOR, COMMENT_BODY; upload: PHOTOS_URL, CLOUDFLARE_API_TOKEN, CLOUDFLARE_ACCOUNT_ID.
 * Runs code from the default branch only; nothing from the pull request is executed.
 */
import fs from 'node:fs';
import path from 'node:path';
import { storeFullPhoto } from './lib/slim-photos.ts';
import { parseVerifyCommand, publishBlockers } from './lib/verify-command.ts';
import { apiPath, getPull, gh, mainSha, pathExists, prFiles, reviews, staleFiles } from './lib/verify-github.ts';
import {
  APPROVED_OLDER,
  FORK_NOT_DATA,
  FORK_PENDING,
  NOT_APPROVED,
  PROBLEMS_MESSAGE,
  STALE_MESSAGE,
  approvedCommit,
  oddNames,
  outsideData,
  planProblems,
  showPath,
  type SlimPlan,
} from './lib/verify-plan.ts';
import { moveForkReports, planSlim, replacementTitle } from './lib/verify-slim.ts';

/** The day (UK time) of an ISO timestamp, as YYYY-MM-DD. */
const ukDate = (iso: string) => new Intl.DateTimeFormat('en-CA', { timeZone: 'Europe/London' }).format(new Date(iso));
/** Four random lower-case letters or digits, as report names end. */
const randomId = () => Array.from(crypto.getRandomValues(new Uint8Array(4)), (b) => 'abcdefghijklmnopqrstuvwxyz0123456789'[b % 36]).join('');

const env = (k: string) => {
  const v = process.env[k];
  if (!v) throw new Error(`${k} is not set`);
  return v;
};
const repo = env('REPO');
const pr = Number(env('PR_NUMBER'));
const dir = path.resolve(process.env.PLAN_DIR || 'slim');

function output(values: Record<string, string>) {
  const out = process.env.GITHUB_OUTPUT;
  for (const [k, v] of Object.entries(values)) {
    if (!out) console.log(`${k}=${v}`);
    else fs.appendFileSync(out, `${k}<<__END_${k}__\n${v}\n__END_${k}__\n`);
  }
}
const none = (): never => {
  output({ slim: 'false', refuse: '', mode: '' });
  process.exit(0);
};
const refuse = (message: string): never => {
  output({ slim: 'false', refuse: message, mode: '' });
  process.exit(0);
};

async function prepare() {
  const token = env('GH_TOKEN');
  const actor = env('ACTOR');
  const parsed = parseVerifyCommand(process.env.COMMENT_BODY ?? '');
  // Not a command, or a bad one: verify-pr.ts answers, as before.
  if (!parsed || 'error' in parsed) none();
  const cmd = parsed as Exclude<typeof parsed, null | { error: string }>;

  const pull = await getPull(token, repo, pr);
  if (pull.state !== 'open') none(); // verify-pr.ts says it's closed
  // A fork's branch (or a deleted fork's) can't be pushed to: it's replaced by a pull request of the App's.
  const fork = pull.head.repo?.full_name !== repo;
  if (cmd.level === 'pending') {
    if (fork) refuse(FORK_PENDING);
    none(); // slimming is for accepting; verify-pr.ts sets `pending`
  }
  const sha = pull.head.sha;
  const files = await prFiles(token, repo, pr);
  // First, before anything else is read: `/verify` only ever touches data/.
  if (outsideData(files).length) {
    if (fork) refuse(FORK_NOT_DATA);
    none(); // not a data pull request: nothing to slim
  }
  if (fork) {
    // Only the commit the commenter approved, which must still be the head (docs/submission-store.md,
    // "Security review of this plan", 1).
    const approved = approvedCommit(await reviews(token, repo, pr), actor);
    if (!approved) refuse(NOT_APPROVED);
    if (approved !== sha) refuse(APPROVED_OLDER(approved!, sha));
  }
  // The file list must be the head's: if it moved while being read, start again.
  if ((await getPull(token, repo, pr)).head.sha !== sha) refuse('The branch changed while it was being read. Comment `/verify` again.');

  const odd = oddNames(files);
  if (odd.length) {
    refuse(
      PROBLEMS_MESSAGE(
        odd.map((p) => `\`${showPath(p)}\` has a space, a hidden character or another character file names here don't use. Rename it (GitHub's website can leave an invisible character in a typed or pasted name)`),
      ),
    );
  }

  const read = (p: string) => gh<Uint8Array>(token, 'GET', `/repos/${repo}/contents/${apiPath(p)}?ref=${sha}`, undefined, 'application/vnd.github.raw');
  const planned = (await planSlim(files, read, cmd, { always: fork })) ?? none();
  if (planned.problems.length) refuse(PROBLEMS_MESSAGE(planned.problems));
  const main = await mainSha(token, repo);
  // A fork's new reports get the names `/verify` gives them, dated the day the pull request was opened.
  const moves = fork
    ? await moveForkReports(planned, files, { date: ukDate(pull.created_at), login: pull.user.login, suffix: randomId, taken: (dir) => pathExists(token, repo, main, dir) })
    : [];
  const title = fork ? await replacementTitle(planned, moves, pull.user.login, read) : undefined;

  {
    const problems = [...planned.contents]
      .filter(([p]) => p.endsWith('/report.md'))
      .flatMap(([p, bytes]) => publishBlockers(new TextDecoder().decode(bytes)).map((x) => `- \`${p}\`: ${x}`));
    if (problems.length) {
      refuse(
        `Not verified yet, because it would fail the published-report checks:\n\n${problems.join('\n')}\n\n` +
          'Ask the contributor to fix these (or edit the branch), then comment `/verify` again. Nothing was changed.',
      );
    }
  }
  const stale = await staleFiles(token, repo, sha, main, files);
  if (stale.length) refuse(STALE_MESSAGE(stale));

  fs.rmSync(dir, { recursive: true, force: true });
  fs.mkdirSync(path.join(dir, 'files'), { recursive: true });
  fs.mkdirSync(path.join(dir, 'photos'));
  const additions = [...planned.contents].map(([p, bytes], i) => {
    fs.writeFileSync(path.join(dir, 'files', String(i)), bytes);
    return { path: p, file: String(i) };
  });
  const photos = [...planned.photos].map(([sha256, { path: p, full }]) => {
    fs.writeFileSync(path.join(dir, 'photos', `${sha256}.jpg`), full);
    return { sha256, path: p, file: `${sha256}.jpg` };
  });
  const plan: SlimPlan = {
    pr,
    sha,
    headRef: pull.head.ref,
    mode: fork ? 'replace' : 'branch',
    headRepo: pull.head.repo?.full_name ?? '',
    additions,
    deletions: planned.deletions,
    photos,
    level: cmd.level,
    ...(cmd.note && { note: cmd.note }),
    by: actor,
    ...(moves.length && { moves }),
    ...(planned.renames.length && { renames: planned.renames }),
    ...(title && { title }),
  };
  fs.writeFileSync(path.join(dir, 'plan.json'), JSON.stringify(plan, null, 1));
  console.log(`Plan (${plan.mode}): ${photos.length} photo(s) to slim, ${additions.length} file(s), ${plan.deletions.length} deletion(s), at ${sha}.`);
  output({ slim: 'true', refuse: '', mode: plan.mode });
}

async function upload() {
  const plan = JSON.parse(fs.readFileSync(path.join(dir, 'plan.json'), 'utf8')) as SlimPlan;
  const problems = planProblems(plan, pr);
  if (problems.length) throw new Error(problems.join('\n'));
  for (const p of plan.photos) {
    // storeFullPhoto checks the bytes against the hash before uploading, and what's served after.
    const { uploaded } = await storeFullPhoto(p.sha256, fs.readFileSync(path.join(dir, 'photos', p.file)));
    console.log(`  ${uploaded ? '↑' : '='} ${p.sha256} (${p.path})`);
  }
}

const step = process.argv[2];
if (step === 'prepare') await prepare();
else if (step === 'upload') await upload();
else throw new Error('usage: verify-slim.ts prepare|upload');
