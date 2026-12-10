# When things go wrong

What to do, fastest first. Every switch here is either a repository variable, or a line in `infra/`
or `worker/wrangler.jsonc` changed by pull request. Nothing needs a dashboard unless it says so.

**Switches that take effect on a Worker deploy:** the Worker's settings are `worker_settings` in [infra/envs/production.tfvars](../infra/envs/production.tfvars). Infra sets them as repository variables when the pull request merges; then run **Actions → Deploy → Run workflow** (a manual run deploys the newest release, and redeploys the Worker unless you choose otherwise). **In an emergency** (AI or email misbehaving), set the repository variable by hand (Settings → Secrets and variables → Actions → Variables), run Deploy, and open the tfvars pull request straight after: the next infra apply puts back whatever tfvars says.

| Switch | Where | Effect |
|---|---|---|
| `ai_enabled = false` (`AI_ENABLED`) | `worker_settings` in tfvars, then Deploy | no AI suggestions; everything else works ([worker/src/ai.ts](../worker/src/ai.ts)) |
| `email_enabled = false` (`EMAIL_ENABLED`) | `worker_settings` in tfvars, then Deploy | no emails of any kind; everything else works |
| `daily_limit`, `hourly_limit`, `min_account_days` | `worker_settings` in tfvars, then Deploy | submissions per person a day, overall an hour; how old an account must be |
| `review_rules_required` = `false` | [infra/envs/production.tfvars](../infra/envs/production.tfvars), by pull request | "Review rules" no longer required to merge |
| `EMAIL_DAILY_LIMIT`, `GITHUB_WRITES_PER_HOUR` | [worker/wrangler.jsonc](../worker/wrangler.jsonc), by pull request | emails per day, GitHub write pace |
| Suspend an App | organisation settings → GitHub Apps → the App → Suspend | stops everything that App does ([docs/apps/](apps/README.md)) |

## A private photo is published

1. **Delete it from R2 now:** Actions → **Remove a photo** → Run workflow, with the photo's SHA-256. That's the 64 characters in its `<sha256>.jpg` link, or `sha256:` in the report. The run clears Cloudflare's cache too, and lists the reports that use the photo.
2. **Remove it from those reports** in a pull request. The preview stays in git until you do.
3. **Old commits keep the preview.** If it must be gone completely, ask GitHub Support to purge it.

## A report must come down now

For a legal complaint, or a report found to be wrong: open a pull request that sets `draft: true` in the report's front matter. That unpublishes it on the next deploy. Then handle the complaint through the correction form ([reviewing.md](reviewing.md#reviewing-a-sellers-response-or-a-correction)), and log any correction in `data/corrections.yaml`.

## Nothing will merge

The merge queue waits for every required check: Validate data, Test and build, Pull request scope, and **Review rules**.

- **"Review rules" is missing or stuck.** The [review App](apps/review-app.md) posts it, when GitHub sends the Worker a webhook ([worker/src/review-rules.ts](../worker/src/review-rules.ts)); the hourly cron checks every open pull request too.
  - The App's settings → Advanced → **Recent deliveries** shows each delivery and the Worker's answer. **Redeliver** sends one again. A 401 means the webhook secret on the Worker and in the App differ; a 503 means the Worker can't reach GitHub as the App (suspended, missing permissions, or `REVIEW_APP_*` not set).
  - **Still stuck:** set `review_rules_required = false` in a pull request, and merge it as an admin with "Merge without waiting for requirements". The infra apply then removes the requirement.
- **A queued group never gets a check:** the queue drops it after `check_response_timeout_minutes` (60). Re-queue the pull request.
- **CodeQL blocks a pull request** that was retargeted from another branch: push a new commit to start a scan.
- **CodeQL blocks a pull request with "new alerts"**: see [Code scanning alerts](#code-scanning-alerts).

## Website submissions are failing

- **People see "send it through GitHub's form":**
  - the Worker is closed for a reason (`GET https://api.unearthed.org.uk/api/status` says which); or
  - it's over its hourly limit; or
  - GitHub is down.

  The issue form always works, so nothing is lost.
- **A "Web submission … failed" issue opened** (label `submission-failed`): the queue gave up on it after its retries. The issue says why.
- **Health:** the **Health** workflow checks the site and `https://api.unearthed.org.uk/api/health` every hour. A failed run (GitHub emails whoever last changed its schedule) means the site or API didn't answer, or a cron job is late: `late` names it (`cron`: the hourly job, so the Worker's crons have stopped; `listingChecks` or `watchDigest`: a daily job). Look at the Worker's logs for `cron.*` and errors, and redeploy if crons stopped. GitHub turns scheduled workflows off after 60 days without repository activity: Actions → Health → Enable workflow.
- **Health issues** (label `health`), opened by the hourly job: submissions waiting for review for over `REVIEW_ALERT_DAYS` (7) days, or a daily job that hasn't run for over a day. One issue per problem while it's open; close it once dealt with, and it opens again if the problem is still there.
- **Worker logs:** Cloudflare dashboard → Workers & Pages → unearthed → Observability (kept up to a week), or live with `npx wrangler tail --config worker/wrangler.jsonc`. Each line has an `event` to filter on, for example:
  - `submission.*` (`id` is the submission's reference), plus `queue.retry`;
  - `review.*` (`delivery` matches the review App's Recent deliveries on GitHub);
  - `github.token` (`app` says which App, with the permissions asked for), `github.rate-limit-low` and `github.rate-limited`, `github.issue` (an issue we opened, or found already open) and `github.pr-opened` (a self-merging PR, such as the listing checks');
  - `api.refused` and `api.error`, plus `auth.*`;
  - `cron.*`, `listing-check`, `photos.*`, `email.*`, `watch.*`, `contact.*` and `ai.*`.

  Each line's `message` (the summary shown in the list) starts with what it's about, then the event in brackets, for example `Submission 2026-12-08-ymtf: opened PR #66 (attempt 1) [submission.pr-opened]`, `Issue #70: opened (submission-failed) "Web submission … failed" [github.issue]` or `Listing amazon-b0…: recorded, live → removed (…) [listing-check]`. To find everything about one thing, search the messages for its reference: `Submission 2026-12-08-ymtf`, `PR #66`, `Product …`, `Listing …`.

  Following one submission: filter the messages on `Submission <id>`. Its lines run from `submission.accepted` through the queue, `submission.pr-opened` (with the queue wait), each `review.checked`, to `submission.state` (merged or closed, with how long the review took; normally from the review App's webhook, or the hourly check if a delivery was missed). Logs are kept a week, so for older submissions look at the pull request. Lines about a failed GitHub call have `ghRequest`, GitHub's request ID, which GitHub support can trace.

  Logs never hold email addresses, IP addresses or what anyone wrote ([worker/src/log.ts](../worker/src/log.ts)).
- **Counts over weeks:** `npm run stats:worker` (needs `CLOUDFLARE_ACCOUNT_ID` and an Analytics Read token, like `stats:lookups`) shows submissions per day or week, median queue wait and review time, and every event by outcome, for up to 3 months.
- **A bad deploy (site or Worker):** go back to an earlier release: **Actions → Deploy → Run workflow**, with `tag` set to the last good release (Code → Releases; the latest one is what was live) and `worker: auto` (the Worker is redeployed only if its code differs). That release becomes the latest. Then revert the pull request; its merge makes a new release, which is deployed as usual. For the Worker alone, `npx wrangler rollback --config worker/wrangler.jsonc` goes back to its previous version straight away.

## A flood of submissions or spam

- **The Worker throttles on its own.** It refuses accounts younger than `MIN_ACCOUNT_DAYS` (set, with the two below, in `worker_settings` in infra/envs/production.tfvars; run Deploy after changing them), caps each person per day (`DAILY_LIMIT`), and stops taking submissions while the hour's count is over `HOURLY_LIMIT`.
- **Close pull requests from obvious spam without merging.** Their photos stop being public within the hour and are deleted a week later.
- **Last resort:** suspend the submission App. Submissions then fail to the issue form, and listing checks and photo moves stop.

## A key or token has leaked

Rotate it straight away. [credentials.md](credentials.md) says where each one lives and how. If it's an App's private key, suspend the App first, then rotate, then unsuspend. GitHub's secret scanning is on and may already have alerted you.

## An infrastructure change is waiting, or won't apply

- **The Infrastructure run is waiting:** its `apply` job needs a maintainer's approval. Read the plan in the run's summary (resource names only; `npm run infra -- plan` locally for the detail), then the run page → *Review deployments* → `infra` → Approve. Reject it if the plan isn't what you expected.
- **"This plan doesn't make the same changes as the one approved":** the apply job plans again with the credentials that can change things, and the log lists which resources differ from the read-only plan. If something changed in between, run the workflow again. If it happens every time, the read-only credentials in `infra-plan` see something differently from the `infra` ones: compare the two tokens' permissions ([credentials.md](credentials.md)).
- **The plan fails with a permission error:** one of the `infra-plan` credentials is missing a read permission. Add it to that token; nothing was changed.

## Scheduled jobs

| Job | When it fails |
|---|---|
| **Daily listing checks** (the Worker, 05:40 UTC) | Open an issue labelled `listing-check` when they can't read listing pages. While yesterday's pull request is still open, a run does nothing. |
| **Sunday fuzz run** (fuzz.yml) | The photo metadata stripper broke a property on some input. The run prints the smallest such input and a seed. Treat it as a possible security problem: fix it in a pull request whose description stays neutral until it merges, as SECURITY.md asks, and add the input as a plain test. |
| **Monday infra drift check** | Read-only (the `infra-plan` environment). Fails if a setting was changed by hand. Change `infra/` to match, or run the workflow by hand to put it back (that run's apply waits for your approval). |
| **Daily release** (05:17 UTC, release.yml) | A new release of `main`, then its deploy, to keep published counters current. A failure leaves yesterday's site up. |
| **Weekly Scorecard** (Tuesday 04:41 UTC, and when branch protection changes) | Its findings appear as code scanning alerts. A failed run changes nothing else. |

## Code scanning alerts

CodeQL (default setup, "extended" queries) scans every pull request and main. OpenSSF Scorecard
scans main weekly. Both report to **Security → Code scanning**. A pull request with a new CodeQL alert
in the lines it changes can't merge until the alert is fixed or dismissed. Before pushing a workflow
change, `npm run lint:workflows` finds most of what CodeQL's Actions queries would.

- **Fix it** if the code really can go wrong. Fixed alerts close by themselves on the next scan of
  main. Scorecard only scans weekly; run **Actions → Scorecard → Run workflow** to close its alerts sooner.
- **Dismiss it** (on the alert, or `gh api -X PATCH repos/unearthed-report/uk/code-scanning/alerts/<n> -f state=dismissed -f dismissed_reason="won't fix" -f dismissed_comment="…"`)
  only with a comment saying why. Reasons: `false positive`, `won't fix`, `used in tests`.
- **Moved code shows as a new alert.** An alert dismissed before comes back when its lines move;
  dismiss it again with the same reason.
- **Don't describe an unfixed weakness** in commit messages or pull request text; the repository is public.

Dismissed on purpose (2026-12-10):

| Alert | Why |
|---|---|
| CodeQL `js/http-to-file-access` in [scripts/lib/photo-store.ts](../scripts/lib/photo-store.ts) (#8, #17) | The file name must be a SHA-256 and the bytes are checked against it before writing. |
| CodeQL `js/http-to-file-access` in [scripts/verify-slim.ts](../scripts/verify-slim.ts) (#19) | `/verify`'s prepare job writes the plan and the pull request's bytes as an artifact for the next jobs. |
| CodeQL `js/file-access-to-http` in [scripts/lib/verify-github.ts](../scripts/lib/verify-github.ts) (#18) | `/verify`'s commit job sends the pull request's own files, read from that plan, back to GitHub. |
| CodeQL `js/regex/missing-regexp-anchor` in [scripts/lib/marketplaces/index.ts](../scripts/lib/marketplaces/index.ts) (#9) | Strips a shop-name suffix from a page title; never used to check a URL. |
| Scorecard **Branch-Protection** (#10) | Approval is enforced by the App's Review rules check ([reviewing.md](reviewing.md)), not GitHub's branch settings. Admin bypass is kept for emergencies. |
| Scorecard **Code-Review** (#14) | Earlier single-maintainer pull requests. Rises as reviewed pull requests build up. |
| Scorecard **Maintained** (#13) | Repository under 90 days old. Clears by itself. |

Scorecard **Fuzzing** (#12) and **CII-Best-Practices** (#15) were dismissed as not pursued, but both
are now in place (fuzz.yml; the Best Practices badge in the README). Reopen them so Scorecard's next
run can close them.
