# The infra App ("Unearthed infra")

A GitHub App that applies the repository's settings from [infra/](../../infra/README.md). It's used by
one workflow only, and only on `main`.

| | |
|---|---|
| Name | Unearthed infra |
| Settings | organisation settings → Developer settings → GitHub Apps → Unearthed infra |
| Installed on | `unearthed-report/uk` only |
| Used by | [.github/workflows/infra.yml](../../.github/workflows/infra.yml), in the `infra` environment |
| Homepage URL | this page |

## What it does

When a change to `infra/` is merged, the *Infrastructure* workflow plans and applies it with OpenTofu. This App's token is the GitHub credential it uses ([infra/github.tf](../../infra/github.tf)) to manage:

- the repository's settings and GitHub Pages;
- the rulesets: `main` (merge queue, required checks), `App branches`, `branch names` and `who pushes`;
- the environments (`submission-worker`, `photo-storage`, `cache-purge`, `infra`, `infra-plan`, `github-pages`), and their deployment rules;
- repository variables (`SUBMIT_APP_*`, `CLOUDFLARE_ACCOUNT_ID`, `PHOTOS_URL`);
- the `submission` label;
- the teams (`maintainers`, `submission-reviewers`, `response-reviewers`), their members and their access;
- which GitHub Actions may run, and the workflows’ default token;
- CodeQL’s query suite (`extended`), set through the API by the workflow.

Every Monday the same workflow plans only, and fails if something was changed by hand. Before using the token at all, the workflow checks that the latest change to `infra/` was merged by an admin through a pull request.

## Permissions, and why

| Permission | Access | Needed for |
|---|---|---|
| Administration | read and write | repository settings, rulesets, environments, team access, Actions settings |
| Pages | read and write | GitHub Pages and its custom domain |
| Variables | read and write | repository variables |
| Issues | read and write | labels |
| Members (organisation) | read and write | creating teams and managing their members |
| Metadata | read | always included |

The workflow names these when it asks for a token (`permission-*` in infra.yml), so a permission added to the App later doesn't reach it until the workflow asks for it too.

**No webhook, and no callback URL:** it never signs anyone in.

## What it can't do

- **Its key only reaches jobs on `main`.** It's a secret in the `infra` environment, and admins can't bypass that rule.
- **It can't write code or data.** It has no Contents or Pull requests permission.
- **It can't touch Cloudflare.** That's the separate `CLOUDFLARE_API_TOKEN` in the same environment ([infra/README.md](../../infra/README.md), "Bootstrap").

## What it needs

| Name | Kind | Where |
|---|---|---|
| `INFRA_APP_CLIENT_ID` | variable | the `infra` and `infra-plan` environments |
| `INFRA_APP_PRIVATE_KEY` | secret | the `infra` and `infra-plan` environments (in `infra-plan`, the workflow asks for read permissions, except Administration: GitHub only shows rulesets' bypass lists to tokens that can edit them) |

`npm run infra:bootstrap` sets both.

## Looking after it

- **Rotating the key:**
  1. Generate a new private key in the App's settings.
  2. Run `npm run infra:bootstrap` and answer "replace".
  3. Delete the old key.
- **Adding a permission:** needed when `infra/` starts managing something new. Save it in the App's settings, accept it on the installation, then update the table above and the bootstrap's table in [infra/README.md](../../infra/README.md).
- **If it's suspended or its key is gone:** nothing that's live changes. Applies, and the Monday drift check, fail until it's back.
