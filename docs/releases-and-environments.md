# Design: releases and environments

Status: being built (from 2026-12-10). Phase 1, PR 1 (the release workflow): #107. PR 2 (deploying a release): #108. PR 3 (release tags, immutable releases): #109. It replaces two items of CLAUDE.md's "Next" list
("Wrangler environments" and "Move Unearthed to its own Cloudflare account"): both become phases
here. How things are today is in [architecture.md](architecture.md); as each phase merges, its
part of the diagrams below moves there.

## Why change

- **There's only one environment.** Every change to the Worker is first tried on the live site.
  A staging copy of the API needs its own KV, R2, queues and GitHub App, and a staging copy of the
  site needs a second host: GitHub Pages serves one site per repository.
- **A deploy rebuilds from source.** What's live is whatever the deploy job built, so it can't be
  checked against what was tested, and going back means reverting and rebuilding.
- **A deploy goes to everyone at once.** There's no way to give a new version a small share of
  real traffic first, or to take it back in seconds.
- **Cloudflare is in front of GitHub Pages anyway.** It proxies and caches the site, so we already
  need a cache-purge job, its own environment and token, the "Full" (not strict) TLS setting for
  GitHub's certificate, and four A records. Serving the site from Cloudflare removes all of that.
- **The account move needs a rehearsal.** Building staging in the new account is that rehearsal.

## Code and data

Two separate things decide what someone sees: **which code** runs (a release) and **which data**
it uses (an environment). Writes always go to the environment's own data.

| | Code | Data | For |
|---|---|---|---|
| **Production** | releases only, rolled out gradually | production: `main`, production's KV and R2 | readers |
| **Staging** | a release, or by hand any branch | its own: the `staging` branch, staging's KV and R2 | trying submissions, `/verify`, emails and crons without touching production |
| **Branch previews** (the site only) | a branch | that branch's `data/` | reviewing a change, or a report before it merges. Static pages: they write nothing, and the API refuses them (its CORS allows only the site's own address) |

**Only a release ever runs on production data.** A release is code that was reviewed and merged.
There is no "preview" of the API Worker: any version of it bound to production's KV, R2 and App
writes for real, so it's production, and it goes out as a production rollout.

## What we're aiming for

- **The site is served by Cloudflare** (a Worker with static assets), not GitHub Pages.
- **Every merge to `main` makes a release:** the site and the API Worker built once, attached to a
  GitHub release with a build-provenance attestation. Deploys never build; they deploy a release.
- **A new release goes to staging first,** as a pre-release.
- **Production rollouts are gradual:** once a maintainer approves, a release gets a share of
  production's traffic (10% at first), then 100%. Taking it back is a Workers rollback, in seconds.
  A data-only merge is released on production's code and goes straight to 100%: data never waits
  for code, so approved reports never wait on anyone.
- **Previews of the site for every branch** in this repository, against the staging API.

## Target architecture

Where the plan ends up, after phase 6. Green is new, amber changes, grey dashed goes. The PR
numbers are the plan's, below.

```mermaid
flowchart LR
  dev(["Maintainer"])
  reader(["Reader"])

  subgraph GH["GitHub: unearthed-report/uk"]
    main[("main<br/>production data")]
    staging[("staging branch<br/>a copy of main's data<br/>+ test submissions · PR 8")]
    release["Release workflow<br/>builds once, attests<br/>PRs 1, 2"]
    rels[("Releases<br/>v2026.12.10.1 …<br/>pre-release → release")]
    deploy["Deploy workflow<br/>deploys a release, never builds<br/>gradual rollout · PRs 2, 9"]
    previews["Preview workflow<br/>branches here, never forks<br/>PR 10"]
    pagesgone["GitHub Pages<br/>+ cache purge<br/>PR 5"]
  end

  subgraph NEW["Cloudflare: Unearthed's own account"]
    subgraph STG["staging · PRs 6–8"]
      sitestg["Site Worker<br/>+ branch previews"]
      apistg["API Worker<br/>own KV, R2, queues<br/>email and AI off"]
    end
    subgraph PRD["production · PR 11"]
      siteprd["Site Worker<br/>unearthed.org.uk<br/>PRs 4, 5"]
      apiprd["API Worker<br/>api.unearthed.org.uk<br/>versions: 10% → 100%"]
    end
  end

  dev -- "merge" --> main --> release --> rels
  rels -- "pre-release" --> deploy
  dev -- "approve the rollout" --> deploy
  deploy --> sitestg
  deploy --> apistg
  deploy --> siteprd
  deploy --> apiprd
  main -.-> pagesgone
  previews --> sitestg
  apistg -- "staging App:<br/>staging/** only" --> staging
  main -- "reset by hand" --> staging
  reader --> siteprd
  reader --> apiprd

  classDef new fill:#d4f4dd,stroke:#2e7d32,color:#000
  classDef changed fill:#fff1c9,stroke:#b8860b,color:#000
  classDef gone fill:#eee,stroke:#999,stroke-dasharray:5 5,color:#666
  class release,rels,previews,staging,sitestg,apistg,siteprd new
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

  Note over M,P: data merged meanwhile is released on production's code, and goes straight out
  M->>Q: merge a code PR
  Q->>R: push to main
  R->>R: build the site (once per environment) and the Worker bundle
  R->>GH: pre-release v2026.12.10.2, files + attestation
  GH->>D: released
  D->>D: verify the attestation
  D->>S: deploy the release
  Note over M,S: try it on staging
  M->>D: approve "production" (the environment's reviewers)
  D->>P: new versions of both Workers, 10% of traffic
  Note over M,P: watch errors and the health check
  alt looks right
    M->>D: complete the rollout
    D->>P: 100%
    D->>GH: mark it the latest release
  else something's wrong
    M->>D: roll back
    D->>P: the previous versions, 100%
  end
```

### A data change

**Data never waits for code.** Merging data works as it does today (review, `/verify`, the merge
queue, self-merging listing checks); this plan only changes what happens after.

A data-only merge (a report, the daily listing check, a photo move) makes a release too, built
from **production's code and `main`'s data**, and the deploy workflow sends it to staging and
production, straight to 100%, with no one waiting. Usually production's code is `main`'s. When a
code release is waiting for its rollout, it isn't: the data release is built from the production
release's code with `main`'s `data/` on top, so the waiting code stays out of it.

The one exception is data that needs code not yet in production (a report using a new field). It
fails validation against production's code, so its release waits for that code's rollout, and the
run says why.

## Decisions

Made while writing this plan; each can be changed before its phase starts.

1. **A release for every merge to `main`.** Not only for code: a data merge changes the site, and
   the same "build once, deploy what was built" rule should hold for it. Releases will be
   frequent (a few a day); their notes say whether they're data only. A data release names the
   code it was built with (a release tag) and the data (a commit on `main`); see "A data change".
2. **Versions are dates:** `v2026.12.10.1`, `v2026.12.10.2`, …. A website has no API users to
   promise compatibility to, so semver says nothing useful.
3. **Pre-release means "not fully in production yet".** Completing the rollout clears the flag and
   marks it latest.
4. **Built once per environment.** The site build bakes in the API's address (`SUBMIT_API`), so
   the release workflow builds the site twice from the same commit, in the same job: one for
   staging, one for production. The Worker bundle is built once; its settings are passed at deploy
   time, as today (`--var`). Canonical links, the sitemap and RSS use production's address in both;
   staging adds `X-Robots-Tag: noindex`.
5. **Deploys check the attestation** (`gh attestation verify`) before deploying, so only files the
   release workflow built can reach Cloudflare.
6. **Release tags are protected, and releases immutable:** a ruleset stops anyone, admins
   included, moving or deleting `v*` tags. Keeping their creation to workflows isn't possible (a
   repository ruleset can't name GitHub Actions as a bypass); a stray tag isn't a release, so it's
   never deployed, and at worst shifts the next release's number or where its notes start. Immutable releases lock each published release's tag and files (its title,
   notes, pre-release and latest flags can still change), and GitHub signs a release attestation
   for each (`gh release verify`). The attestation's Sigstore bundle is attached to each release
   too, as `attestation.sigstore.json`, where tools such as OpenSSF Scorecard look for signatures.
7. **Rollouts are gated by GitHub environments.** `production` requires a maintainer's approval
   (as `infra` does). Data-only releases deploy through `production-data`, which holds the same
   Cloudflare token but needs no approval and is limited to `main`; the deploy workflow on `main`
   decides which, by comparing the release's code with production's.
8. **Gradual rollouts use Workers versions:** `wrangler versions upload`, then `versions deploy`
   with a percentage, for the site Worker and the API Worker. During a rollout a reader can get the
   new site with the old API or the other way round, so **the API keeps working with the previous
   release's site**, and the site with the previous API. A change that can't do that is split into
   two releases.
9. **Staging's data is a `staging` branch in this repository.** It starts as a copy of `main`, and
   can be reset to `main` by hand (a workflow, maintainers only). Staging's submission branches are
   `staging/submission/…` and open PRs into `staging`, never `main`; they're labelled `staging`.
10. **Staging has its own GitHub Apps** (submission and sign-in) and Cloudflare resources. A
    ruleset lets the staging App push only to `staging` and `staging/**`: GitHub can't limit an App
    to branches, but a ruleset can. Staging's `/verify` and photo jobs use a `staging-photos`
    environment allowed only on those branches, so production's environments stay `main`-only.
11. **Branch previews only for branches in this repository,** never forks: a preview build runs the
    branch's code. `submission/` and `verified/` branches get previews too, so reviewers can see a
    report rendered before it merges.

## Plan: phases and pull requests

Each pull request is a code pull request to `main` on its own (or `infra/` where it says), leaves
the site working, and updates the docs it affects (architecture.md, credentials.md, the runbook,
worker/README.md). Each fills in its own row's **Done** column with its number, and the status line
at the top.

### Phase 1: releases, still on GitHub Pages

The site stays on GitHub Pages; only how it gets there changes. The deploy workflow downloads the
release's built site and hands it to Pages (`upload-pages-artifact`, `deploy-pages`), then clears
Cloudflare's cache, as today.

| PR | What | Where | Done |
|---|---|---|---|
| 1 | **The release workflow.** On every push to `main`: validate, build the site and the Worker bundle (`wrangler deploy --dry-run --outdir`), attach them to a pre-release with `release.json` (the commit, data or code, each file's SHA-256, the addresses the site was built for) and notes from the merged PRs, attest. Nothing deploys from it yet | .github/workflows/release.yml, scripts/release-info.ts, scripts/lib/release.ts | #107 |
| 2 | **Deploy a release.** Release.yml starts deploy.yml with the new tag; by hand, any earlier tag is a rollback. It verifies each file's attestation (signed by release.yml on `main`, from the release's commit) and deploys it: the site to GitHub Pages, the Worker with `wrangler deploy --no-bundle`, both to 100%, then marks the release latest. No more building in deploy.yml. The Worker is deployed if its inputs differ from the live Worker's commit. The daily rebuild and photos.yml's run are new releases of `main` (kind `rebuild`; open question 2, first answer) | .github/workflows/deploy.yml, release.yml, photos.yml, scripts/release-info.ts | #108 |
| 3 | **Release tags and immutable releases:** the `v*` tag ruleset (never moved or deleted; one keeping creation to workflows was refused by GitHub, so a fix followed); immutable releases (set by the infra workflow, as the provider can't); the attestation bundle attached to each release. The `production` and `production-data` environments moved to PR 9, which first uses them | infra/, .github/workflows/infra.yml, release.yml | #109 |

Done when a deploy is a release, and deploying an earlier release puts it back.

### Phase 2: the site on Cloudflare

No change in what readers see. GitHub Pages keeps serving until PR 5 switches the domain. Only the
deploy step changes: the release workflow is as phase 1 left it.

| PR | What | Where | Done |
|---|---|---|---|
| 4 | **A site Worker serving the release's site** with static assets: 404 page, trailing slashes as Pages does them, the security headers. Deployed from each release alongside Pages, on a `workers.dev` address, so the two can be compared | site/wrangler.jsonc, .github/workflows/deploy.yml | |
| 5 | **Switch the domain.** unearthed.org.uk as the site Worker's custom domain; remove the Pages A records, `github_repository_pages`, the `github-pages` and `cache-purge` environments and the purge job; "Full (strict)" TLS; Let's Encrypt out of the CAA list if nothing else needs it. Then the user deletes the cache token | infra/, .github/workflows/deploy.yml | |

Done when unearthed.org.uk is served without GitHub Pages and the site looks the same.

### Phase 3: staging, in the new Cloudflare account

| PR | What | Where | Done |
|---|---|---|---|
| 6 | **The new account in infra:** a second Cloudflare provider for the new account (state in the current R2 until phase 6), staging's buckets, queues, AI Gateway (off) | infra/ | |
| 7 | **Wrangler environments.** `env.staging` in worker/wrangler.jsonc and site/wrangler.jsonc: staging's names for every binding, email and AI off, `GITHUB_BASE_BRANCH` `staging`. GitHub environment `staging` with its own token and secrets | worker/wrangler.jsonc, site/wrangler.jsonc, infra/ | |
| 8 | **The `staging` branch and staging's Apps:** the branch, and the workflow that resets it to `main`; a staging submission App, and the ruleset that keeps it to `staging` and `staging/**`; a staging sign-in OAuth App; the `staging-photos` environment; staging's branch prefixes in the Worker | infra/github.tf, worker/src/, .github/workflows/, docs/apps/ | |

Done when a submission on staging opens a PR into `staging`, `/verify` works on it, and nothing in
production changed.

### Phase 4: staging first, then gradual rollouts

| PR | What | Where | Done |
|---|---|---|---|
| 9 | **Pre-release to staging, then a gradual production rollout.** The `production` environment (maintainers as reviewers) and `production-data` in infra/. A new release goes to staging; with the `production` approval, both Workers get a new version at 10%; completing (100%, marked latest) or rolling back are buttons on the run. Data-only releases are built from production's code and `main`'s data, and go through `production-data` straight to 100%, even while a code release waits | .github/workflows/deploy.yml, docs/runbook.md | |

Done when a code change reaches production only after staging and an approval, at 10% first, and a
data change merged while it waits reaches production with no one waiting, without that code.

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

1. **Staging in the new account** (planned above), or in the current one first. The new account
   rehearses the move; the current one is quicker but every staging token reaches production's
   buckets too.
2. **The daily rebuild.** The published counters change with the date, so the site is rebuilt
   every morning. Since PR 2 the release workflow makes a release each morning from `main` (kind
   `rebuild`). The alternative, working out the date-dependent numbers in the browser so the daily
   rebuild can go, is still open.
3. **Staging's addresses before the zone moves.** A Worker's custom domain must be on a zone in the
   same account, and unearthed.org.uk stays in the current account until phase 6. So staging uses
   `workers.dev` addresses until then; the staging sign-in OAuth App's callback is set to that.
4. **Cloudflare Pages instead of a site Worker.** Both do per-branch previews. A Worker with static
   assets uses the same Wrangler environments and versions (so gradual rollouts) as the API, and
   is where Cloudflare is putting new features; Pages is simpler for previews.
5. **Staging's crons.** The daily listing check on staging would open PRs into `staging` and use
   the eBay keys' daily allowance; probably off, run by hand when needed.
6. **A/B experiments.** A gradual rollout is a safety measure, not an experiment: measuring which
   version does better needs analytics (CLAUDE.md's "Web Analytics") and a visitor kept on one
   version. Later, if ever.

### To check before each phase

Not verified while writing this; each could change a phase.

- Workers static assets: the most files in one deployment on Workers Paid (the site has one file
  per page and image size), and how 404s and trailing slashes compare with Pages (phase 2).
- Gradual deployments of a Worker with static assets: whether the assets split with the version,
  and whether a reader stays on one version between requests (phase 4).
- Workers preview URLs: whether a named preview (one per branch) can be uploaded from CI and
  replaced on the next push, and how long they last (phase 5).
- Moving a zone between Cloudflare accounts: what's kept (DNS, Email Routing, DMARC reports), and
  whether there's downtime (phase 6).
