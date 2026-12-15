# Contributing to Unearthed

Thank you. Unearthed only works if the evidence is solid, so this guide is mostly about what
good evidence looks like. The technical part is at the end.

- [Safety first](#safety-first)
- [Evidence standard](#evidence-standard)
- [Style guide](#style-guide)
- [Adding a report](#adding-a-report)
- [The data files](#the-data-files)
- [Updating a listing's status](#updating-a-listings-status)
- [For maintainers](#for-maintainers)
- [Development](#development)

## Safety first

- **Every check is done with the product unplugged.** We never publish evidence from live
  testing.
- Don't take a product apart beyond the plug top (if it has a screw on its face) and covers
  meant to be opened by the user. Don't cut open moulded plugs.
- If a product is scorched, melted or smells of burning, don't use it again.

## Evidence standard

1. **Every finding (and every passed check) links to the reporter’s own photos that back it up.** Findings without photos are not
   published; `npm run validate` enforces this.
2. **Only your own photos**, of a product you bought, from the listing you name.
3. **Facts, not conclusions.** Describe what you saw and measured.
4. **Everything you say must be true**, and you must be willing to stand by it.

### Photos each finding needs

| Hazard code | Photos |
|---|---|
| `no-earth-connection` | The plug opened, showing the empty earth terminal, and/or the meter reading open circuit with one probe on the earth pin and one on bare metal (both visible in the shot). Plus the rating label. |
| `earth-continuity-fail` | A meter reading for each metal part that fails, probes visible. |
| `insulated-earth-pin-on-class-i` | The plug face close up, the metal body, and the rating label. |
| `fuse-missing-or-wrong` | The fuse in place with its rating readable (or the empty holder). |
| `pin-sleeves-missing` / `plug-not-bs1363` | The plug from the side and the face, showing pins and markings. |
| `polarity-or-switch-fault` | Each meter reading with the probes, the switch and the display in shot: the live pin to each lampholder contact with the switch off, and for a screw-in lampholder, which pin connects to the thread. |
| `wrong-voltage-parts` | Each voltage marking close up and readable: lampholder, switch, any bulb supplied. |
| `missing-trader-markings` | Every label, all sides of the box, and the instructions. |
| `rating-label-missing` | Every label and marking on the product, and every side of it, so the gaps show. |
| `listing-misleading` | A dated screenshot of the claim, plus an archive.org link in the listing's `checks`. |

Always include: the product as delivered, its rating label, and a screenshot of the listing.

### Photo rules

- JPEG or PNG, sharp and well lit, with text readable.
- Run `npm run images:normalise -- <photos folder>` before committing. It rotates photos
  upright, resizes them to at most 2000px, and **removes all metadata, including GPS
  location**. CI fails if any photo still has metadata or is over 1 MB.
- Don't edit or filter photos. Blurring personal details is fine.
- File names: lower case, digits and hyphens, numbered in a sensible order, e.g.
  `01-as-delivered.jpg`, `03-plug-opened.jpg`.

### Screenshots of replies (redaction)

- Keep: the date, the company's name and its reply in full, the seller name, product title and price.
- Hide: your name, address, phone number, email, and all but the last four characters of order numbers.
- Also type the reply out word for word in the report's `actions[].quote`.

## Style guide

Write like a careful consumer journalist. Measured writing persuades marketplaces, regulators
and journalists. Angry writing gives them a reason to dismiss it.

| Write | Not |
|---|---|
| "The earth terminal in the plug has no wire attached." | "There's no earth, it's a death trap." |
| "The meter showed open circuit between the earth pin and the base." | "The earth doesn't work." |
| "The listing describes it as 'CE certified'." | "They lied about the CE mark." |
| "Amazon replied: '…'" (in full) | "Amazon couldn't care less." |

- Never use: scam, fraud, criminal, illegal, fake, deliberate, or anything that guesses at motive.
- Don't say a product "will" hurt someone. Describe the defect; the hazard page explains the risk.
- Quote replies word for word. Don't paraphrase.
- Say what you don't know.
- Product names are neutral descriptions: `Black metal desk lamp sold as "T1004"`.

## Adding a report

You can submit through the evidence form on GitHub (no code needed), or with a pull request:

```sh
npm install
npm run new:report
```

The scaffolder asks for the listing URL, works out the marketplace and listing ID, and reuses
the existing listing, seller and product if they are already recorded. It creates:

```
data/reports/<year>/<YYYY-MM-DD-xxxx>/report.md   your report
data/reports/<year>/<YYYY-MM-DD-xxxx>/photos/      put your photos here
data/listings/<marketplace>/<listing-id>.yaml      if the listing is new
data/sellers/<marketplace>/<seller-id>.yaml        if the seller is new
data/products/<slug>.yaml                          if the product is new
```

**From a fork, without the scaffolder** (for example on GitHub's website): name the report's folder
with today's date and any four lower-case letters or digits, such as
`data/reports/2026/2026-12-10-abcd/`. You don't need to pick a unique one. When your pull request
is accepted, `/verify` gives the folder its final name, sets `submitted:` to the day you opened the
pull request and `submitted_by:` to your GitHub name (or leaves it `anonymous`), and photos are
normalised for you.

Then:

1. Copy your photos into `photos/` and run `npm run images:normalise -- <that folder>`.
2. In `report.md`, list each photo with a caption, describe each finding and link its photos,
   add each report you made under `actions`, and write your account in the body.
3. `npm run validate`, then `npm run dev` and look at the product page.
4. Open a pull request. Leave `verification: pending`; a reviewer sets it with `/verify`, which
   also stores your full-size photos and puts previews in their place. Nothing merges before that.

**Changing a report later**, for example when the seller or marketplace replies:
`npm run update:report` (or `npm run update:report -- 2026-12-10-abcd`) walks you through adding
someone you told or their reply, a problem or check, which photos show what, and the purchase
details. `npm run add:photos` adds new photos. A change to a published report goes through review
again, like any other pull request.

Same product, different listing? If you bought the same design from a different listing,
marketplace or brand, point your new listing's `product:` at the existing product. That is how
one product collects listings from across marketplaces.

## The data files

The Zod schemas in [`src/lib/schema.ts`](src/lib/schema.ts) are the definitive reference. Each
is also published as JSON Schema on the site at `/schema/<name>.json`. In short:

**Listing** `data/listings/amazon-uk/B0ABCDEFGH.yaml` (the file name is the marketplace's own
listing ID, so each listing has exactly one file)

```yaml
product: t1004-metal-lamp
url: https://www.amazon.co.uk/dp/B0ABCDEFGH
title_as_listed: Desk Lamp Black Metal Adjustable Reading Light UK Plug
seller: amazon-uk/A1B2C3D4E5F6G7     # sellers/amazon-uk/A1B2C3D4E5F6G7.yaml
sold_by: third-party                 # or: marketplace
fulfilled_by: marketplace            # "Fulfilled by Amazon"; or: seller, unknown
checks:                              # sightings, oldest first
  - { date: 2026-12-01, status: live, price_gbp: 19.99, archive_url: https://web.archive.org/web/… }
```

**Report** `data/reports/2026/2026-12-07-ab12/report.md`

```yaml
---
listing: amazon-uk/B0ABCDEFGH
purchased: 2026-11-20
price_gbp: 19.99
markings: [CE]                       # CE, UKCA, UKNI, none
submitted: 2026-12-07
submitted_by: anonymous
verification: pending                # maintainers: reviewed | corroborated | official
photos:
  - { file: 03-plug-opened.jpg, caption: The plug opened. Nothing is connected to the earth terminal., kind: plug }
video: { url: 'https://youtu.be/…', caption: The continuity test on the earth pin. }   # optional; one YouTube video
findings:
  - hazard: no-earth-connection      # a code from data/hazards.yaml
    description: The plug's earth terminal has no wire attached.
    photos: [03-plug-opened.jpg]
actions:
  - date: 2026-11-25
    to: marketplace                  # seller, trading-standards, manufacturer, other
    organisation: Amazon UK customer service
    outcome: declined                # ignored, acknowledged, refunded, listing-removed, pending, other
    quote: Their reply, word for word.
---

Your account, in your own words.
```

**"Checked: no problems found"** reports have no `findings`, and instead list at least 3
checks that passed, each with a photo (`npm run new:report` and the online form both ask):

```yaml
findings: []
passed:
  - hazard: plug-not-bs1363
    description: Moulded plug, marked BS 1363/A.
    photos: [02-plug-face.jpg]
```

They're listed under *Checked*, never called safe, and left out of every count of problems.
Their seller isn't named. A report with problems can list `passed` checks as well; a hazard
can't be in both. See the [methodology](https://unearthed.org.uk/about/methodology/#checked).

**Product** `data/products/<slug>.yaml`: `name`, `category`, `summary`, `identifiers`
(`model_codes`, `brands`, `eans`), optional `hero_photo`, and `merged_into` for duplicates.
Optional `hero_video: <report ID>` shows that report's video, ready to play, under the main photo.

A report's `video` is a link to one YouTube video (a `youtube.com/watch`, `youtu.be`, or
`/shorts/` link), shown on the report as a link to YouTube. Only the video's ID is kept, so any
tracking or start time in the link is dropped. Nothing loads from YouTube until a reader plays
or opens it; the product page's player is YouTube's privacy-enhanced one (youtube-nocookie.com).
Check what the video shows as you would a photo: it's published under our name.

**Seller** `data/sellers/<marketplace>/<seller-id>.yaml`: `name`, `marketplace_seller_id`,
`business_name`, `business_address` (as shown on the marketplace profile), `same_as` links to
the same business on other marketplaces.

**Marketplace** `data/marketplaces/<id>.yaml`: includes the rules for reading listing IDs from
URLs (`domains`, `listing_id.url_patterns`). Adding a marketplace needs no code change. If its
listing pages need reading in a particular way (or it has an official API), add an adapter: see
[scripts/lib/marketplaces/README.md](scripts/lib/marketplaces/README.md).

**Maintainers only:** `data/hazards.yaml`, `data/regulations.yaml`, `data/severities.yaml`,
`data/verification-levels.yaml`, `data/categories.yaml`, `data/responses/*.md` (right of reply) and
`data/corrections.yaml`.

Facts the site's pages share come from these files, not the page code: hazards' `found` and
`evidence_photos` build the tables in the "Check your product" guide and the evidence standard; a hazard's
`questions` (things people search for, with short answers) show on its page under "Common questions";
`regulations.yaml` holds the laws, standards and advice services (with helpline numbers) that
pages cite, each with a `checked` date shown as "last checked"; a marketplace's
`buyer_protection` is named in the "Own one?" guide and on its page, its `about` sentence is
shown under its name, and its `seller_id_hint` on the online form; its `notes` are for maintainers
and never shown. Category labels (site and GitHub form) come from `categories.yaml`. After checking a source,
update its `checked` date. (Limits the code enforces stay in code, and pages word them from
there: how long the API Worker keeps things in src/lib/retention.ts, photo limits in
src/lib/photo-limits.ts, how long a check stays current in src/lib/check-age.ts, and the licence
in src/lib/licence.ts.)

`draft: true` on a product, listing or report keeps it off the live site whatever its
verification. The dev server shows drafts.

## Updating a listing's status

Add an entry to the listing's `checks` (newest last):

```yaml
  - { date: 2026-12-20, status: removed }      # live | unavailable | removed
```

`removed` means the listing page is gone. "Currently unavailable" is `unavailable`, which
doesn't count as removed. Add an `archive_url` whenever you can.

## For maintainers

### Review checklist

The full guide, for the reviewer teams too, is [docs/reviewing.md](docs/reviewing.md).

- [ ] Each finding is plainly shown by its photos. If unsure, ask for another photo.
- [ ] Checks were unplugged; nothing dismantled beyond the plug and user covers.
- [ ] Language follows the style guide. Edit or ask the contributor to.
- [ ] Screenshots are redacted. Photos passed `validate` (no metadata).
- [ ] Listing/product/seller are right; search for an existing product before accepting a new one.
- [ ] Set `verification`:
  - `reviewed`: evidence checked.
  - `corroborated`: two or more independent buyers reported it. Add a `verification_note`.
  - `official`: recall, Trading Standards action, or removal citing safety. Add a `verification_note` with the source.

  Quickest: comment on the pull request. `/verify` sets `reviewed`; `/verify corroborated <note>` or
  `/verify official <source>` sets the level and the note. It commits to the pull request's branch,
  CI re-checks it, and you merge. It works for anyone with write access. Reviewers can't push to
  website submission branches themselves: suggest any other edit in your review (or ask a maintainer).
  On a branch in this repository with full-size photos, `/verify` also slims it before merge: the
  full photos go to R2, and the branch is replaced by one commit on top of `main` with previews,
  which needs approving again. After any later push, comment `/verify` again.
  On a **fork**, approve the latest commit first, then comment `/verify`. It opens a replacement
  pull request from the commit you approved (branch `verified/<N>`, full photos slimmed, the level
  set, the contributor credited) and closes the fork's with a link. Approve the replacement too,
  checking its diff is the original's with previews in place of photos. If `main` has changed a
  file the pull request touches, it asks the contributor to update their branch first.
  `/verify pending` does nothing on a fork.

### Merging duplicate products

Set `merged_into: <surviving-slug>` on the duplicate and point its listings at the surviving
product. The old page becomes a redirect.

### Right of reply and corrections

Publish responses unedited as `data/responses/<YYYY-MM-DD-who>.md`, with `about:` listing the
products, listings, sellers or marketplaces concerned. Set `verified_sender: true` only when you
have confirmed who sent it. Log every factual correction in `data/corrections.yaml`.

Not legal advice: before naming small sellers at scale, consider a one-off check with a media
lawyer.

## Branches and pull requests

`main` is protected. Every change arrives as a pull request, and before it can be merged:
- the required checks must pass: **Validate data**, **Test and build**, **Pull request scope** and **Review rules** (who must approve; below);
- **CodeQL** must find no new high or critical security alert, and no error;
- **every commit must be signed** (below).

Maintainers' own pull requests need no approval; others need their code owners' ("Review rules", below). Force pushes and deleting `main` are blocked. These rules are defined in [`infra/`](infra/README.md), not in the repository settings.

**Signed commits.** Every commit in a pull request must show as *Verified* on GitHub, or the merge queue won't take it.
- **Commits made on GitHub's website** (the web editor, or "Commit changes" on a file) are signed automatically.
- **From your own computer:** sign with an SSH key. Add it on GitHub as a **signing key** (Settings → SSH and GPG keys → New SSH key → Key type: Signing Key), then:

  ```sh
  git config --global gpg.format ssh
  git config --global user.signingkey ~/.ssh/id_ed25519.pub
  git config --global commit.gpgsign true
  ```

  Your commit email must be one on your GitHub account (your `…@users.noreply.github.com` address works). In the dev container, the key comes from your computer's SSH agent.
- **Website submissions, listing checks, photo moves and `/verify`** are committed by the submission App through GitHub's API, and GitHub signs them. A submitter is credited with a `Co-authored-by` line.
- **From a fork, your commits needn't be signed:** they never reach `main`. When a reviewer accepts your pull request, `/verify` replaces it with one the App commits (signed by GitHub), crediting you as a co-author, and closes yours with a link to it.
- **Forgot to sign?** `git rebase -S main` re-signs your branch's commits; then force-push the branch.

Pull requests are merged through a **merge queue**, always as merge commits (no squash or rebase,
so branches built on each other keep working). "Merge when ready" adds a pull request to the
queue; GitHub then tests it combined with `main` and anything queued ahead of it, and merges it
only if that passes. Nobody has to bring their branch up to date first, and two pull requests that
each pass alone but break together never reach `main`.

- **Evidence and code go in separate pull requests.** A pull request either changes evidence data
  (`data/reports`, `data/listings`, `data/products`, `data/sellers`, `data/corrections.yaml`) or
  everything else: the site, the API Worker, tooling, and the hazard, marketplace and regulation
  lists the code depends on. The *Pull request scope* check fails if one mixes the two.
- **Branch names** start with one of `feature/`, `fix/`, `docs/`, `data/`, `infra/`, `ci/` or
  `chore/`, then a short lowercase name: `fix/lamp-dates`. GitHub refuses to create a branch with
  any other name (the list is `branch_prefixes` in `infra/envs/`). GitHub's *Revert* button picks
  its own name, so revert with `git revert -m 1 <merge>` on a `fix/` branch instead.
- **`submission/*` branches are the website's.** Only the submission App can create them (and
  `checks/*` and `photos/*`, below), and they may only change evidence data.
- **Open pull requests against `main`.** CodeQL only scans pull requests aimed at `main`.
  - **The problem:** a pull request opened against another branch has no scan. When GitHub later switches it to `main`, it waits for a scan that never starts.
  - **If that happens:** push a new commit to it (an empty one will do) and the scan starts.
  - **Work that builds on unmerged work:** open its pull request once the earlier one has merged.
- **Automatic changes:** the daily listing checks (`checks/*` branches) and the photo moves
  (`photos/*`) arrive as pull requests from the submission App, which merge themselves through the
  merge queue once CI passes. The *Pull request scope* check keeps every pull request the App opens
  to evidence data, whatever its branch, and runs the checker from `main`, so a pull request can't
  change it to let itself through.
- **Who reviews:** `.github/CODEOWNERS` asks the `submission-reviewers` team to review evidence
  (`data/listings/`, `data/products/`, `data/reports/`, `data/sellers/`), the
  `response-reviewers` team to review sellers' responses and corrections (`data/responses/`,
  `data/corrections.yaml`), and the `maintainers` team everything else. Both teams are defined in `infra/`. Repository admins can bypass the rules only when merging a pull request, not
  by pushing directly.
- **Who must approve (the "Review rules" check):** posted by the review App, so neither a workflow
  nor the submission App can fake it (`worker/src/review-rules.ts`, [docs/apps/review-app.md](docs/apps/review-app.md)).
  - A maintainer's own pull requests (from a branch in this repository), and the submission App's
    listing checks that only update existing listings, pass without a review.
  - Everything else needs an approval of its latest commit from the code owners of every file it
    changes, or from a maintainer. That includes website submissions. Code is owned by the
    maintainers, so a reviewer team can only approve the data it owns.
  - Only maintainers (and the App, on its own branches) may push to `feature/`, `fix/` and the
    other people's branches, and to the App's `submission/`, `checks/` and `photos/` branches.
    Only Dependabot (and maintainers) may push to `dependabot/` branches. Anyone else with write
    access opens pull requests from a fork.
  - Only admins can run *Remove a photo*.
- **Repository and Cloudflare settings** are code in [`infra/`](infra/README.md). This covers rulesets, teams, environments, variables, DNS and the AI Gateway. Change them with a pull request, not in the dashboards: a weekly check reports anything changed by hand.

## Development

See the [README](README.md) for commands.

**Tests come with the change.** New features and bug fixes come with tests: unit tests in
[`tests/unit/`](tests/unit/), and end-to-end tests in [`tests/e2e/`](tests/e2e/) for what a reader
sees. A pull request that changes behaviour without a test says why in its description.

Before opening a pull request that changes code:

```sh
npm run check && npm test && npm run validate && npm run build
```
