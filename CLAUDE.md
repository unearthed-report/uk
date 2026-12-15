# Unearthed — notes for Claude

- See README.md for commands and layout.
- **Status (2026-12-10).** Built and live:
  - the site on Pages, and the API Worker on `api.`;
  - queue-backed web submissions, with photos in R2 by SHA-256 and previews in git;
  - daily listing checks with Wayback snapshots;
  - product matches for new listings, and "Is it already on Unearthed?", with its usage counted;
  - optional AI suggestions (Workers AI);
  - product pages that handle several reports and listings;
  - infrastructure as code (`infra/`), a merge queue, a CodeQL rule, the `maintainers` team and CODEOWNERS;
  - the App's listing checks and photo moves opening self-merging PRs;
  - "checked: no problems found" reports (never "safe");
  - optional emails through Cloudflare Email Service: submission updates, and product watches with double opt-in. No seller emails.
  - reviewer teams (`submission-reviewers`, `response-reviewers`) as code owners of data, and the required "Review rules" check posted by the review App from its webhooks (worker/src/review-rules.ts; its key is only on the Worker); only maintainers and the App may push to people's branches. Docs for each GitHub App are in docs/apps/.
  - `/verify` as the one accept step: phases 1–3 of [docs/submission-store.md](docs/submission-store.md) (#74–#79, #92, #101). The merge queue refuses anything `/verify` hasn't been through.
  - eBay listings read through eBay's Browse API (production keys, 2026-12-10).

  Next, in order:
  1. [docs/releases-and-environments.md](docs/releases-and-environments.md) (proposed 2026-12-10): a release for every merge to `main` deployed without rebuilding (still to GitHub Pages), then the site on Cloudflare, staging (a `staging` branch for its data) in Unearthed's own Cloudflare account, gradual production rollouts of releases only, branch previews of the site, then production into the new account. This replaces "Wrangler environments" and "Move to its own Cloudflare account": the current account is shared, and R2 and AI Gateway token scopes can't be narrowed below a whole account. The new account needs Workers Paid, as the current one has.
  2. Phase 4 of docs/submission-store.md: submission state and limits from KV into a Durable Object (key-value storage, no SQL). After the account move, so its data needn't be moved.
  3. Web Analytics.

  Email Routing's records exist.
- **How changes land:**
  - **Every change is a PR to `main`,** merged through the merge queue as a merge commit. Data and code go in separate PRs (the *Pull request scope* check enforces this). The user pushes branches; Claude opens PRs with `gh`. When the user asks Claude to open a PR from a cloud session, Claude pushes the branch itself.
  - **What counts as data for that check** (scripts/lib/pr-scope.ts): reports, listings, products, sellers, responses and `corrections.yaml` only. Everything else in `data/` (hazards, regulations, marketplaces, severities, verification levels, categories) counts as site content and goes in the same PR as the code that reads it. So `corrections.yaml` never shares a PR with `hazards.yaml`.
  - **Branch names must start with** `feature/`, `fix/`, `docs/`, `data/`, `infra/`, `ci/` or `chore/` (`branch_prefixes` in infra/envs/production.tfvars). GitHub refuses any other name.
  - **In a cloud session, `gh` has no GraphQL:** `gh pr create` fails. Open PRs with `gh api repos/unearthed-report/uk/pulls -f title=… -f head=… -f base=main -F body=@file`.
  - **Moving a change to a new branch:** apply its patch (`git show <commit> -- <file> | git apply`), never `git checkout <old commit> -- <file>`, which brings back the whole old file and silently undoes anything merged since.
  - **Open each PR against `main`, not on top of another unmerged branch.** CodeQL only scans PRs aimed at `main`. A retargeted PR stays BLOCKED until a new commit starts a scan.
  - **Commit messages and PR bodies** must not quote details of security problems that aren't fixed yet.
  - **`private/` is excluded from git; never commit it.**
- **Diagrams:** [docs/architecture.md](docs/architecture.md) shows what's live on `main`. A PR that changes something it draws (a binding, a store, a flow, a workflow's job) updates it in the same PR. Planned changes are drawn in their design doc (e.g. docs/submission-store.md's "Target architecture") and move into architecture.md as they merge. Mermaid, so GitHub renders it.
- **AI is optional only.** Every AI call must fail quietly: a 429, an error or a timeout just means no suggestion, and nothing waits on it. No AI checks of photos.
- Infrastructure as code (2026-12-08): Cloudflare and GitHub settings live in [infra/](infra/) (OpenTofu 1.13, state in R2, applied by .github/workflows/infra.yml on merge). Names and limits go in `infra/envs/<env>.tfvars`, not in the .tf files. Don't change those settings by hand or with ad-hoc `gh api` calls; change infra/. The Worker's own bindings stay in worker/wrangler.jsonc.
- Versions: Astro 7, Tailwind 4, Zod 4, Vitest 5, Playwright 1.65. TypeScript is pinned to 6.0.3 because `@astrojs/check` 0.9 doesn't support TS 7.
- Astro 7's `astro preview` detaches into the background in non-interactive shells; use `npm run serve` (scripts/serve.ts) to serve `dist/` instead. Playwright uses it.
- The container has no system fonts, so sharp can't render text; `npm run og:image` uses Playwright with inlined fonts.
- **Formatting:** there's no Prettier config. Code uses single quotes and lines up to about 160 characters. Don't run Prettier with its defaults; for a new file, `npx prettier --single-quote --print-width 160`, and never reformat whole existing files.
- **Where facts live:** facts several pages share come from `data/` (see CONTRIBUTING.md, "The data files"); limits the code enforces live in one constant each (src/lib/retention.ts, photo-limits.ts, check-age.ts, licence.ts) and pages word them from there. Don't type a number, date, phone number or official link into page copy if one of those already holds it.
- **Keep sessions small:** one task per chat. Every step re-reads the whole conversation, so a long chat covering several jobs costs far more. Hand over with a line such as "follow-up to #143: …". Prefer a targeted search to reading a large file in full, and build and compare pages once, at the end.
- **Work inside the dev container** ([.devcontainer/](.devcontainer/)), which provides Linux Node 24. On the WSL host, the only `npm` on PATH is the Windows install; don't use it (native modules like sharp break).
- Decisions: scope = electrical products sold to UK buyers (lamps first); name = **Unearthed**; GitHub home = **github.com/unearthed-report/uk** (remote `origin`). Site: **https://unearthed.org.uk** on GitHub Pages, proxied/cached by Cloudflare (domain registered on Cloudflare). API Worker (worker/) on **https://api.unearthed.org.uk**. Both deployed by `.github/workflows/deploy.yml`. The user chose this over serving the site from the Worker (2026-12-07).
- Web submission (2026-12-07): option B chosen: a Cloudflare Worker + GitHub App (sign in with GitHub, the App opens the PR; since 2026-12-08 the commit is the App's, signed by GitHub, with the user as Co-authored-by, because main requires signed commits). Code in [worker/](worker/), deployed by `.github/workflows/deploy.yml`; one-time setup in worker/README.md.
- Submission design decisions (2026-12-09; details in docs/submission-store.md): no relational database (no D1); previews stay in git as the public record of every photo; web submissions keep full photos out of PRs (rejected ones' photos can then be deleted from R2); `/verify` is the one accept step for every submission.
- The user's git email is a GitHub noreply address on purpose; don't change it or put their personal email in commits.
- Dec 2026 npm registry check: TypeScript 7 (native compiler) is the current release. If `@astrojs/check` or other tooling doesn't support it yet, pin the latest TypeScript that does.
