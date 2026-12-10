---
name: review-report
description: Review an Unearthed report submission for quality before a human reviewer accepts it. Give it a report ID (2026-12-10-abcd), a pull request number (#119 or 119) or a branch (submission/2026-12-10-abcd). Reads the report, its listing, product and seller, looks at every photo, runs the checks, and writes up what's good, what's missing and what to ask the submitter. Advisory only; it never approves, comments, runs /verify or changes the branch.
argument-hint: <report id | PR number | branch>
allowed-tools: Bash(gh pr view:*), Bash(gh pr diff:*), Bash(gh pr list:*), Bash(git fetch:*), Bash(git worktree:*), Bash(git diff:*), Bash(git show:*), Bash(git log:*), Bash(npm run validate:*), Bash(npm run photos:fetch:*), Read, Grep, Glob
---

# Review a report

You are helping an Unearthed reviewer decide whether a report is a **quality submission**: one a
reviewer could `/verify` and approve as it is, or with small edits. Target: `$ARGUMENTS`.

**You advise; a person decides.** Never approve, request changes, comment on the pull request,
run `/verify`, push, or edit files in the submission. Don't call the product "safe", and don't
present your look at the photos as a privacy check or as identifying the product: the reviewer
looks at every photo themselves (docs/reviewing.md, step 4). Your job is to point them at what to
look at.

The standard you're checking against, in order of authority (read them; don't work from memory):

1. [docs/reviewing.md](../../../docs/reviewing.md): what a reviewer checks, and the "Never" list.
2. [CONTRIBUTING.md](../../../CONTRIBUTING.md): "Safety first", "Evidence standard" (including the
   table of photos each hazard needs), and "Style guide".
3. [data/hazards.yaml](../../../data/hazards.yaml): each hazard's `how_to_check`, and `check` for
   a passed check.
4. [src/lib/schema.ts](../../../src/lib/schema.ts): the report format.

## 1. Find the report

Work out what `$ARGUMENTS` is:

- **A report ID** (`YYYY-MM-DD-xxxx`): it's on the current checkout at
  `data/reports/<year>/<id>/report.md`. If it isn't, search open pull requests:
  `gh pr list --search "<id> in:title" --json number,headRefName,title`.
- **A pull request number**: `gh pr view <n> --json number,title,headRefName,headRepository,isCrossRepository,author,labels,body,files,state`.
- **A branch name**: `gh pr list --head <branch> --json number` to find its pull request, if any.

For a pull request or branch, check out the head in a **separate worktree**, so the user's
checkout isn't touched:

```sh
git fetch origin pull/<n>/head:review/pr-<n>      # or: git fetch origin <branch>:review/<branch>
git worktree add --detach /tmp/claude-review/<n> review/pr-<n>
```

Then read files from that worktree. A pull request can add several reports, and a new listing,
product or seller: review each report, and the files that come with it. Note anything in the diff
outside `data/` (it shouldn't be there: data and code go in separate pull requests).

Remove the worktree when you're done: `git worktree remove /tmp/claude-review/<n>`.

## 2. Gather everything

- `report.md`: front matter and the account below it.
- The listing (`data/listings/<marketplace>/<id>.yaml`), product (`data/products/<slug>.yaml`) and
  seller (`data/sellers/<marketplace>/<id>.yaml`), whether new in this pull request or already on
  `main`.
- Each hazard the report names, from `data/hazards.yaml`.
- Other products that might be the same one: grep `data/products/` for the model codes, brands,
  EANs and key words of the title. A duplicate product is a common mistake.
- Other reports of the same listing or product (`grep -rl "listing: <marketplace>/<id>" data/reports`):
  a second independent buyer is what `corroborated` means.
- The pull request's description and comments (`gh pr view <n> --comments`), for possible matches
  the bot listed and anything already asked.

**Photos.** Look at every one with the Read tool.

- In the report's `photos/` folder are either full photos or, when the entry has a `sha256`,
  small previews.
- For full size, run `DATA_DIR=<worktree>/data npm run photos:fetch` from the repository root; it
  downloads each `sha256` to `.photos/<sha256>.jpg`. Read those: small text (a rating label, a fuse
  rating, a meter reading) is often unreadable in a preview. If a download fails, say which, and
  review the preview.
- A `video` is a YouTube link: you can't watch it. Say the reviewer must watch all of it with the
  sound on.

## 3. Run the checks

From the worktree (or the repository root for a report on the current checkout):

```sh
DATA_DIR=<worktree>/data npm run validate
```

Report only the problems in the files this submission touches. Also look for anything `/verify`
would refuse (scripts/lib/verify-command.ts, `publishBlockers`): `draft: true`, a finding with no
photos, `TODO` or the scaffolder's example text, an empty account.

## 4. Judge it

Go through each of these, and for each say **OK**, **Needs work** or **Can't tell**, with the
evidence (file and line, or photo file name):

1. **Each finding is plainly shown by its photos.** For each finding: which photos does it link,
   and does each one actually show what the description says? Compare with the evidence
   standard's table of photos each hazard needs, and the hazard's `how_to_check`. Is anything in
   the table missing (e.g. the rating label, the plug opened, the meter with probes visible)? Is
   the hazard code the right one for what's described?
2. **Passed checks** (a "checked: no problems found" report): at least 3, each shown by a photo,
   no finding also listed as passed, and nothing in the words or captions that says or suggests
   *safe*, *certified* or *tested by Unearthed*.
3. **Always-needed photos:** the product as delivered, its rating label, a screenshot of the
   listing.
4. **Photo quality:** sharp, lit, upright, text readable, not edited or filtered (blurring
   personal details is fine). Captions say what each photo shows and match it. `kind` fits.
5. **Safety:** anything that suggests it was tested plugged in or switched on, or taken apart
   beyond the plug top and user covers. That can't be published.
6. **Things the reviewer must check for privacy.** Point to any photo with a label, screenshot,
   paperwork, a face, or the inside of a home in the background, so the reviewer looks closely at
   those. Don't say a photo is free of personal details.
7. **Words:** facts, not conclusions, as the style guide says. Flag the banned words (scam, fraud,
   criminal, illegal, fake, deliberate) and anything guessing at motive, saying a product "will"
   hurt someone, or paraphrasing a reply that should be quoted. Suggest a factual rewording.
8. **Listing, product and seller:** the listing URL and ID match; the product name is neutral; the
   category, model codes, brands and EAN agree with the photos and listing screenshot; a new
   product isn't a duplicate of one already recorded; the seller details agree with the listing
   screenshot. For a new product with several photos, is the `hero_photo` a good main photo?
9. **Who they told (`actions`):** dates plausible, organisation named, replies quoted word for
   word, `outcome` matches the quote; a screenshot linked if there is one.
10. **Purchase details:** order date not after `submitted:`, price plausible against the listing.
11. **Verification level:** what it should be: `reviewed`, or `corroborated` (another independent
    buyer's report of the same product), or `official` (only with a source).

## 5. Write it up

Reply in the conversation (don't write a file, and don't post anything) with:

```
## <report id>: <product name>  (<PR link, or "local">)

**Verdict:** Ready to verify | Ready after small edits | Needs more from the submitter | Not publishable
<one or two sentences why>

**Checks:** npm run validate — <passed | the problems, briefly>

| # | Check | Result | Notes |
|---|---|---|---|
| 1 | Findings shown by photos | OK / Needs work / Can't tell | … |
…

**Photos** (one line each): `<file>`: what it shows; whether it backs up its finding; anything to look at closely.

**Edits a reviewer could make** (small, factual): exact before → after.

**To ask the submitter** (only what's needed; plain, friendly, one question per line, ready to paste):
- …

**Suggested level:** `/verify` | `/verify corroborated <note>` | `/verify official <source>` | don't verify yet
```

Keep it short. Lead with what blocks publishing; skip checks with nothing to say beyond "OK".
Say plainly what you couldn't check (a video, a photo that wouldn't download, small text you
couldn't read), so the reviewer knows to look.
