# Infrastructure as code

Unearthed's Cloudflare and GitHub settings, as [OpenTofu](https://opentofu.org) configuration. Change
them here, in a pull request, rather than in the dashboards.

| File | What it manages |
|---|---|
| [cloudflare.tf](cloudflare.tf) | the site's DNS records (GitHub Pages, www, domain verification), SSL mode, Always Use HTTPS and the other zone settings (minimum TLS, email obfuscation and others), Bot Fight Mode (off) and DNSSEC; its security headers, cache rule and www redirect; `photos.unearthed.org.uk` on the public R2 bucket; the AI Gateway (caching, rate limit, authentication) |
| [github.tf](github.tf) | repository settings and Pages; the `main`, `App branches`, `branch names`, `who pushes`, `Dependabot branches` and two release tag rulesets (merge queue, required checks including the review App's "Review rules", which branches the App alone may create, allowed branch names, who may push to which branches, Dependabot's branches kept to Dependabot, `v*` release tags created only by workflows and never moved or deleted); the `submission-worker` and `infra` environments; repository variables; the `submission` label; teams (maintainers and the two reviewer teams; `.github/CODEOWNERS` says who reviews what); which GitHub Actions may run (GitHub's own plus a short list, all pinned), the workflows' default token, secret scanning, approval before outside contributors’ workflows run, CodeQL’s query suite and immutable releases (these three set by the workflow, as the provider can’t) |
| [variables.tf](variables.tf) | every name, ID and limit the above use |
| [envs/production.tfvars](envs/production.tfvars) | their values for production; one file per environment |
| [imports.tf](imports.tf) | where each existing resource came from (importing is a no-op once it's in the state) |

**Not here, on purpose:**
- **The Worker and what it binds to:** its KV namespaces, R2 buckets, queues, rate limiters and `api.` domain. `wrangler deploy` makes those from [worker/wrangler.jsonc](../worker/wrangler.jsonc).
- **Secrets:** they'd be stored in the state. Set them with `gh secret set` (worker/README.md, step 3).
- **The GitHub Apps and the API tokens themselves:** the bootstrap below. What each App does and needs: [docs/apps/](../docs/apps/README.md).
- **The AI Gateway's daily budget:** it's a gateway *policy*, which the provider can't manage yet. Instead, the workflow checks on every run that the policy exists and is no more than `daily_budget_dollars`.
- **Cloudflare's own rules:** for example the "Leaked credential check" rate limit, which Cloudflare added itself.
- **DNS records owned by other services:** Email Routing (MX, SPF, DKIM), the Worker (`api.`) and R2 (`photos.`). The domain's DMARC record (made by Cloudflare) is adopted and set from `dmarc` in the tfvars.
- **The `AI_ENABLED` variable:** it's the kill switch, meant to be flipped by hand.
- **The plan:** Workers Paid.

## How changes go live

- **A pull request that touches `infra/`** is formatted and validated (`tofu fmt`, `tofu validate`; no credentials).
- **Merged to `main`:** [the Infrastructure workflow](../.github/workflows/infra.yml) plans, then waits for your approval before it applies.
  - **The plan runs in the `infra-plan` environment** ([docs/credentials.md](../docs/credentials.md)), with read-only Cloudflare and state credentials. It never applies.
  - **If anything would change, the `apply` job waits for a maintainer's approval** (the `infra` environment; `approvers` in `envs/<env>.tfvars`). Read the plan in the run's summary, then approve it (the run page → *Review deployments*). With one maintainer you approve your own runs: the point is the pause, not a second person.
  - **The apply plans again** with the credentials that can change things, and only goes ahead if it changes the same resources in the same ways as the plan you approved. If not, run the workflow again and read the new plan.
  - **Deletions and replacements stop the run.** To go ahead, run the workflow by hand with **allow_destroy** ticked.
  - **Rulesets, the repository and the environments also have `prevent_destroy`.**
- **Only reviewed changes run.** As a second line behind the rulesets, the workflow first checks that the latest change to `infra/` came through a pull request merged by an admin. A run started by hand must also be by an admin. It only installs the providers pinned in `.terraform.lock.hcl`.
- **The logs are public**, like the repository. So the run summary lists only which resources change, never their values. Run `npm run infra -- plan` locally for the detail.
- **Every Monday** it plans only (read-only, so nothing to approve), and fails if what's live no longer matches, for example after someone changed something in a dashboard. GitHub emails you about the failed run. To resolve it, change `infra/` to match, or re-run it to put things back.

Pull requests don't show a plan, because credentials only reach jobs on `main`. To see one before merging, run it yourself: `npm run infra -- plan`.

## Environments

Nothing in the `.tf` files names a domain, repository, App or limit; those all come from
`envs/<name>.tfvars`. Each environment has its own state file (`state_key`).

To stand up another environment (say `staging`):
1. Copy `envs/production.tfvars` to `envs/staging.tfvars` and change:
   - the names: domain, repository, buckets, gateway, App;
   - `state_key`;
   - `cloudflare_account_id`, if it's a different account.
2. Leave out `adopt`, so that everything is created rather than imported.
3. Run `INFRA_ENV=staging npm run infra:bootstrap`. Local runs use `infra/.env.staging`.
4. Apply it, either:
   - locally, with `INFRA_ENV=staging npm run infra -- apply`; or
   - from the repository that holds it, with `INFRA_ENV: staging` in its copy of the workflow.

**Not there yet:** the Worker side (worker/wrangler.jsonc and deploy.yml) still names production's buckets, queues and gateway directly. Another environment needs those moved to wrangler environments as well. That's the next step after this one.

## Running it yourself

Use the dev container, which installs `tofu`, with `gh` logged in as a repository admin and `infra/.env` written by the bootstrap. Then:

```sh
npm run infra -- init      # once per environment
npm run infra -- plan      # production; INFRA_ENV=staging for another
```

Avoid `apply` from your machine unless the workflow can't do it: the workflow's record of what ran is the history.

## Bootstrap (once)

OpenTofu needs some things before it can run: somewhere to keep its state, and credentials of its own. These can't come from OpenTofu itself.

```sh
npx wrangler login
npm run infra:bootstrap
```

It walks you through these steps, and is safe to run again:

1. **The state bucket:** creates the private R2 bucket `unearthed-tofu-state`. OpenTofu locks the state there too, and the workflow runs one at a time.
2. **The `infra` environment:** creates it on GitHub. Only jobs on `main` can use it, and admins can't bypass that.
3. **Three credentials** that you make in the dashboards. The bootstrap stores each as a secret in that environment, and optionally in `infra/.env` (git-ignored) for local runs:

   | Credential | Where | Permissions |
   |---|---|---|
   | `CLOUDFLARE_API_TOKEN` | Cloudflare → API Tokens, "Unearthed infra" | Account: AI Gateway Edit, Workers R2 Storage Edit, Email Sending Edit. Zone `unearthed.org.uk`: Zone Read, Zone Settings Edit, DNS Edit (DNSSEC too), Bot Management Edit, Transform Rules Edit, Cache Rules Edit, Single Redirect Edit |
   | `STATE_ACCESS_KEY_ID`, `STATE_SECRET_ACCESS_KEY` | Cloudflare → R2 → Manage API tokens, "Unearthed infra state" | Object Read & Write, the state bucket only |
   | `INFRA_APP_CLIENT_ID` (variable), `INFRA_APP_PRIVATE_KEY` | a GitHub App "Unearthed infra", installed on this repository only | Repository: Administration, Pages, Variables, Issues: read and write. Organization: Members: read and write (teams) |

   Why the credentials are separate:
   - The Worker's deploy token can't change zone settings or rules.
   - The submission App can't change the repository's settings.
   - This App's key only reaches jobs on `main`.

   For mail to contact@ (`cloudflare.tf`), the Cloudflare token also needs **Account: Email Routing
   Addresses Edit** and **Zone: Email Routing Rules Edit**. Add the secret `CONTACT_FORWARD_TO` to
   the `infra` environment too: the inbox that mail to contact@ is forwarded to. It never goes in
   git, and plans don't show it. The `submission-worker` environment needs the same secret, where
   the Worker reads it.

4. **A first plan:** it should only import what already exists, ending "N to import, 0 to add, 0 to destroy". Merging `infra/` then applies it.
5. **The `infra-plan` environment** (made by the first apply): read-only copies of the credentials, for the workflow's plan and the weekly drift check. The bootstrap doesn't set these; [docs/credentials.md](../docs/credentials.md#infra-plan-environment) lists each one and the `gh` commands.
6. **For local plans,** add `CONTACT_FORWARD_TO=<the address>` to `infra/.env` (the same as the `infra` environment's secret).

**Rotating a credential:** make a new one, run the bootstrap again and answer "replace", then delete the old one.
