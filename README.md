# Unearthed

[![OpenSSF Scorecard](https://api.scorecard.dev/projects/github.com/unearthed-report/uk/badge)](https://scorecard.dev/viewer/?uri=github.com/unearthed-report/uk)
[![OpenSSF Best Practices](https://www.bestpractices.dev/projects/17954/badge)](https://www.bestpractices.dev/projects/17954)

**Public, photo-backed reports of dangerous electrical products sold to UK buyers through
online marketplaces, and how long they stay on sale after being reported.**

Unearthed names the marketplaces, listings and sellers; groups the same physical product sold
under different names and listings; and counts the days each listing stays on sale after
someone reported it. Every finding links to photos taken by the person who reported it.

The data is the database: plain YAML and Markdown files in [`data/`](data/). The website, a
JSON API, a CSV download and an RSS feed are all generated from them, and anyone can reuse
them under CC BY 4.0.

- **Found something dangerous?** Submit it at https://unearthed.org.uk/guides/submit/ (sign in
  with GitHub), or see [CONTRIBUTING.md](CONTRIBUTING.md).
- **Seller or marketplace named here?** You have a right of reply: see the site's
  *About → Right of reply* page.

## Quick start

Work inside the dev container ([.devcontainer/](.devcontainer/)), which provides Node 24.

```sh
npm install
npm run dev        # http://localhost:4321 — shows drafts and unreviewed reports
```

| Command | What it does |
|---|---|
| `npm run new:report` | Paste a listing URL; it reads the listing page, takes your photos from `inbox/` (cleaning them), and writes a report that passes validation |
| `npm run update:report [-- <report-id>]` | Change an existing report: add someone you told or their reply, add or reword a problem or check, link photos, fix the order date, price, markings, video or credit. Keeps comments; writes only when you save |
| `npm run add:photos [-- <report-id>]` | Add photos from `inbox/` to an existing report: caption them, link them to its problems, clean and copy them in |
| `npm run photos:fetch` | Download full-size photos (kept in Cloudflare R2 by SHA-256; git has 512px previews, 640px before 2026-12-09) into `.photos/`. Runs before `validate`; the build downloads no photos |
| `npm run photos:sync [-- --dry-run]` | Move full-size photos in git to R2 and leave previews (CI does this after merge) |
| `npm run check:listings [-- <marketplace/id>…] [--dry-run] [--no-archive]` | Check recorded listings are still on sale (status, price, Wayback snapshot) and record what changed. The API Worker does this daily and opens a pull request that merges itself; run it locally when the marketplace blocks the Worker |
| `npm run images:normalise -- <folder>` | Rotate, resize to ≤2000px and strip all metadata (including GPS) from photos |
| `npm run validate` | Check every data file: schema, references, IDs, duplicates, photo privacy and size |
| `npm run build` | Build the static site into `dist/` and index it for search |
| `npm run serve` | Serve `dist/` the way GitHub Pages does (respects `BASE_PATH`) |
| `npm run stop` | Stop every dev, preview or serve process for this project, including ones left in the background |
| `npm test` | Unit tests (Vitest) |
| `npm run test:e2e` | Playwright smoke tests against a built site |
| `npm run linkcheck` | Follow every internal link in `dist/` |
| `npm run check` | Type-check (Astro + TypeScript) |
| `npm run lint:workflows` | Lint `.github/workflows/`: actionlint (with shellcheck for `run:` scripts) and zizmor for security problems. Installed by the dev container; CI runs them on pull requests, sandboxed (`.github/workflows/ci.yml`, "Lint workflows") |
| `npm run forms` | Regenerate the GitHub issue forms from `data/` |
| `npm run images:placeholders` | Create placeholder photos for drafts |
| `npm run og:image` | Regenerate the social preview image `public/og.png` |
| `npm run worker:dev` / `worker:deploy` | Run or deploy the API Worker for sign-in and online submissions (see [worker/README.md](worker/README.md)) |
| `npm run stats:listing-checks [-- --days 30]` | What people checked with “Is it already on Unearthed?”: outcomes, websites we don’t cover yet, unrecorded listings checked most (needs `CLOUDFLARE_ACCOUNT_ID` and a token with Account Analytics: Read) |
| `npm run stats:lookups [-- --days 7] [--caller lookup\|check]` | How the Worker’s requests to marketplaces went, per marketplace and kind (page or official API): how many worked, what went wrong (blocked, not found, timeouts…), and how long they took, with a histogram (same token) |
| `npm run worker:data` | Regenerate the Worker's bundled marketplace and hazard list from `data/` |
| `npm run infra -- plan` | See what an infrastructure change would do (Cloudflare and GitHub settings in `infra/`; needs `infra/.env`) |
| `npm run infra:bootstrap` | One-time setup for `infra/`: state bucket, `infra` environment, credentials (see [infra/README.md](infra/README.md)) |
| `npm run brand` | Regenerate the logo and social banners in `brand/` |

### Build settings (environment variables)

| Variable | Default | Purpose |
|---|---|---|
| `BASE_PATH` | `/` | Where the site is served, e.g. `/unearthed` for `https://<org>.github.io/unearthed/` |
| `SITE_URL` | `https://unearthed.org.uk` | Public origin, for canonical links, the feed and the sitemap |
| `REPO_URL` | – | GitHub repository URL. Turns on the "submit evidence" form links |
| `CONTACT_EMAIL` | – | Address for right-of-reply and corrections |
| `SHOW_DRAFTS` | off (on in `npm run dev`) | `1` to publish drafts and unreviewed reports in a build |
| `DATA_DIR` | `data` | Data directory (tests use `tests/fixtures/valid`) |
| `BUILD_DATE` | today | Fix "today" for reproducible counters |
| `PHOTOS_URL` | `https://api.unearthed.org.uk/photos` | Where full-size photos are downloaded from. CI sets `https://photos.unearthed.org.uk` (the repository variable, managed in `infra/`) |

To test the end-to-end checks locally:

```sh
DATA_DIR=tests/fixtures/valid BUILD_DATE=2026-12-01 BASE_PATH=/unearthed npm run build
BASE_PATH=/unearthed npm run linkcheck
BASE_PATH=/unearthed npm run test:e2e
```

## How it fits together

All the documentation is listed in [docs/](docs/README.md).

```
data/                     the database (YAML + Markdown + photos)
src/lib/schema.ts         Zod schemas: the data contract, also published as JSON Schema
src/lib/fs-data.ts        reads data/ (shared by the site, the validator and the scaffolder)
src/lib/model.ts          links everything up and decides what is public
src/lib/metrics.ts        days on sale, days to removal, medians
src/lib/marketplaces.ts   listing URL → marketplace + listing ID (rules live in each marketplace's YAML)
src/lib/api.ts            JSON API and CSV payloads, and their schemas
src/lib/images.ts         the one place that knows where photos are served from
src/content.config.ts     Astro content collections over data/
scripts/                  validate, new-report, normalise-images, linkcheck, serve, forms, og image
tests/unit/               Vitest; tests/fixtures/valid is a small fictional published dataset,
                          tests/fixtures/invalid/<case>/ are overlays that each break one rule
tests/e2e/                Playwright smoke tests
worker/                   the API Worker: sign-in, online submissions, lookups, daily listing checks
infra/                    Cloudflare and GitHub settings as code (OpenTofu); envs/<name>.tfvars per environment
docs/                     the index of all documentation, and a page for each GitHub App
brand/                    logo, symbol and banners (npm run brand)
.github/                  CI, deploy, infrastructure, photo moves, PR comment, issue forms, CODEOWNERS
```

**What gets published.** A report appears on the live site only when it is not `draft: true`
and a maintainer has set `verification` to `reviewed`, `corroborated` or `official`. A listing
or product appears once it has at least one published report. The dev server shows everything,
with a "Draft" banner.

**Hosting.** The static site is on GitHub Pages at https://unearthed.org.uk (proxied and cached
by Cloudflare); sign-in and online submissions are a Cloudflare Worker at
https://api.unearthed.org.uk. [`deploy.yml`](.github/workflows/deploy.yml) deploys both; setup is in
[worker/README.md](worker/README.md). Everything around them (DNS, rules, the AI Gateway, the
repository's rulesets, teams and environments) is code in [infra/](infra/README.md), applied on
merge. Two GitHub Apps do the work on GitHub: see [docs/apps/](docs/apps/README.md). Actions
are pinned by commit SHA; CI runs read-only, and PR comments come from a separate
`workflow_run` job that never runs PR code.

## Licences

- Code: [MIT](LICENSE)
- Data, text and photos: [CC BY 4.0](LICENSE-CONTENT)

This project is not legal advice. Guides describe checks done with the product unplugged only.
