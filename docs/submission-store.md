# Design: web submissions, limits and photos

Status: phases 1–3 done (#74–#79, #92, #101); phase 4 waits for the account move in [releases-and-environments.md](releases-and-environments.md). `/verify` has run on a web submission, PR 6 has slimmed a hand-made pull request (#88), and PR 7 has replaced a fork's pull request (#93 by #97). Since PR 8, the merge queue refuses anything `/verify` hasn't been through. Submissions can be tried end to end with the test shop (#82, #85; worker/README.md). CLAUDE.md's "Next" list points here.
The account is on Workers Paid ($5 a month), which includes Durable Objects.

## Target architecture

Where the plan ends up, after phase 4 (phase 5 is only possible, and not drawn). How things are today is in
[architecture.md](architecture.md); as each phase merges, its part of these diagrams moves there.

Green is new, amber changes, grey dashed goes. The PR numbers are the plan's, below.

```mermaid
flowchart LR
  reader(["Reader"])
  webc(["Contributor<br/>on the website"])
  handc(["Contributor<br/>by pull request"])
  reviewer(["Reviewer"])

  subgraph CF["Cloudflare"]
    cache["Edge cache, 30 s<br/>lists, one submission, status<br/>PR 1"]
    worker["API Worker<br/>reads never call GitHub · PR 1<br/>hourly job as a list of jobs · PR 9"]
    store[("SubmissionStore<br/>Durable Object, key-value<br/>records + limit counters<br/>PRs 11–13")]
    kv[("KV<br/>caches, github:pace, watches")]
    kvsub[("KV submission keys<br/>sub: active: user: open:<br/>counters · PR 14")]
    queue[["Queue"]]
    r2priv[("R2 private<br/>jobs, hidden photos")]
    r2pub[("R2 public<br/>full photo by SHA-256<br/>+ sha256-640.webp, -1600.webp<br/>+ sizes.json · PR 3")]
  end

  subgraph GH["GitHub"]
    prs["Pull requests<br/>+ merge queue"]
    verify["/verify: the one accept step<br/>slims hand-made PRs<br/>PRs 5–7"]
    rules["Review rules<br/>a replacement needs<br/>one approval, as any PR"]
    validate["Validate data<br/>every photo: sha256,<br/>preview-sized; no report<br/>pending · PR 8"]
    repo[("main<br/>previews only, 512px · PR 2")]
    photos["photos.yml<br/>makes the site's sizes<br/>starts a deploy · PR 3"]
    build["Site build<br/>downloads no photos · PR 4"]
    pages["GitHub Pages"]
  end

  reader --> cache --> worker
  reader -- "images" --> r2pub
  reader --> pages
  webc -- "submit" --> worker
  handc -- "full photos" --> prs
  reviewer -- "/verify" --> verify

  worker -- "reserve, transition, underCap" --> store
  worker --> kv
  worker -.-> kvsub
  worker --> queue --> worker
  worker --> r2priv
  worker -- "full photo at submit" --> r2pub
  worker -- "opens PRs" --> prs

  verify -- "full photos, sha256" --> r2pub
  verify -- "one signed commit<br/>or a replacement PR" --> prs
  prs --> rules
  prs --> validate
  prs -- "merge" --> repo
  repo --> photos -- "missing sizes" --> r2pub
  repo --> build -- "reads sizes.json only" --> r2pub
  build --> pages

  classDef new fill:#d4f4dd,stroke:#2e7d32,color:#000
  classDef changed fill:#fff1c9,stroke:#b8860b,color:#000
  classDef gone fill:#eee,stroke:#999,stroke-dasharray:5 5,color:#666
  class cache,store,verify new
  class worker,r2pub,validate,repo,photos,build,kv changed
  class kvsub gone
```

### A web submission, after phase 4

Compare with today's in [architecture.md](architecture.md#a-web-submission). Limits are checked
and counted in one step before anything is stored, and every state change goes through
`transition`, so the webhook and the hourly check can't both act.

```mermaid
sequenceDiagram
  autonumber
  actor C as Contributor
  participant W as API Worker
  participant S as SubmissionStore
  participant R2 as R2
  participant Q as Queue
  participant GH as GitHub (Submission App)
  participant RA as Review App

  C->>W: POST /api/submit
  W->>S: reserve(limits, record "queued")
  alt over a limit, or already submitted
    S-->>W: { ok: false, reason }
    W-->>C: refused, with the link to GitHub's form
  else
    S-->>W: { ok: true }
    W->>R2: full photos (public), job (private)
    W->>Q: send job
    Note over W,S: if R2 or the queue fails: release(id)
    W-->>C: queued, with a status link
  end
  Q->>W: one job at a time, paced
  W->>GH: branch, signed commit, pull request
  W->>S: transition(queued → open)
  RA->>W: webhook: merged or closed
  W->>GH: did it merge?
  W->>S: transition(open → merged or closed)
  alt returned a record
    W-->>C: optional email, branch deleted
  else null: the hourly check got there first
    Note over W: do nothing
  end
  Note over W,S: Public reads hit the edge cache, then the store. Never GitHub.
```

## Plan: phases and pull requests

Phase 0, then four phases of work, and a fifth that may never be needed. Each pull request is a code pull request to `main` on its own
(data and code never share one), leaves the site working, and updates the docs it affects
(worker/README.md, CONTRIBUTING.md, reviewing.md, the runbook) itself. Pull requests within a phase go in the order
given unless it says otherwise. Each pull request fills in its own row's **Done** column with its number,
and the status line at the top.

### Phase 0: ready

- PR 70 (tracing, metrics, health) merged. Its webhook notices merges straight away, which PR 1
  relies on.
- This document merged, and CLAUDE.md pointing to it.

### Phase 1: quick wins

Independent of each other and of everything later; either order.

| PR | What | Where | Done |
|---|---|---|---|
| 1 | **Reads stop calling GitHub.** Remove the GitHub refresh from `/api/submissions` and `/api/submissions/<id>`; give the one-submission page and `GET /api/status` a 30-second edge cache (rule 3) | worker/src/index.ts, tracking.ts | #74 |
| 2 | **Smaller previews for new photos:** 512px JPEG, quality 68 | scripts/lib/photo-store.ts, src/scripts/submit-online.ts | #75 |

### Phase 2: photos out of the site build

| PR | What | Where | Done |
|---|---|---|---|
| 3 | **The site's sizes made in R2.** After each merge, the *Move photos to R2* workflow makes any missing `<sha256>-<width>.webp`; run it once by hand for the photos already published. *Remove a photo* deletes them too. The site doesn't use them yet | .github/workflows/photos.yml, .github/workflows/remove-photo.yml, scripts/ | #76; first run made 13 photos' sizes |
| 4 | **The site uses them.** Image URLs point to R2; width and height come from the preview in git; the build no longer downloads photos (scripts/fetch-photos.ts leaves `build`); a photo not in `sizes.json` falls back to the preview, and photos.yml starts a deploy after making new sizes | src/lib/images.ts, package.json, .github/workflows/photos.yml | #77. Live builds only read `sizes.json` from #84: until then Cloudflare's Bot Fight Mode challenged GitHub's runners, and every photo quietly fell back to its preview. The build now warns when it can't read the list |

Done when a build downloads no photos.

### Phase 3: `/verify` as the one accept step

| PR | What | Where | Done |
|---|---|---|---|
| 5 | **Slimming code, shared.** Move the upload, preview and `sha256:` work out of sync-photos.ts into a library both workflows use. No change in behaviour | scripts/lib/ | #78 (scripts/lib/slim-photos.ts) |
| 6 | **`/verify` slims branches in this repository.** Three jobs (prepare with no secrets; upload with R2 only; commit with the App only, and no npm packages); one GitHub-signed commit on top of `main`, built on a `verified/slim-<N>` branch; force update of the branch; the `verified` label. After a later push, `/verify` is commented again: no `pull_request_target` workflow (GitHub blocks it by default on public repositories, and PR 8 makes the merge queue refuse an unslimmed photo anyway). Everything is read by commit SHA, never by branch name. Refuses if `main` changed a file the pull request touches (as PR 7 does for forks). Brings forward PR 7's `verified` branch prefix | .github/workflows/verify.yml, slim.yml, scripts/verify-slim.ts, verify-commit.ts, scripts/lib/verify-*.ts, infra/github.tf | #79 |
| 7 | **`/verify` on forks: the replacement pull request.** Only at the commit the reviewer approved, and only if `main` hasn't changed the files it touches (see "Security review of this plan"). `verified/<N>` branch, the original closed with a link, the contributor credited, no auto-merge. The replacement needs one approval, like any pull request ("Review rules" doesn't change). (`verified` joined the App's branch prefixes in PR 6, so only maintainers and the App can push to those branches.) The photos of a `verified` pull request (either kind) that closes without merging are deleted from R2 a week later, as a rejected web submission's are | scripts/verify-slim.ts, verify-commit.ts, scripts/lib/verify-*.ts, .github/workflows/slim.yml, worker/src/cleanup.ts, review-rules.ts | #92. Photos are kept while an open `verified` pull request lists them, so a replacement closed and made again within the week keeps its photos; a closed replacement's `verified/<N>` branch stays, and the next `/verify` on #N reuses it |
| 8 | **Every photo needs a `sha256` and must be preview-sized, and no report may be `pending`.** Rules in the data validation, which is already the required "Validate data" check, so no infra change. They apply only in the merge queue and on `main`, and only to `data/`. With the second rule, every report goes through `/verify` before it merges, whatever its photos: a web submission's are already previews, so the first rule alone wouldn't stop it merging unverified (added 2026-12-09). Everything on `main` passes today (13 of 13 photos have a hash; the largest edge is 640px; no report is `pending`) | scripts/lib/validate-data.ts, .github/workflows/ci.yml | #101: `npm run validate -- --verified`, which CI passes on every event but `pull_request`. A preview over 640px, a warning before, fails with it. Post-merge photo moves (photos.yml) now have nothing to move; that part can go once this has run for a while |

PRs 6 and 7 must follow "Security review of this plan" at the end of this document; it is why
they pin a commit and refuse a stale fork. PR 8 goes last: before PRs 6 and 7, hand-made pull
requests would have no way through the merge queue. Done when a hand-made pull request with full
photos merges with previews only, through `/verify`.

### Phase 4: the submission store

After the account move (decided 2026-12-10; phase 6 of [releases-and-environments.md](releases-and-environments.md)), so its data is made in the new account and needn't be moved.

| PR | What | Where | Done |
|---|---|---|---|
| 9 | **The hourly job as a list of jobs,** each failing on its own | worker/src/index.ts | |
| 10 | **`transition` on KV.** Every state change behind it, on today's KV records. No data moves | worker/src/tracking.ts, jobs.ts, cleanup.ts, review-rules.ts | |
| 11 | **The object, empty.** `SubmissionStore`, its binding and migration. Nothing calls it | worker/src/, worker/wrangler.jsonc | |
| 12 | **Counters into it.** `reserve` and `release` for submit; `underCap` for email, AI and contact replies | worker/src/capacity.ts, email.ts, ai.ts, contact.ts | |
| 13 | **Records into it.** Write to both KV and the object, read from the object; a one-off script copies open and recent records from KV | worker/src/tracking.ts, scripts/ | |
| 14 | **KV's submission keys removed,** a week or two after PR 13: `active:`, `user:`, `open:`, `photos:`, `cleanup:`, `compact()`, `listRecords` | worker/src/tracking.ts | |

Done when no submission state or limit is in KV.

### Phase 5 (possible): replacements without a second approval

Only if approving replacements becomes a real load for reviewers. Until then a replacement takes
one approval, which costs a click and needs no new trust rule.

| PR | What | Where | Done |
|---|---|---|---|
| 15 | **"Review rules" accepts a replacement** without a second approval, under the five conditions in "Phase 5: the conditions" below, with a test for each failing alone | worker/src/review-rules.ts | |

### Details decided for each pull request

So each pull request can be done without stopping to ask.

- **PR 1, cache times:** 30 seconds for the one-submission page and `GET /api/status`, the same
  as the list. A submitter may see "queued" for up to 30 seconds after it changes.
- **PR 2:** the photo move treats anything up to 1.25 × the preview edge as already a preview, so
  at 512px the old 640px previews still count (640 = 512 × 1.25) and aren't processed again.
- **PR 3, the sizes:** WebP at quality 78 (today's `getImage` setting in src/lib/images.ts), at
  640px and 1600px, in the public bucket with the same cache headers as the full photo
  (`PHOTO_CACHE`). The workflow keeps `sizes.json` in the public bucket: the hashes whose sizes
  are all made. It's served with `Cache-Control: no-cache`, not `PHOTO_CACHE`, or a build could
  read a day-old list. photos.yml and remove-photo.yml both change it; they already share the
  `photos` concurrency group, which must stay. *Remove a photo* (remove-photo.yml) deletes `<sha256>-640.webp` and
  `<sha256>-1600.webp` as well, clears their cache, and takes the hash out of `sizes.json`.
- **PR 4, which sizes exist:** the build reads `sizes.json` once from `PHOTOS_URL`. A photo not in
  it, or no file at all (tests, no network), uses the preview from git, as builds do now without
  the full photo.
- **PR 6, the trail:** `/verify` adds the label `verified` to the pull request. A later push isn't
  slimmed on its own: the reviewer comments `/verify` again. (The first draft re-slimmed on
  `pull_request_target`; dropped in review, since GitHub blocks that trigger by default on public
  repositories, the label gating it can be set by anyone with write access, and PR 8 makes the
  merge queue refuse an unslimmed photo anyway.) The bot's reply to `/verify` ends with a hidden marker:
  `<!-- unearthed:verified pr=<N> sha=<head commit verified> by=<login> -->`.
- **PRs 6 and 7, which commit is slimmed:** the head SHA is read once, at the start, and every
  file is read by that SHA (`contents?ref=<sha>`, which also works for a fork's commits), never
  by branch name. On a fork, that SHA must be the `commit_id` of the commenter's latest APPROVED
  review on #N, so the reviewer approves #N, then comments `/verify`; if the head has moved since
  the approval, the bot refuses and asks them to approve the latest commit. Job 2 reads #N's head
  again just before it commits and before it closes #N, and stops if it has changed.
- **PRs 6 and 7, what is stored and what is refused** (found testing a fork made only on GitHub's
  website, #93): each full photo is normalised before it's hashed and stored, as
  `npm run images:normalise` would (upright, at most 2000px, JPEG, all metadata removed, GPS
  included), since a contributor using only the website can't run it and `/verify` doesn't wait
  for "Validate data". `/verify` refuses, saying why: a file name with a space or a hidden
  character (the website can leave a U+200E in a typed name, and `report.md` plus one isn't a
  report); a photo a report lists that isn't there, or one it adds that its report doesn't list; a
  photo left in the commit with metadata. A full-size photo that isn't a JPEG is stored as one and
  renamed `<name>.jpg` in the report (refused only if that name is taken).
- **PR 7, a fork's report folders** (decided 2026-12-10, after #93): every folder whose report.md
  a fork adds is renamed to `data/reports/<year>/<date>-<4 random letters or digits>`, free on
  `main`; `date` is the day (UK time) the pull request was opened, not anything the contributor
  typed. `submitted:` is set to it, and `submitted_by:` to `"@<author>"` unless it's `anonymous`.
  References to the old name in the pull request's files (a product's `hero_photo`) follow. The
  replacement's title is `Report <name>: <product> (from @<author>)`. Reports a fork changes that
  are already on `main` keep their names.
- **PR 7, the replacement:** its description carries the same marker. The commit credits the
  contributor as `Co-authored-by: <login> <<id>+<login>@users.noreply.github.com>`, the form web
  submissions use (worker/src/jobs.ts). The original is closed with a comment linking the
  replacement. Auto-merge is never turned on for it (so not through `proposeChanges` in
  worker/src/github.ts, which turns it on). A reviewer approves it, as any pull request, checking
  that its diff is #N's with previews in place of photos, then adds it to the merge queue. Before building
  it, the bot compares #N's merge base with current `main`; if `main` has changed any file #N
  touches, it refuses and asks the contributor to update their branch, and the reviewer approves
  and verifies again. `/verify pending` on a fork is refused: a replacement is for an accepted
  report.
- **PR 7, a replacement that goes stale** (a conflict with `main`, or a fix needed): a maintainer
  may push to `verified/<N>`, and the push needs approving like any other. For anything bigger,
  close the replacement; the contributor updates #N, a reviewer reopens it, approves and
  comments `/verify` again.
- **PR 7, photos of a pull request that doesn't merge:** when a pull request carrying the
  `verified` label, or on a `verified/` branch, closes without merging, the review App's webhook
  schedules its photos for deletion a week later, as cleanup.ts does for a rejected web
  submission, unless another report or submission uses the same hash.
- **PR 8, where the rule applies:** in `merge_group` runs and pushes to `main`, and only to
  `data/` (the test fixtures in tests/fixtures/ have no hashes). On a pull request the check stays
  green, so a contributor waiting for review doesn't see a failure; the merge queue is what
  refuses. A hash alone isn't enough, since anyone can type one next to a full photo, so the rule
  also fails a photo whose longest edge is over 1.25 × the preview edge (the test sync-photos.ts
  uses for "already small"). The second rule fails any report whose `verification` is `pending`:
  `/verify` (or `/verify <level>`) is what sets it, so it's the one accept step for every report,
  not only for those with photos to slim.
- **PR 11, names:** binding `SUBMISSION_STORE`, class `SubmissionStore`, instance `main`,
  migration tag `v1` with `new_sqlite_classes` (key-value API only), location hint `weur`.
  Tests use an in-memory fake of its storage, like the `memoryKv` helper in tests/unit/helpers.ts:
  the unit tests don't run real Workers.
- **PR 13, the copy:** run after the dual write is live, and write a record only if the object
  doesn't have it yet, so it never overwrites a newer one.
- **PR 12, counters start at zero:** the day it ships, a person's earlier submissions that day
  aren't counted, so they could send up to two days' limit once. Accepted.
- **PRs 11–13, maintainers' access:** Durable Object storage can't be read or changed with
  `wrangler` as KV can. The object gets `inspect(id)`, `fail(id)` (for a stuck record) and
  `forget(userId)` (deletes a person's records and `user:` keys, for a deletion request), reached
  only through a maintainer-only Worker route.
- **PRs 12 and 13, keeping to the privacy page:** it says records are kept a year after the pull
  request finishes and the limit counts for two days (src/pages/about/privacy.astro). Counters
  get `expiresAt` two days on; `sweep` keeps the year. If the page names where things are kept,
  update it in the same pull request.

### Later, only if volume calls for it

Review before the pull request, and an archive for old previews (see "Scale"); issues instead of
pull requests for new evidence (see "Open questions").

## Why change

The Worker keeps three kinds of thing in Workers KV, and KV suits only one of them:

| What | Example keys | Fits KV? |
|---|---|---|
| Caches, rebuilt now and then | product index, embeddings, health times | yes |
| Submission records, and lists of them | `sub:`, `active:`, `user:`, `open:`, `photos:`, `cleanup:` | badly |
| Counters with a limit | `submit:<user>:<day>`, `global:<hour>`, `email-sent:`, `ai:calls:`, `contact-reply:` | no |

The problems come from two things KV doesn't do:

- **"Change it only if it's still X."** Every write is a read, then a change, then a write, and
  a read can be up to a minute out of date. A submission's state is changed in five places (the
  queue consumer in jobs.ts, `settle` from the hourly check and from the review App's webhook,
  the reopen webhook, and cleanup.ts), and each guards against the others by reading first. Two
  of them can still both act, as the webhook and the hourly check could when both saw the same
  pull request finish. Counters have the same gap: the limit check and the count are separate
  steps.
- **Lists with values.** A KV list returns only keys and their metadata, so each record is copied
  into the metadata of up to four keys, trimmed by `compact()` to fit the 1024-byte limit. Lists
  can lag by up to a minute.

Most of the complexity in tracking.ts comes from working around these.

## The design: one Durable Object, used as a key-value store

A Durable Object is a single instance with its own storage. Its code runs for one request at a
time, like a single-threaded actor: while one request reads and changes storage, no other can
start in between, which is what makes "check the limit, then add one" safe without locks. Each
request takes well under a millisecond inside it (storage is local and cached), and one object
can take about 1,000 requests a second; we'll send it well under one a second. Its storage has a
key-value API (`get`, `put`, `delete`, `list({ prefix })`, `transaction()`) in which every read
sees the latest write. No SQL is used.

One object, `SubmissionStore` (the instance named `main`), holds:

| Key | Value |
|---|---|
| `sub:<id>` | the submission record, as today, plus its photo hashes and cleanup schedule |
| `active:<id>` | `true` while it's queued, waiting, failed or open |
| `user:<githubId>:<id>` | `true` |
| `open:<githubId>:<listing>` | the submission's ID, while it's in progress |
| `count:<name>` | `{ n, expiresAt }`: `submit:<user>:<day>`, `global:<hour>`, `email-sent:<day>`, `ai:calls:<day>`, `contact-reply:<hmac>` |

The record and index keys are named as they are today. Lists read the index keys, then fetch the records in one
`get([...])`, so no metadata copies and no `compact()`. One object is plenty. It's created with a
location hint for western Europe, near the people using it. If it ever weren't enough, the split
is one object per GitHub account (records and daily limits) plus a small global one (the hourly
ceiling); nothing else in this design would change.

What stays where it is:

| What | Where |
|---|---|
| The GitHub write budget (`github:pace`) | KV: only one queue consumer changes it, so there's no race |
| Caches: product index, embeddings, health times | KV |
| Per-IP limits per minute | Rate Limiting bindings |
| Counts for stats | Analytics Engine |
| Photos and saved jobs | R2 |

### Its methods

The Worker calls the object through RPC. Every method runs to completion before the next
request starts, so each is atomic (as long as it keeps rule 6).

```ts
reserve(r: { id; userId; listing; day; hour; dailyLimit; hourlyLimit; record }): { ok: true } | { ok: false; reason: 'account-limit' | 'busy' | 'already-submitted' }
release(id): void                     // reserve, then the submission failed before it was queued
transition(id, from: State[], to: State, set?: Partial<SubmissionRecord>): SubmissionRecord | null
get(id): SubmissionRecord | null
active(): SubmissionRecord[]
mine(userId): SubmissionRecord[]
underCap(name, cap, ttlSeconds): boolean   // add one if under the cap: email, AI, contact replies
sweep(now): { removed: number }       // see "Keeping data no longer than we say"
inspect(id), fail(id), forget(userId)  // maintainers only, through the Worker: see below
```

The object has no outside access of its own: `wrangler` can't read or change its storage as it
can KV's. So the last three are how a maintainer looks at a record, marks a stuck one `failed`,
or deletes everything about one person when they ask. The Worker exposes them only on a
maintainer-only route.

## Rules

### 1. State changes in one place

`transition` is the only way to change a submission's state. It changes the record only if its
state is one of `from`, and returns null otherwise, which means someone else got there first.
The caller then does nothing: no log, no email, no branch delete.

| From | To | Who |
|---|---|---|
| queued, waiting | open | queue consumer, pull request opened |
| queued, waiting | waiting | queue consumer, GitHub said wait |
| queued, waiting | failed | queue consumer, gave up |
| open | merged, closed | `settle`: webhook or hourly check, whichever is first |
| closed | open | reopen webhook, or cleanup noticing a reopen |
| closed | merged | cleanup noticing a merge after a close |

Side effects (the `submission.state` log, `notifySubmitter`, the cleanup schedule, branch
deletes) run only when `transition` returns a record.

### 2. Limits are reserved before any work

Submitting calls `reserve` before storing photos or queueing anything. In one step it checks the
account's day count, the hourly ceiling and `open:<user>:<listing>`; if all pass, it adds one to
both counts and saves the record as `queued`. If any check fails, nothing changes and the person
is told why, as now. If a later step fails (R2 or the queue), `release` marks the record
`failed` and takes one off both counts.

`reserve` is the exact check. The public `GET /api/status` (is online submission open?) is
only a hint for the form, so it keeps a short cache and doesn't reach the object on every call
(rule 3).

### 3. Public reads don't reach the object, or GitHub

The object is for writes and for signed-in people's own pages. Anything public is cached at the
edge first (the Cache API), as `/api/submissions` already is for 30 seconds. With that in front,
the object sees about one public request per data centre per cache period, whatever the traffic.

Public reads never call GitHub. Today they do: on a cache miss, `/api/submissions` refreshes up
to 10 open pull requests from GitHub before answering, and `/api/submissions/<id>` isn't cached
and refreshes its pull request on each view (at most once a minute per submission). Heavy reading
would then spend the App's GitHub API budget, which opening pull requests and the listing checks
also use. That refresh was how merges were noticed; now the review App's webhook settles them at
once and the hourly check is the backstop, so a read shows what's stored. The one-submission page
is cached for a short time too, like the list.

The check at submit time (`inProgressFor`, is your last submission for this listing still open?)
may still ask GitHub: it runs for signed-in people sending something, not for readers.

KV isn't used as a read cache in front of the object: that would be two copies of every record,
one up to a minute behind. If one busy list ever needs it, the object can write a snapshot of the
public list to a single KV key each time a submission changes (one writer, so never wrong, only
a few seconds behind).

### 4. If the object can't be reached

- **Submit:** refuse with the usual message and the link to GitHub's form. Never let a
  submission through uncounted.
- **AI and email caps:** count as "cap reached", so no suggestion and no email. AI must fail
  quietly anyway (CLAUDE.md).
- **Status pages and lists:** an error, as when KV fails today.
- **Hourly job:** each step fails on its own (see below) and shows as late in health.

### 5. Keeping data no longer than we say

KV deleted records itself (TTL). Durable Object storage doesn't, so the hourly job calls
`sweep`, which deletes:

- finished submissions a year after they finished (the privacy page promises this), with their
  `user:` keys;
- counters past `expiresAt`;
- the `active:` key of failed submissions not updated for 30 days (KV did this with a 30-day TTL
  on `active:`); the record keeps its `failed` state.

It also marks `failed` any record still `queued` an hour after `reserve` with no job saved in R2.
That's a submission whose Worker stopped between `reserve` and `release`; without this it would
hold the person's count and `open:<user>:<listing>`, so they couldn't send that listing again.

### 6. No slow work inside the object

The object only reads and changes its own storage. It never calls GitHub, R2, email, AI or
anything else over the network: the Worker does that before or after calling it. A request
waiting on the network inside the object would hold up every request behind it, and could let
another request in part-way, which breaks the "each method is atomic" promise.

So, for example, `settle` asks GitHub whether the pull request merged, then calls `transition`;
and only if that returns a record does the Worker send the email and delete the branch.

The calls a person waits on are few: `reserve` when they submit (it has to be: they need a yes or
no, and photos mustn't be stored first) and their own list of submissions. Everything else
already runs in the background: the queue consumer, the webhooks and the hourly job. So no queue
is needed in front of the object. In CQRS terms the object is the command side; the edge cache,
and the KV snapshot if it's ever needed (rule 3), are the read side.

## The hourly job

Separate from storage, but in the same piece of work: `scheduled` in index.ts becomes a list of
jobs. Each runs in its own `try`, logs its own failure and reports to `recordRuns` only if it
ran. Today, one step that throws stops the rest, health recording included.

## Photos

### What stays as it is

- **A pull request by hand still works without the site or the Worker.** Photos go in
  `photos/` full size (after `npm run images:normalise`, at most 1 MB, no metadata), as
  CONTRIBUTING.md says. What changes is when they're slimmed: at `/verify`, before merge,
  instead of after it (phase 3, below).
- **Web submissions** already arrive slimmed: the full photo goes to R2 at submit, and only the
  preview and hash go in git.
- **The full photo is the evidence.** It's kept as normalised, and never compressed further.
- **The preview stays in git**, as a public record of every photo that anyone can see in the
  repository, without R2 or the site.

### Photos out of the site build (phase 2)

Today every build downloads every full photo (scripts/fetch-photos.ts) and makes the site's
sizes with `getImage`. Build time and the site's size grow with every photo, and a GitHub Pages
site can be at most 1 GB.

Instead, the site's sizes are made **once, when a photo is accepted**, and stored in R2 next to
the full photo:

- `<sha256>.jpg`: the full photo (as now);
- `<sha256>-<width>.webp`: each size the site uses (`SIZES` in src/lib/images.ts: 640px for
  cards and 1600px for the product page).

The *Move photos to R2* workflow already runs after every merge that touches reports, and has
sharp. It makes any missing sizes for every photo in the data, web submissions included. The
Worker can't run sharp, so it doesn't make them.

The site then links to `PHOTOS_URL/<sha256>-<width>.webp` instead of building images. It gets
each photo's width and height, for layout, from the preview in git (same shape), so the build
downloads nothing. The deploy after a merge can run before the sizes are made, so the build
reads `sizes.json` (the hashes whose sizes are made) and uses the preview from git for any
others; the workflow starts
another deploy whenever it made new sizes, so the fallback lasts minutes.

Cloudflare's image resizing at the edge would also work, with nothing stored. It's charged by
the number of different images made beyond a free allowance, and adds a service. Making the
sizes once fits the "tidy up when accepted" step we already have.

### Smaller previews (PR 2)

Previews are now 640px JPEG at quality 72, 36 KB on average in git. Made again from our own full
photos with sharp (the table), they're smaller; the web form's browser encoder makes larger files,
which is why git's average is higher:

| Preview | Average |
|---|---|
| 640px JPEG, quality 72 (today) | 29 KB |
| 512px JPEG, quality 68 | 19 KB |
| 480px JPEG, quality 65 | 16 KB |
| 640px WebP, quality 60 | 19 KB |
| 480px AVIF, quality 45 | 9 KB |
| The full photo, for comparison | 298 KB |

Proposed: **512px JPEG, quality 68**, about a third smaller. JPEG because it's the format
anyone can open, now and later, and GitHub shows it in every view; that matters more for a
public record than the last few KB. The size is set in one place (`PREVIEW` in
scripts/lib/photo-store.ts), and the web form's copy (`PREVIEW_EDGE` and `PREVIEW_QUALITY` in
src/scripts/submit-online.ts) must match it.

Only new photos get the smaller preview. Re-encoding old ones would add a second copy of each
to git's history, so the repository would grow, not shrink.

### `/verify`: one accept step, and hand-made pull requests slimmed by it (phase 3)

Today a hand-made pull request's full photos are replaced by previews only after it merges (the
*Move photos to R2* workflow). The merge commit keeps the contributor's commits, so the full
photos stay in `main`'s history for good, and in every clone.

Instead, `/verify` becomes **the one accept step for every submission**, whichever way it came
in. A reviewer comments it once they're happy, as now. What it does depends on the pull request:

- **A web submission's pull request:** already slim (full photos in R2, previews in git). It
  sets the verification level, as now. Web submissions don't change.
- **A hand-made pull request:** it also slims it before it merges, below.
- **Later, for both:** if full photos are kept private until accepted (see "Open questions"),
  this is where they're made public.

Web submissions stay as they are on purpose: a rejected web submission's photos are deleted from
R2 a week after it closes (cleanup.ts). Putting them in the pull request instead would leave them
on GitHub for good.

For a hand-made pull request, `/verify`:

1. Fixes the commit it works on: the head SHA, and on a fork the commit the reviewer approved
   (see "Security review of this plan"). Reads the pull request's report.md and photos at that
   SHA.
2. Uploads each full photo to R2 by SHA-256, makes its preview, and sets `sha256:` in
   report.md (the work scripts/sync-photos.ts does today).
3. Builds **one new commit on top of current `main`** with the pull request's changes,
   previews only. The commit is made through GitHub's API, as web submissions' are, so it's
   signed by GitHub, with the contributor as `Co-authored-by`. It also sets the verification
   level, as `/verify` does now.
4. Puts the commit where the branch allows:
   - **A branch in this repository** (maintainers, the App): the branch is moved to the new
     commit (a force update). The pull request carries on. Approvals of earlier commits don't
     count ("Review rules" counts only approvals of the head commit), so the slimmed commit is
     approved as any other; a maintainer's own pull request passes as it does today. Don't
     loosen that rule for `verified` pull requests: it is what stops a later push inheriting an
     old approval.
   - **A fork** (most contributors): the bot can't push to it (verify-pr.ts already refuses
     forks for this reason). If `main` has changed any file the pull request touches since it
     branched, it stops and asks the contributor to update their branch. Otherwise it puts the
     commit on its own branch, opens a replacement pull
     request that @-mentions the contributor and links the original, and closes the original
     with "Moved to #N". The replacement looks like a web submission's pull request: opened by
     the App, the contributor credited. It's on a branch named `verified/<original number>`, and
     its description records the commit of the original that was verified.
5. Comments with what it changed (N photos replaced by previews) and links to the full
   photos.

```mermaid
sequenceDiagram
  autonumber
  actor R as Reviewer
  participant PR as Pull request #N
  participant A as verify.yml: job 1 (no secrets)
  participant B as verify.yml: job 2 (R2 + App secrets)
  participant R2 as R2 public

  R->>PR: approve (fork), then comment /verify
  PR->>A: write access checked first
  A->>A: fix the SHA: the head, and on a fork<br/>the reviewer's approved commit_id.<br/>Fork: refuse if main changed its files
  A->>A: read report.md and photos at that SHA,<br/>check images, make previews and hashes
  A->>B: bytes only, no PR code
  B->>R2: full photos by SHA-256
  B->>B: head still that SHA? else stop
  B->>B: one GitHub-signed commit on current main,<br/>previews only, contributor as Co-authored-by
  alt branch in this repository
    B->>PR: force-update the branch, label "verified"
    Note over PR: after a later push, /verify again;<br/>each new commit needs approving
  else fork
    B->>PR: open replacement on verified/N, credit the contributor, no auto-merge
    B->>PR: close #N: "Moved to #M"
    R->>PR: approve the replacement (one approval, as any PR)
  end
  PR->>PR: merge queue, "Validate data" requires sha256 (PR 8)
```

Then the pull request merges through the merge queue as a normal merge commit. The merge method
doesn't change.

Then a clone of the repository has only previews for these submissions: the original commits
aren't reachable from any branch (merged branches are deleted, and forks' branches live in the
fork). GitHub still shows the old commits in the pull request's history, so this keeps the
repository small; it doesn't delete a photo from GitHub (that still needs GitHub Support).

Also:

- **Contributors no longer need to sign commits.** `main` requires signed commits; today a
  hand-made pull request's commits must be signed with the contributor's own key. The bot's
  commit is signed by GitHub.
- **A replacement pull request needs one approval,** as any pull request does. "Review rules"
  doesn't change. The reviewer checks its diff is #N's, with previews in place of photos, and
  that it reverts nothing on `main`. Phase 5 could let it through without that approval, if
  reviewers ever find it a burden.
- **Photos of a pull request that doesn't merge** are deleted from R2 a week after it closes, as
  a rejected web submission's are (PR 7). Without that, `/verify` would leave them public for
  good, since it uploads before merge.
- **Pushes after `/verify`.** If someone pushes again to a branch in this repository, the
  reviewer comments `/verify` again, which slims any new full photo; the new commit needs
  approving like any other. Until PR 8, a push that isn't verified again could merge a full photo,
  which the post-merge photo move then slims as today. A fork's pull request is
  closed by then; a push to it after `/verify` but before it's closed stops job 2.
- **The workflow handles strangers' images with secrets nearby.** verify.yml runs on comments
  from anyone and checks write access before any job that uses secrets. The slimming is split in
  jobs: one with no secrets reads and checks the images and makes previews and hashes; then
  (as built in PR 6, .github/workflows/slim.yml) one with only the R2 token uploads those bytes,
  and one with only the App's key, which installs nothing from npm, makes the commit. None runs
  code from the pull request. "Job 2" below means those last two.
- **PR 8 makes it the only way in.** The required "Validate data" check fails if any photo has
  no `sha256`, or any report is still `pending`, so a pull request merged without `/verify` (the
  bot down, a mistake) can't bring a full photo or an unreviewed report in; it waits until
  `/verify` works again. The post-merge photo move then has
  nothing to move; that part of photos.yml can go once this has run for a while (the workflow
  stays, for the site's sizes).
- **Photos already in history stay.** Removing them would mean rewriting `main`.

## Phase 5: the conditions

If phase 5 is ever done (PR 15), a replacement passes "Review rules" without a second approval.
The Worker uses the marker only to know where to look. It then checks the conditions below
using GitHub's own records (reviews and their `commit_id`, who closed #N, the compare API),
never the marker's word or commit dates. Each condition has its own failing test.

GitHub's own approval rules are off on `main`; "Review rules" (worker/src/review-rules.ts) is
the gate, and it already lets one kind of App pull request through (the daily listing checks on
`checks/`). A replacement would be a second kind. It passes only if all of these hold:

1. it's from the submission App, on a `verified/<N>` branch, and every commit on it is the
   App's (only maintainers and the App can push to the App's branches, once PR 7 adds
   `verified`);
2. pull request #N, at the commit the replacement records, has APPROVED reviews whose
   `commit_id` is that commit, from members of the teams that own every file it touches (the
   same owner groups "Review rules" uses: `submission-reviewers` for reports, listings,
   products and sellers; `response-reviewers` for responses and corrections.yaml), one of them
   the `/verify` commenter; and #N was closed by the bot. GitHub records a review's
   `commit_id` when it's submitted, so neither the contributor nor the marker can change it.
   Push times and commit dates aren't used: GitHub doesn't record when a fork's commit was
   pushed, and commit dates are whatever the author set;
3. the replacement's changes against its base on `main` are #N's changes against #N's merge
   base, file for file, except that each photo is now a preview and report.md differs only in
   `sha256:` and the verification fields. Diffs are compared, not whole files, because the
   reviewer saw a diff against the merge base;
4. each `sha256:` equals the SHA-256 of the photo the reviewer saw. The Worker checks this
   itself: it reads the original photo from GitHub at the recorded commit and hashes it, so it
   doesn't take the bot's word;
5. no file #N touches changed on `main` between #N's merge base and the replacement's base.
   Otherwise a whole-file copy would quietly undo those changes (a report hidden with
   `draft: true`, newer listing checks), and the reviewer's diff wouldn't show it. The bot
   already refuses this case (PR 7); the Worker checks it again.

And the verification level isn't `pending`. Replacements are never auto-merged: someone adds
each to the merge queue.

If any of these fails, the pull request needs an approval as usual: a mistake costs a click,
not a bad merge. The one thing it can't prove is that each preview was made from its photo
(the Worker can't resize images); previews are made by our own workflow, which is trusted.
This rule lets data merge with no person approving the replacement itself, so it needs tests
for each condition failing on its own.

## Open questions

- **Phase 4 before or after the account move.** CLAUDE.md puts it after Wrangler environments and
  the account move: each environment gets its own object, and building it in the new account
  means its data never has to be copied between accounts. Confirm when phase 3 is done.
- **Full photos private until merge.** Hand-made pull requests' full photos reach R2 at
  `/verify`, web submissions' at submit. They could go to the private bucket first and be made
  public by the post-merge workflow. Reviewers would then need a way to see them, such as the
  Worker showing them only to signed-in reviewers.
- **Issues instead of pull requests for new evidence.** Considered on 2026-12-09: contributors
  would need no git at all, and rejected submissions would leave no pull request. Not now: it
  changes the review process and the web pipeline (about 5–8 pull requests), and someone would
  have to link each photo to its finding. Worth another look if contributors or reviewer load
  grow.
- **The account move gets bigger after phase 2.** The site's images then come from the public
  R2 bucket, so moving accounts means copying every object (full photos, sizes, `sizes.json`)
  and keeping `PHOTOS_URL` serving throughout. Plan for that when the move is planned.
- **Sending settles through the queue.** With `transition`, the webhook and the hourly check
  can't both act, so this isn't needed for correctness. It would only help if GitHub calls from
  the webhook ever need pacing.

## Scale: what breaks at 100 or 1,000 submissions a day

The store above is about correctness. It isn't what limits growth. Measured on 2026-12-09 from
the repository and recent CI runs; figures marked ~ are estimates.

| Limit | 100 a day | 1,000 a day |
|---|---|---|
| **People to review pull requests** | heavy for volunteers | impossible: one about every 90 seconds, all day |
| **Photos built into the site** (until phase 2). Every build downloads every full photo and makes its resized copies; a GitHub Pages site can be at most 1 GB | builds slow down; ~at the limit within months | ~at the limit within days, and builds take a long time |
| **Previews in git** (36 KB each today, ~19 KB after PR 2; ~3 photos a submission) | ~6 MB a day, ~2 GB a year | ~60 MB a day, ~20 GB a year: past GitHub's recommended repository size within months |
| **The GitHub App's write budget** (400 an hour; photos + 6 per submission) | fine | at the limit: ~1,000 a day with 3 photos, ~500 with 12. The queue backs up, and 1,000 bot pull requests a day may trip GitHub's abuse checks |
| **Merge queue** (~2 minutes of CI, up to 5 at a time, then a deploy per merge) | fine | just about works, but deploys queue up as builds slow down |
| **KV writes** (~20 per submission over its life, before this design) | ~60,000 a month | ~600,000 a month: inside Workers Paid's 1 million, with little room |
| **Hourly ceiling** (`HOURLY_LIMIT`, 200) | fine | fine |

**Reads are fine.** The site is static and cached by Cloudflare. The API's public reads use the
cached product index or cached lists. Even if 100,000 reads a day all got past the cache, that's
about 3 million a month, inside the 10 million Workers requests and 10 million KV reads that
Workers Paid includes. Past the included amounts it's pay per use, not a hard stop.

What the plan already covers: photos out of the site build (phase 2), which fixes build time
and the 1 GB limit, and smaller previews (PR 2), which halves git's growth.

What's left if volume reaches the hundreds a day:

- **Review before the pull request.** A review step in the Worker, so only accepted submissions
  become pull requests, perhaps several in one. A big change, but the only answer to reviewer
  load and GitHub's limits at 1,000 a day.
- **The repository's size.** Previews stay in git on purpose (a public record). At 1,000 a day,
  plan to split old years' previews into an archive repository.

## Security review of this plan

Reviewed on 2026-12-09, before any of it was built. Two gaps were found in phase 3's first
draft, both in the path that lets a fork's pull request merge as a replacement without a
second approval (then PRs 6–8). Neither affects anything live: today `/verify` refuses forks. The
plan above already includes the fixes; this section records why, so they aren't lost when the
pull requests are written.

Since then, that path has moved to a possible phase 5 (PR 15): in phase 3 a replacement needs
one approval, so a reviewer looks at exactly what merges. The fixes stay in PRs 6 and 7 anyway.
They stop unseen content being uploaded and a stale fork undoing `main`'s changes, and they're
what phase 5 would rely on.

### 1. The commit the reviewer approved must be the commit that's slimmed

- **The gap:** a `/verify` comment doesn't say which commit it's for, and the first draft read
  the pull request by branch name when the workflow ran. A fork's owner could push different
  data after the reviewer looked: just before the comment, or in the tens of seconds before the
  workflow reads it. The replacement would then carry content no reviewer saw, and pass with no
  approval. The draft's check, that `/verify` came after the commit was pushed, can't be made:
  GitHub doesn't record when a fork's commit was pushed, commit dates are set by the author,
  and a branch reset to an older commit passes it anyway.
- **The fix:** on a fork, the reviewer approves #N, then comments `/verify`. The workflow works
  only on that approval's `commit_id`, reads every file by that SHA, and stops if #N's head
  moves before it commits or closes #N. Replacements are never auto-merged. In phase 5,
  "Review rules" condition 2 would check the approvals' `commit_id`, not times.
- **Where:** "Details decided" (PRs 6 and 7), `/verify` steps 1 and 4; phase 5's conditions 2
  and 4.

### 2. A replacement mustn't undo what `main` changed since the fork branched

- **The gap:** the replacement is a new commit on current `main`, and the first draft's
  condition 3 compared whole files with #N's. A fork taken from an old `main`, with a small edit
  to a file `main` has since changed, would write the old file back: republishing a report
  hidden with `draft: true`, or dropping newer listing checks. The reviewer sees only the
  contributor's lines (the diff against the merge base); there's no merge conflict, and "Validate
  data" accepts the older file. This can also happen by accident, with any slow pull request.
- **The fix:** the bot refuses if `main` has changed a file #N touches since #N's merge base,
  and asks the contributor to update their branch. In phase 5, "Review rules" would compare
  diffs, not whole files (condition 3), and check for such changes again (condition 5).
- **Where:** "Details decided" (PR 7), `/verify` step 4; phase 5's conditions 3 and 5.

### Smaller points, also in the plan above

- Approvals of an earlier commit don't count after slimming ("Review rules" counts only the head
  commit's), so the draft's "approvals stay" was wrong; don't loosen that for `verified` pull
  requests.
- Phase 5's condition 2 needs the owning team of every file #N touches, including `response-reviewers`
  for responses and corrections.yaml.
- `/verify pending` doesn't make a replacement: `pending` isn't accepted.

### Found in the final check (2026-12-09), also in the plan above

- `/verify` uploads full photos to the public bucket before merge, so a pull request that then
  doesn't merge would leave them public. They're deleted a week after it closes (PR 7).
- A `sha256:` alone doesn't prove a photo is a preview, so "Validate data" also checks its size
  (PR 8).

### Checked and fine

- **Edge-caching `/api/submissions/<id>` and `GET /api/status` (PR 1):** both give everyone
  the same answer (`toPublic` in worker/src/tracking.ts), read no session and set no cookie.
  Per-person data stays on `/api/me/*`, which isn't cached.
- **No `pull_request_target`** (changed in review of PR 6, #79): nothing in phase 3 runs on it.
  `/verify` runs on `issue_comment`, checks the commenter can write, and like every job here
  checks out only `main` and reads the pull request's files as data at one commit.
- **Job 1 handing bytes to job 2:** job 1 runs only `main`'s code; the App has no Workflows
  permission; the *Pull request scope* check keeps code out of data pull requests. Job 2 should
  still check every path is under `data/` and is in #N's file list.
- **The Durable Object, the sizes in R2, `sizes.json` and PR 8:** no new public way in. The
  object is reached only through the Worker; the sizes are of photos already public.
