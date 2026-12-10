# The submission App (`unearthed-report`)

A GitHub App that does everything Unearthed does on GitHub on someone's behalf (signing in is the
[sign-in app](signin-app.md)'s): website submissions, the daily listing checks, photo moves, the
`/verify` command and product discussions. The "Review rules" check is the
[review App](review-app.md)'s, so this App can't pass its own pull requests.

| | |
|---|---|
| Name and slug | `unearthed-report`; its pull requests are by `unearthed-report[bot]` |
| App ID / Client ID | `6104531` / `Iv23lizaWuzCMdjFLrID` (in [infra/envs/production.tfvars](../../infra/envs/production.tfvars), `submission_app`) |
| Settings | organisation settings → Developer settings → GitHub Apps → `unearthed-report` |
| Installed on | `unearthed-report/uk` only |
| Visibility | **private** (only installable by its owner). Website sign-in is the separate [sign-in app](signin-app.md), so this needn't be public |
| Homepage URL | this page |

## What it does

| What | Where | How it uses the App |
|---|---|---|
| **Website submissions** | [worker/src/jobs.ts](../../worker/src/jobs.ts), [submission.ts](../../worker/src/submission.ts) | Creates a `submission/<id>` branch, commits the report with the person as co-author, opens the pull request. Opens a "Web submission … failed" issue if it gives up. |
| **Submission progress** | [worker/src/tracking.ts](../../worker/src/tracking.ts) | Reads the pull requests' state hourly, and lists a person's own pull requests. |
| **Product discussions** | [worker/src/discuss.ts](../../worker/src/discuss.ts) | "Discuss on GitHub" on a product page: finds the product's discussion in the "Products" category, or opens it the first time anyone asks. Nothing else in Discussions. |
| **Daily listing checks** | [worker/src/checks.ts](../../worker/src/checks.ts) | Opens a `checks/<date>` pull request and switches on auto-merge, so it merges itself once CI passes, as long as it only updates existing listings. Opens an issue if it can't read listing pages. |
| **Photo moves** | [.github/workflows/photos.yml](../../.github/workflows/photos.yml) | After a merge, replaces full-size photos in git with previews, on a `photos/<run>` pull request that merges once a code owner approves it. |
| **`/verify` command** | [.github/workflows/verify.yml](../../.github/workflows/verify.yml) | Commits the verification level to a submission's `report.md`, so CI runs again. On a branch in this repository with full-size photos, slims it instead ([slim.yml](../../.github/workflows/slim.yml), [scripts/verify-commit.ts](../../scripts/verify-commit.ts)): one commit on top of `main`, built on a `verified/slim-<N>` branch, then the pull request's branch is moved to it (a force update) and the `verified/` branch deleted. After a later push, `/verify` is commented again (nothing runs on `pull_request_target`). On a fork, only at the commit the commenter approved: the commit goes on `verified/<N>`, which the App opens as a replacement pull request (never auto-merged; its token gets pull requests: write only for this), and the fork's pull request is closed with a link. |

## Permissions, and why

| Permission | Access | Needed for |
|---|---|---|
| Contents | read and write | submission, `checks/`, `photos/` and `verified/` branches and commits; moving a slimmed pull request's branch; reading data and `CODEOWNERS` |
| Pull requests | read and write | opening pull requests, auto-merge, reading reviews and changed files |
| Issues | read and write | the "failed" and listing-check issues |
| Discussions | read and write | finding and opening product discussions |
| Metadata | read | always included |

Other settings:
- **Callback URL:** none needed since sign-in moved to the [sign-in app](signin-app.md); it can be removed.
- **Request user authorization during installation:** off.
- **Webhook:** inactive.
- **Never grant it Workflows.** Without it, its token can't change `.github/workflows/`, which is
  what keeps its pull requests from changing the checks that run on them.

The Worker asks GitHub for tokens limited to what each job needs:
- **Submissions, listing checks and photo moves:** contents, pull requests and issues.
- **Product discussions:** discussions only.

A permission the App hasn't been granted only breaks the job that asks for it.

## What it can't do

Enforced by rulesets in [infra/github.tf](../../infra/github.tf) and by checks it can't post, not by trust:
- **It can't push to `main`.** It isn't on the main ruleset's bypass list, so its changes go through pull requests and the merge queue like everyone else's.
- **Its commits are signed by GitHub.** It commits through the API (`createCommitOnBranch`, or the contents API for `/verify`), never with `git push`, because `main` requires signed commits.
- **Its pull requests may only change evidence data.** *Pull request scope* fails any App pull request that touches code ([scripts/lib/pr-scope.ts](../../scripts/lib/pr-scope.ts)). That check is a workflow, so it relies on the App not having Workflows (above).
- **It can't pass its own pull requests.** "Review rules" is posted by the review App. Only listing checks that update existing listings in place pass without an approval.
- **Only it may create `submission/`, `checks/`, `photos/` and `verified/` branches** (the "App branches" ruleset). Only it, maintainers and admins may push to `checks/` and `photos/` (the "who pushes" ruleset).
- **It can't change the repository's settings.** That's the [infra App](infra-app.md).
- **Only maintainers' pull requests and the App's listing checks skip review.** Website submissions and photo moves need a code owner's approval ("Review rules").

## What it needs

| Name | Kind | Where | Used by |
|---|---|---|---|
| `SUBMIT_APP_ID`, `SUBMIT_APP_CLIENT_ID`, `SUBMIT_APP_SLUG` | variables | repository (set by infra/) | deploy, photos, verify, CI's scope check |
| `SUBMIT_APP_PRIVATE_KEY` | secret | `submission-worker` and `photo-storage` environments | the Worker (deployed as `GITHUB_APP_PRIVATE_KEY`) and verify; photos |
| `SIGNIN_CLIENT_ID`, `SIGNIN_CLIENT_SECRET` | variable (set by infra/), secret (`submission-worker`) | the Worker's sign-in, through the separate [sign-in app](signin-app.md); not this App's |

Environment secrets only reach jobs on `main`. See [worker/README.md](../../worker/README.md), "One-time setup".

## Looking after it

- **Rotating the private key:**
  1. Generate a new one in the App's settings.
  2. Set it with `gh secret set SUBMIT_APP_PRIVATE_KEY --env submission-worker < key.pem`, and the
     same in `photo-storage`.
  3. Let a deploy run, by merging anything or running *Deploy* by hand.
  4. Delete the old one.
- **Adding a permission:**
  1. Save it in the App's settings.
  2. **Accept it on the installation:** organisation settings → GitHub Apps → `unearthed-report` → Review request. It doesn't take effect until you accept it.
  3. Update the table above and `SUBMISSION_PERMISSIONS` in [worker/src/github.ts](../../worker/src/github.ts) if the Worker asks for it.
- **If it misbehaves:** suspend the installation (organisation settings → GitHub Apps → Suspend). Submissions then fail and show the "send it through GitHub's form" fallback. Listing checks, photo moves and `/verify` stop. "Review rules" carries on (it's the review App's).
