# Design: releases and environments

Status: proposed (2026-12-10), not started. It replaces two items of CLAUDE.md's "Next" list
("Wrangler environments" and "Move Unearthed to its own Cloudflare account"): both become phases
here. How things are today is in [architecture.md](architecture.md); as each phase merges, its
part of the diagrams below moves there.

## Why change

- **There's only one environment.** Every change to the Worker is first tried on the live site.
  A staging copy of the API needs its own KV, R2, queues and GitHub App, and a staging copy of the
  site needs a second host: GitHub Pages serves one site per repository.
- **A deploy rebuilds from source.** What's live is whatever the deploy job built, so it can't be
  checked against what was tested, and going back means reverting and rebuilding.
- **Cloudflare is in front of GitHub Pages anyway.** It proxies and caches the site, so we already
  need a cache-purge job, its own environment and token, the "Full" (not strict) TLS setting for
  GitHub's certificate, and four A records. Serving the site from Cloudflare removes all of that.
- **The account move needs a rehearsal.** Building staging in the new account is that rehearsal.

## What we're aiming for

- **The site is served by Cloudflare** (a Worker with static assets), not GitHub Pages.
- **Every merge to `main` makes a release:** the site and the API Worker built once, attached to a
  GitHub release with a build-provenance attestation. Deploys never build; they deploy a release.
- **Two environments, `staging` and `production`**, each with its own Cloudflare resources,
  secrets and GitHub App. A new release goes to staging first, as a pre-release.
- **Promotion:** a release is promoted to production when a maintainer approves it. A release
  whose code is the same as production's (a data-only merge) is promoted at once, so approved
  reports never wait on anyone.
- **Previews of the site for every branch** in this repository, against the staging API.
- **Rollback** deploys an earlier release.

## Target architecture

Where the plan ends up, after phase 6. Green is new, amber changes, grey dashed goes. The PR
numbers are the plan's, below.

```mermaid
flowchart LR
  dev(["Maintainer"])
  reader(["Reader"])

  subgraph GH["GitHub: unearthed-report/uk"]
    main[("main")]
    release["Release workflow<br/>builds once, attests<br/>PRs 3, 4"]
    rels[("Releases<br/>v2026.12.10.1 …<br/>pre-release → release")]
    deploy["Deploy workflow<br/>deploys a release, never builds<br/>PRs 4, 9"]
    previews["Preview workflow<br/>branches here, never forks<br/>PR 10"]
    pagesgone["GitHub Pages<br/>+ cache purge<br/>PR 2"]
  end

  subgraph SB["GitHub: sandbox repo"]
    sbprs["Staging's submission PRs<br/>PR 8"]
  end

  subgraph NEW["Cloudflare: Unearthed's own account"]
    subgraph STG["staging"]
      sitestg["Site Worker<br/>+ branch previews"]
      apistg["API Worker<br/>own KV, R2, queues<br/>email and AI off"]
    end
    subgraph PRD["production · PR 11"]
      siteprd["Site Worker<br/>unearthed.org.uk<br/>PRs 1, 2"]
      apiprd["API Worker<br/>api.unearthed.org.uk"]
    end
  end

  dev -- "merge" --> main --> release --> rels
  rels -- "pre-release" --> deploy
  dev -- "approve promotion" --> deploy
  deploy --> sitestg
  deploy --> apistg
  deploy --> siteprd
  deploy --> apiprd
  main -.-> pagesgone
  previews --> sitestg
  apistg -- "opens PRs" --> sbprs
  reader --> siteprd
  reader --> apiprd

  classDef new fill:#d4f4dd,stroke:#2e7d32,color:#000
  classDef changed fill:#fff1c9,stroke:#b8860b,color:#000
  classDef gone fill:#eee,stroke:#999,stroke-dasharray:5 5,color:#666
  class release,rels,previews,sbprs,sitestg,apistg,siteprd new
  class deploy,apiprd changed
  class pagesgone gone
```

### A code change, after phase 4

```mermaid
sequenceDiagram
  autonumber
  actor M as Maintainer
  participant Q as Merge queue
  participant R as Release workflow
  participant GH as GitHub Releases
  participant D as Deploy workflow
  participant S as Staging
  participant P as Production

  M->>Q: merge a code PR
  Q->>R: push to main
  R->>R: build the site (once per environment) and the Worker bundle
  R->>GH: pre-release v2026.12.10.2, files + attestation
  GH->>D: released
  D->>D: verify the attestation
  D->>S: deploy the release
  Note over M,S: try it on staging
  M->>D: approve "production" (the environment's reviewers)
  D->>P: deploy the same files
  D->>GH: mark it the latest release
```

### A data change

A data-only merge (a report, the daily listing check, a photo move) makes a release too. Its code
is the same as production's, so the deploy workflow promotes it without waiting: staging and
production get it one after the other. If a code release is waiting for approval, the data
release contains that code too, so it waits with it; promote code releases promptly.

## Decisions

Made while writing this plan; each can be changed before its phase starts.

1. **A release for every merge to `main`.** Not only for code: a data merge changes the site, and
   the same "build once, deploy what was built" rule should hold for it. Releases will be
   frequent (a few a day); their notes say whether they're data only.
2. **Versions are dates:** `v2026.12.10.1`, `v2026.12.10.2`, …. A website has no API users to
   promise compatibility to, so semver says nothing useful.
3. **Pre-release means "not in production yet".** Promotion clears the flag and marks it latest.
4. **Built once per environment.** The site build bakes in the API's address (`SUBMIT_API`), so
   the release workflow builds the site twice from the same commit, in the same job: one for
   staging, one for production. The Worker bundle is built once; its settings are passed at deploy
   time, as today (`--var`). Canonical links, the sitemap and RSS use production's address in both;
   staging adds `X-Robots-Tag: noindex`.
5. **Deploys check the attestation** (`gh attestation verify`) before deploying, so only files the
   release workflow built can reach Cloudflare.
6. **Release tags are protected:** a ruleset lets only the release workflow create `v*` tags, and
   nobody update or delete them. Immutable releases, if the organisation can turn them on.
7. **Promotion is gated by GitHub environments.** `production` requires a maintainer's approval
   (as `infra` does). Data-only promotions deploy through `production-data`, which holds the same
   Cloudflare token but needs no approval and is limited to `main`; the deploy workflow on `main`
   decides which, by comparing the release's code with production's.
8. **Staging is separate all the way down:** its own Cloudflare account resources, secrets, sign-in
   OAuth App and submission App. It can't write to this repository or production's buckets.
9. **Branch previews only for branches in this repository,** never forks: a preview build runs the
   branch's code. `submission/` and `verified/` branches get previews too, so reviewers can see a
   report rendered before it merges.

## Plan: phases and pull requests

Each pull request is a code pull request to `main` on its own (or `infra/` where it says), leaves
the site working, and updates the docs it affects (architecture.md, credentials.md, the runbook,
worker/README.md). Each fills in its own row's **Done** column with its number, and the status line
at the top.

### Phase 1: the site on Cloudflare

No change in what readers see. GitHub Pages keeps serving until PR 2 switches the domain.

| PR | What | Where | Done |
|---|---|---|---|
| 1 | **A site Worker serving `dist/`** with static assets: 404 page, trailing slashes as Pages does them, the security headers. Deployed by the deploy workflow alongside Pages, on a `workers.dev` address, so the two can be compared | site/wrangler.jsonc, .github/workflows/deploy.yml | |
| 2 | **Switch the domain.** unearthed.org.uk as the site Worker's custom domain; remove the Pages A records, `github_repository_pages`, the `github-pages` and `cache-purge` environments and the purge job; "Full (strict)" TLS; Let's Encrypt out of the CAA list if nothing else needs it. Then the user deletes the cache token | infra/, .github/workflows/deploy.yml | |

Done when unearthed.org.uk is served without GitHub Pages and the site looks the same.

### Phase 2: releases, production only

| PR | What | Where | Done |
|---|---|---|---|
| 3 | **The release workflow.** On every push to `main`: validate, build the site and the Worker bundle (`wrangler deploy --dry-run --outdir`), attach them to a release with notes from the merged PRs, attest. Nothing deploys from it yet | .github/workflows/release.yml | |
| 4 | **Deploy a release.** The deploy workflow takes a release (the new one, or any earlier one by hand: rollback), verifies the attestation, deploys its files. No more building in deploy.yml. The daily rebuild and photos.yml's `site_only` run (see "Open questions") | .github/workflows/deploy.yml, photos.yml | |
| 5 | **Tags and environments in infra:** the `v*` tag ruleset; `production` with maintainers as reviewers; `production-data` | infra/ | |

Done when a deploy is a release, and deploying an earlier release puts it back.

### Phase 3: staging, in the new Cloudflare account

| PR | What | Where | Done |
|---|---|---|---|
| 6 | **The new account in infra:** a second Cloudflare provider for the new account (state in the current R2 until phase 6), staging's buckets, queues, AI Gateway (off) | infra/ | |
| 7 | **Wrangler environments.** `env.staging` in worker/wrangler.jsonc and site/wrangler.jsonc: staging's names for every binding, email and AI off, crons that only touch the sandbox. GitHub environment `staging` with its own token and secrets | worker/wrangler.jsonc, site/wrangler.jsonc, infra/ | |
| 8 | **The sandbox repository and staging's Apps:** a repo where staging opens its submission PRs, a staging submission App installed only there, a staging sign-in OAuth App | infra/github.tf, docs/apps/ | |

Done when a submission on staging opens a PR in the sandbox, and nothing in production changed.

### Phase 4: promotion

| PR | What | Where | Done |
|---|---|---|---|
| 9 | **Pre-release to staging, promotion to production.** A new release goes to staging; production needs the `production` approval, or goes through `production-data` when its code is production's. Promotion marks it latest | .github/workflows/deploy.yml | |

Done when a code change reaches production only after staging and an approval, and a data change
reaches it with no one waiting.

### Phase 5: branch previews

| PR | What | Where | Done |
|---|---|---|---|
| 10 | **A preview of the site for each branch** in this repository (not forks), against the staging API: built on push, uploaded as a preview of staging's site Worker, its address commented on the PR. Never released | .github/workflows/preview.yml | |

### Phase 6: production into the new account

| PR | What | Where | Done |
|---|---|---|---|
| 11 | **Move production:** the zone, R2 (copy the buckets), KV (copy what's worth keeping, or wait: phase 4 of docs/submission-store.md moves submission state into a Durable Object, which could then be created in the new account with nothing to copy), Email Routing and sending, AI Gateway, the infra state bucket. Its own checklist in the runbook first | infra/, docs/runbook.md | |

Then the old account's tokens are deleted, and the restrictions in docs/credentials.md that exist
only because the account is shared ("R2 can't be scoped below the account") go.

## Open questions

1. **Where staging's submissions go.** A sandbox repository (planned above), or a `staging` branch
   in this one. The branch is simpler, but shares this repository's rulesets, code owners, review
   rules and merge queue with production, and staging's App would need write access here.
2. **Staging in the new account** (planned above), or in the current one first. The new account
   rehearses the move; the current one is quicker but every staging token reaches production's
   buckets too.
3. **The daily rebuild.** The published counters change with the date, so deploy.yml rebuilds the
   site every morning. Either the release workflow makes a release each morning from `main` (same
   code, so it promotes itself), or the date-dependent numbers are worked out in the browser and the
   daily rebuild goes. The first is simpler.
4. **Staging's addresses before the zone moves.** A Worker's custom domain must be on a zone in the
   same account, and unearthed.org.uk stays in the current account until phase 6. So staging uses
   `workers.dev` addresses until then; the sign-in OAuth App's callback is set to that.
5. **Cloudflare Pages instead of a site Worker.** Both do per-branch previews. A Worker with static
   assets uses the same Wrangler environments as the API, and is where Cloudflare is putting new
   features; Pages is simpler for previews.

### To check before each phase

Not verified while writing this; each could change a phase.

- Workers static assets: the most files in one deployment on Workers Paid (the site has one file
  per page and image size), and how 404s and trailing slashes compare with Pages (phase 1).
- Workers preview URLs: whether a named preview (one per branch) can be uploaded from CI and
  replaced on the next push, and how long they last (phase 5).
- Whether the organisation can turn on immutable releases (phase 2).
- Moving a zone between Cloudflare accounts: what's kept (DNS, Email Routing, DMARC reports), and
  whether there's downtime (phase 6).
