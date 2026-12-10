# The Unearthed API Worker

A Cloudflare Worker on **https://api.unearthed.org.uk** that handles GitHub sign-in and online
submissions. The site itself is static, served by GitHub Pages on **https://unearthed.org.uk**
(proxied and cached by Cloudflare). Both deploy from [deploy.yml](../.github/workflows/deploy.yml).

**Submit evidence online** (`/guides/submit/online/`): people sign in with GitHub, fill in one form,
and the Worker saves it and queues it. A queue consumer then opens a pull request with the same
files `npm run new:report` writes. The pull request's CI checks it like any other.

```
browser ──POST /api/submit──▶ Worker ──▶ R2 public: <sha256>.jpg   R2 private: previews/<sha256>.jpg, submissions/<id>.json
                                     ──▶ KV TRACKING: queued        ──▶ Queue: { id, writes }
Queue consumer ──▶ books a slot in GitHub's hourly budget (re-sent to wait for it, or for a rate limit)
               ──▶ GitHub: branch submission/<id>, commit (previews + sha256), pull request
               ──▶ KV TRACKING: open (#123)      (retries with backoff while GitHub is unavailable)
Cron (hourly)  ──▶ GitHub: merged or closed? ──▶ KV TRACKING; deletes a merged one's branch
               ──▶ R2: hides photos of submissions closed unmerged; deletes them (and the branch) a week later (unless still used)
               ──▶ R2: moves photos stored before the public bucket into it
Cron (daily)   ──▶ each listing (page, or eBay's API) ──▶ Wayback snapshot if it changed ──▶ one pull request
```

- **Sign-in:** GitHub's OAuth flow through a GitHub App. The user's token is used once to read
  who they are, then thrown away. The site holds a 2-hour signed session token (sessionStorage,
  sent as `Authorization: Bearer`), so there are no third-party cookies.
- **Pull requests:** opened by the App (installation token) on a `submission/<report-id>` branch.
  The commit is the App's, made with GraphQL's `createCommitOnBranch` so GitHub signs it (main
  requires signed commits), with a `Co-authored-by:` line for the user
  (`<id>+<login>@users.noreply.github.com`), so GitHub credits them too. Nobody needs a fork.
- **Photos:** shrunk and re-encoded to JPEG in the browser (which drops EXIF/GPS), at up to
  2000px plus a 640px preview. The Worker strips metadata again ([src/jpeg.ts](src/jpeg.ts): it
  keeps only the segments a decoder needs, and nothing after the image's end; fuzzed by
  tests/unit/jpeg.test.ts), and rejects anything that isn't a JPEG or is over 1 MB. Full images go to the public R2 bucket
  `unearthed-public-photos` as `<sha256>.jpg`, and nothing else does (previews and saved
  submissions stay in the private `unearthed-photos`). The bucket is served on its own domain,
  `PHOTOS_URL` (setup step 8), straight from R2 and cached by Cloudflare, so viewing a photo
  costs no Worker request; until that's set up, and for older links, the Worker serves them at
  `GET /photos/<sha256>.jpg` ([src/photos.ts](src/photos.ts)). Git gets the preview, and the
  report records the hash (see `scripts/lib/photo-store.ts`). Site builds download full-size
  photos once and keep them, and the images made from them, in the Actions cache. Photos added outside the website (`new:report`, hand-made
  pull requests) are moved the same way after merge by
  [photos.yml](../.github/workflows/photos.yml) (`npm run photos:sync`). The same workflow then
  makes the site's sizes of every published photo in the public bucket (`<sha256>-640.webp`,
  `<sha256>-1600.webp`, listed in `sizes.json`; `npm run photos:sizes`). The site doesn't use them
  yet (docs/submission-store.md, phase 2).
- **Unpublished photos:** full photos are public by link from the moment someone submits (so
  maintainers can check them). When a submission's pull request is closed without merging, its
  photos leave the public bucket at the next hourly run (kept privately as `closed/<sha256>.jpg`,
  and put back if the pull request is reopened or merged), and are deleted from R2 a week later
  ([src/cleanup.ts](src/cleanup.ts)), unless a report in
  the data uses the same photo (the site's `/photo-hashes.json`, built from the data on every
  deploy) or another submission in progress does. If that list can't be read, nothing is deleted;
  if the pull request has been reopened or merged meanwhile, the photos stay. For a takedown
  request, **Actions → Remove a photo** ([remove-photo.yml](../.github/workflows/remove-photo.yml))
  deletes one photo by SHA-256 at once (with the site's sizes of it), clears Cloudflare's cache of it and lists any report that
  still uses it. Photos are cached for a day (not a year), so a deleted photo stops being served
  everywhere within a day.
- **Security headers:** every Worker response sends HSTS, `nosniff`, `Referrer-Policy: no-referrer`,
  a `Content-Security-Policy` that loads and frames nothing, and `Cross-Origin-Resource-Policy`
  (`cross-origin` for photos, `same-site` otherwise). The site's headers come from a Cloudflare
  rule (setup step 7), because GitHub Pages can't set headers.
- **Queue** ([src/jobs.ts](src/jobs.ts), [src/pacing.ts](src/pacing.ts)): `unearthed-submissions`,
  one message at a time, so a rush makes pull requests slower rather than failing them. GitHub
  allows an App about 500 writes an hour; a submission takes 6 plus one per photo. Each message
  books the next free slot in a budget of `GITHUB_WRITES_PER_HOUR` (400, leaving room for the
  daily checks), in order, and is re-sent with a delay until its slot comes (Cloudflare delays at
  most 12 hours at a time). Writes are made one at a time, a second apart, as GitHub asks. When
  GitHub limits us anyway, everything pauses for as long as it says (or a minute, doubling each
  time it doesn't say). Waiting never counts as a failure, however long; only real errors do, and
  those are retried after 1, 2, 4 … minutes (at most an hour) for 8 attempts, then the submission
  is marked failed for a maintainer to look at. When busy, the submission's page says when its
  pull request should open (`expectedAt`). Opening the pull request is safe to repeat (an
  existing branch or pull request is reused). At about 3 photos a submission, that's roughly 40
  pull requests an hour, nearly 1,000 a day.
- **Tracking:** `GET /api/submissions` lists everything in progress (queued, waiting, failed, open
  pull request) for the site's [/submissions/](https://unearthed.org.uk/submissions/) page;
  `GET /api/submissions/<id>` follows one; `GET /api/me/submissions` lists the signed-in person's
  submissions plus pull requests they opened on GitHub. The public answers (the list, one submission,
  `GET /api/status`) are the same for everyone and cached for 30 seconds; they read KV and never
  call GitHub, since the review App's webhook settles merged and closed pull requests at once and
  the hourly check is the backstop. Each person's own GitHub pull requests are cached for
  5 minutes (GitHub's search allows 30 requests a minute). `HEAD` answers like `GET` (not on `/auth/*`).
  Uncredited submissions show as
  "anonymous". One person can't send the same listing again while their first is queued or its
  pull request is open; the lookup warns them before they fill in the form.
- **Listing lookup:** like `new:report`, it reads the listing for the title, seller and price,
  through the marketplace's adapter in [scripts/lib/marketplaces/](../scripts/lib/marketplaces/):
  eBay's official Browse API when its keys are set (with a business seller's legal details,
  WEEE number included), otherwise the page and, on Amazon, the seller's profile page.
  Marketplaces often block page reads; the form then asks for the details. What it read is kept
  per listing for a day (15 minutes if the page couldn't be read), in each Cloudflare data
  centre, so when a product is in the news its listing is fetched once, not once a person.
- **"Is it already on Unearthed?"** (on the check and submit guides) runs in the browser against
  the site's `/listing-index.json`. Each check sends a beacon to `POST /api/events/listing-check`
  ([src/events.ts](src/events.ts)) with the outcome, the website's name and, on marketplaces we
  cover, the listing; never the link, which can hold order or tracking numbers. They're counted in
  Workers Analytics Engine (dataset `unearthed_listing_checks`, kept 3 months; only from the
  site's origin, 30 a minute per IP address, and the IP isn't stored). `npm run
  stats:listing-checks` lists the websites people buy from that we don't cover yet, and the
  unrecorded listings people check most.
- **Requests to marketplaces, measured:** every page or API request the lookup and the daily
  check make (and each Wayback snapshot) is a data point in Workers Analytics Engine (dataset
  `unearthed_lookups`, kept 3 months; [src/lookups.ts](src/lookups.ts)): who asked (the form or
  the daily check), marketplace, what (listing, seller page, API token, snapshot), page or API,
  the outcome (`ok`, `blocked`, `not-found`, `timeout`…), the time it took and the HTTP status.
  No URLs and nothing about the person. `npm run stats:lookups` shows success rates, what went
  wrong, and timings (median, 90th and 99th percentile, histogram) per marketplace.
- **What the Worker did, counted:** every event it logs ([src/log.ts](src/log.ts)) is also a data
  point in Workers Analytics Engine (dataset `unearthed_worker_events`, kept 3 months): the
  event, its level, which App, one outcome label (such as `merged`, `bad-photo`, `passed`) and how
  long it took (the queue wait, the review, a cron run). No IDs, names or error text: those are
  only in the logs, kept a week. `npm run stats:worker -- --days 28 --by week` shows web
  submissions per week (accepted, PRs opened, merged, closed, failed, median queue wait and
  review time) and every event by outcome.
- **Health** ([src/health.ts](src/health.ts)): each cron run records when it ran; `GET /api/health`
  answers 503 if the hourly job or a daily one (listing check, watch digest) is late, and the
  Health workflow (.github/workflows/health.yml) asks it hourly from outside. The hourly job also
  opens an issue (label `health`) for submissions waiting for review over `REVIEW_ALERT_DAYS` days
  and for a daily job that hasn't run. `cron.start` and `api.error` lines carry `version`, the
  deployed commit, so an error can be matched to a deploy.
- **Submissions in progress, measured hourly:** the hourly cron counts the submissions in each
  state (queued, waiting, open in review, failed) and how long the oldest has been there, as a
  gauge in the same dataset (`blob2 = 'gauge'`). It's read from the records each time, so a missed
  event can't make it drift. `npm run stats:worker` shows it now, and the most and the oldest per
  day or week.
- **Same product, another listing:** the same design is often sold under many listings and brand
  names. For a new listing, the form suggests products already on Unearthed (from the site's
  `/product-index.json`, matched by EAN, model code, brand and title words in
  `src/lib/product-match.ts`), and updates as people type. Picking one sends `existingProduct`,
  and the listing is added to that product with no new product file (the Worker checks it exists
  before queueing). Pull requests that create a new product list **possible matches** for the
  maintainer, and `npm run validate` warns when two products share an EAN or model code.
- **AI suggestions** ([src/ai.ts](src/ai.ts)), optional: `/api/lookup` adds a `suggestion` for a
  new listing, made from the title on the marketplace's own page (never text from the browser): a
  plain product name and category (Workers AI, `llama-3.2-3b-instruct`) and products with a similar
  description (`bge-small-en-v1.5` embeddings, made for every product by the hourly cron and kept
  in the `AI_INDEX` KV namespace, so a request embeds only its own title). Pull requests list
  "similar description" matches too. The rules:
  - **Nothing depends on it.** Every call has a 2.5-second timeout; a rate limit (429), an error,
    the budget running out, a slow answer or an answer that doesn't check out all mean "no
    suggestion", and the form, queue and cron carry on as without AI.  A lookup without
    a suggestion is just a lookup.
  - **It can't be used for anything else.** The model only sees a cleaned listing title, read from
    the marketplace page by the Worker, (300
    characters at most) inside a fixed instruction, and nothing it writes reaches anyone as text:
    the name must be 2 to 8 words almost all taken from the title, the category one of ours, and
    similar products are slugs from our own index. So it can't be used as a free chatbot or to put
    words on the site. No photos go to AI: people check those themselves.
  - **It can't run up a bill.** Only signed-in accounts old enough to submit, 10 suggestions a minute
    each (`SUGGEST_LIMIT`); at most `AI_DAILY_CALLS` (3000) calls a day across everyone; and every call
    goes through the AI Gateway `unearthed`, which caches answers for a day and has a **$1 a day
    budget** (Workers AI's free 10,000 neurons a day cover about 4,000 suggestions). Calls ask the
    gateway not to log the title.
  - **Off switch:** `ai_enabled = false` in `worker_settings` (infra/envs/production.tfvars), then
    run Deploy. In an emergency, see [the runbook](../docs/runbook.md).
- **Email** ([src/email.ts](src/email.ts)), optional like AI: a failure is logged and nothing waits on
  it. Sent through Cloudflare Email Service (Workers Paid: 3,000 a month included, then $0.35 per
  1,000) from `updates@noreply.unearthed.org.uk`, the sending subdomain in `infra/cloudflare.tf`.
  Plain text, at most `EMAIL_DAILY_LIMIT` (500) a day, with a one-click unsubscribe header.
  - **Submission updates** ([src/notify.ts](src/notify.ts)): if the submitter gives an address on the
    form, an email when it's received, when the pull request opens, when it's published or closed,
    and if it fails. The address is sent as its own form field and kept at `notify:<id>` in
    `TRACKING`, never in the saved submission or the pull request, and deleted when it's finished.
  - **Product watches** ([src/watch.ts](src/watch.ts)): "Get updates by email" on product pages.
    Double opt-in, 3 confirmation emails a day per address at most, 5 requests a minute per IP
    (`WATCH_LIMIT`). Daily at 17:10 UTC the Worker compares each product in the site's
    `api/v1/products.json` with the day before and emails each watcher once about what changed.
    Stored in `WATCHES`, keyed by an HMAC of the address. Confirm and stop links open the site's
    `/alerts/` page with their token in the URL fragment; nothing happens until a button is pressed.
  - Never to sellers.
- **Mail to contact@** ([src/contact.ts](src/contact.ts)): Email Routing hands it to this Worker
  (the rule is in `infra/cloudflare.tf`; there's no catch-all, so other addresses bounce). It's
  forwarded to `CONTACT_FORWARD_TO` (a secret in `submission-worker`, verified as a destination by
  infra), and the sender gets one reply a week at most saying that anything about a product,
  listing, seller or report goes through the GitHub forms. No reply to automated mail, mailing
  lists or bounces.
  - **Off switch:** `email_enabled = false` in `worker_settings` (infra/envs/production.tfvars),
    then run Deploy. In an emergency, see [the runbook](../docs/runbook.md).
- **Listing checks** (daily, 05:40 UTC; [src/checks.ts](src/checks.ts), rules in
  `scripts/lib/listing-check.ts`): fetches every recorded listing, oldest-checked first, up to 60 a
  day. It appends a check (`by: unearthed-checker`) when the status (live, unavailable, removed) or
  price changed, or a week has passed; removed listings are looked at monthly. When something
  changed, or monthly while live, it asks the Wayback Machine for a snapshot (5 a day at most) and
  records `archive_url`. Captchas and pages it can't read are skipped, never recorded as removed.
  It only fetches `https` addresses on the listing's own marketplace, whatever the YAML says.
  All the changes go in one pull request (`checks/<date>-…`), which merges itself through the merge
  queue once CI passes and so redeploys the site; the App never commits to the default branch.
  Listings edited while it ran are left for the next day, and while the last pull request is still
  open a run does nothing (those listings are still due the next day). `npm run check:listings` does the same from your own
  computer, which marketplaces block less often. Logs: Cloudflare dashboard → the Worker → Logs.
- **Alerts:** the Worker opens GitHub issues for maintainers: `submission-failed` when a queued
  submission can't become a pull request (the saved job stays in R2 for recovery), and
  `listing-check` when the daily check finds listings removed, unavailable or back on sale, or when
  every page it fetched was blocked (one standing issue until you close it). Problems a
  contributor can fix (unknown problem, bad photo reference, missing listing details) are rejected
  when they submit, before anything is queued.
- **Limits** ([src/capacity.ts](src/capacity.ts)), against abuse rather than for GitHub (the
  queue paces itself): listing lookups, 10 a minute per account (`LOOKUP_LIMIT`, a Workers
  rate-limit binding), because each one fetches marketplace pages; 12 photos per submission;
  GitHub accounts at least 30 days old (`MIN_ACCOUNT_DAYS`, against throwaway accounts; told as
  soon as they sign in); 5 submissions per GitHub account per day (`DAILY_LIMIT`); 200 an hour
  overall (`HOURLY_LIMIT`, a ceiling against floods). These three are set in `worker_settings` in
  infra/envs/production.tfvars; run Deploy after changing them. The counters are plain KV, not atomic, so
  two submissions at the same moment can count as one; fine for ceilings. The page asks
  `GET /api/status` before people start, and points them to the GitHub issue form (with a "Copy
  my answers" button) when a limit is reached.

Code: [src/index.ts](src/index.ts) (routes, queue consumer, cron), [src/submission.ts](src/submission.ts)
(form → files), [src/jobs.ts](src/jobs.ts) (accepting and processing queued submissions),
[src/pacing.ts](src/pacing.ts) (the queue's GitHub budget), [src/tracking.ts](src/tracking.ts)
(submission states in KV), [src/photos.ts](src/photos.ts) (serving and moving full-size photos),
[src/cleanup.ts](src/cleanup.ts) (deleting unpublished photos), [src/github.ts](src/github.ts) (App
auth, git data API). It reuses `src/lib/schema.ts`,
`src/lib/marketplaces.ts`, `scripts/lib/scaffold.ts`, `scripts/lib/listing-page.ts` and the
marketplace adapters in `scripts/lib/marketplaces/`. Marketplace
rules and hazards are bundled from `data/` as `src/generated/data.json` (`npm run worker:data`;
a unit test fails if it's out of date). Tests: `tests/unit/worker.test.ts` and
`tests/e2e/submit-online.spec.ts`.

## One-time setup

**Most of the dashboard settings below are now managed in [infra/](../infra/README.md) (OpenTofu).** That covers:
- the site's DNS record, SSL mode and Always Use HTTPS (step 1);
- the repository's rulesets, environments and variables (steps 3–5, but not secrets);
- the security headers and cache rule (step 7);
- the photos domain (step 8);
- the AI Gateway (step 9).

The steps stay here as a record of what each setting is for. Change those settings in `infra/`, not in the dashboard. Run its bootstrap once.

1. **Cloudflare**: the account with the `unearthed.org.uk` zone, on the Workers Paid plan. Create an
   API token (My Profile → API Tokens) from the **Edit Cloudflare Workers** template, then add:
   *Account → Workers R2 Storage: Edit*, *Account → Queues: Edit* and
   *Zone → DNS: Edit* for `unearthed.org.uk` (so the deploy can create `api.unearthed.org.uk`).
   Set its zone resources to `unearthed.org.uk` only (the template's default is All zones). Note
   the Account ID. Two more, smaller tokens for the photo jobs and the cache purge are in
   [docs/credentials.md](../docs/credentials.md).

   For the site: in the `unearthed.org.uk` DNS, the apex points at GitHub Pages
   (CNAME `unearthed-report.github.io`, proxied). SSL/TLS mode **Full**, not Full (strict): behind
   the proxy GitHub can't get a certificate for `unearthed.org.uk` and shows its `*.github.io` one,
   which strict mode rejects (error 526). For the same reason GitHub's "Enforce HTTPS" can't be
   ticked. Visitors still get a valid certificate from Cloudflare: turn **Always Use HTTPS** on and
   send HSTS (step 7) so nobody is served over plain HTTP.
   Optional: a Cache Rule (hostname equals `unearthed.org.uk` → eligible for cache, edge TTL
   10 minutes) so pages are cached at Cloudflare too.

2. **GitHub App** (organisation settings → Developer settings → GitHub Apps):
   - Callback URL: `https://api.unearthed.org.uk/auth/callback`
   - Request user authorization during installation: off. Webhook: inactive.
   - Repository permissions: Contents, Pull requests, Issues, Discussions: **read and write**.
     Nothing else (never Workflows; the "Review rules" check is a separate App's, below).
   - Installed on this repository only. Note the App ID and Client ID; generate a client secret
     and a private key.
   - Adding a permission to an App that's already installed: save it, then accept it on the
     installation (organisation settings → GitHub Apps → the App → Review request).

   **The "Review rules" check** (worker/src/review-rules.ts) is posted by a second App, the
   [review App](../docs/apps/review-app.md), from its webhooks; its key is set on the Worker by hand
   and kept nowhere else. Set it up as that page says. Only once pull requests show a "Review
   rules" check from it, set `review_rules_required = true` in
   [`infra/envs/production.tfvars`](../infra/envs/production.tfvars): a required check that never
   arrives stops everything merging.

3. **Repository settings** → Secrets and variables → Actions, and Environments:

   Repository **variables** (not secret):

   | Name | Value |
   |---|---|
   | `CLOUDFLARE_ACCOUNT_ID` | the account ID (this switches deploys on) |
   | `SUBMIT_APP_ID` | the App ID |
   | `SUBMIT_APP_CLIENT_ID` | the App's Client ID |
   | `SIGNIN_CLIENT_ID` | the [sign-in app](../docs/apps/signin-app.md)'s Client ID (an OAuth App; set by infra/) |
   | `SITE_URL`, `API_URL` | optional; default `https://unearthed.org.uk` and `https://api.unearthed.org.uk` |
   | `AI_ENABLED`, `EMAIL_ENABLED`, `MIN_ACCOUNT_DAYS`, `DAILY_LIMIT`, `HOURLY_LIMIT` | set by infra/ (`worker_settings`); see Limits above |
   | `CONTACT_EMAIL` | set by infra/ (`contact_email`); shown on the site |

   **Secrets go in the `submission-worker` environment, never the repository.** Repository secrets
   can be read by a workflow pushed to any branch; environment secrets only by jobs that name the
   environment and run on an allowed branch. Settings → Environments → `submission-worker`:
   deployment branches **`main` only**, and untick "Allow administrators to bypass configured
   protection rules". Then add:

   | Secret | Value |
   |---|---|
   | `CLOUDFLARE_API_TOKEN` | the Cloudflare API token |
   | `SIGNIN_CLIENT_SECRET` | the sign-in app's client secret |
   | `SUBMIT_APP_PRIVATE_KEY` | the whole `.pem` file |
   | `SUBMIT_SESSION_SECRET` | random; set it without seeing it: `openssl rand -base64 48 \| gh secret set SUBMIT_SESSION_SECRET -e submission-worker` |
   | `EBAY_CLIENT_ID`, `EBAY_CLIENT_SECRET` | optional: eBay Browse API keys (below). Without them eBay listings are read from the page |

   **eBay API keys** (optional): sign in at [developer.ebay.com](https://developer.ebay.com/) with
   an eBay account, create an application keyset under Application Keys, and use its
   **Production** App ID (Client ID) and Cert ID (Client Secret). Only an application token
   (client credentials) is used, with the public `api_scope`: no eBay user signs in, and the
   keys can only read public listings (5,000 Browse API calls a day by default). To use them
   from your own computer too (`npm run new:report`, `npm run check:listings`), set the same
   two names as environment variables.

   Jobs that use them (deploy `worker`, verify) declare `environment: submission-worker`. The
   photo jobs and the cache purge have environments and tokens of their own (`photo-storage`,
   `cache-purge`; [docs/credentials.md](../docs/credentials.md)). To rotate a secret, set the new
   value and run the Deploy workflow so the Worker gets it; changing the session secret signs
   everyone out once.

4. A **`submission`** label in the repository, and Settings → General → **Automatically delete
   head branches** on.

5. **GitHub Pages**: Settings → Pages → Source: GitHub Actions; custom domain `unearthed.org.uk`.

6. **Actions → Deploy → Run workflow.** It validates the data, builds and publishes the site, and
   deploys the Worker. The first Worker deploy creates `api.unearthed.org.uk` (DNS record and
   certificate), the KV namespaces, the R2 buckets `unearthed-photos` (private) and
   `unearthed-public-photos`, and the queues `unearthed-submissions` (and `-failed`). After that, every push to `main` deploys both;
   the daily run refreshes only the site. Deploys only what changed: the workflow compares the
   commit with what's live (the last Pages deployment, and the commit the Worker reports at
   `GET /api/version`), so data-only commits (merged reports, daily checks, photo moves) rebuild
   the site but leave the Worker alone.

7. **Security headers for the site** (Cloudflare dashboard → the zone → Rules → Transform Rules →
   **Modify Response Header** → Create rule). Name it "Site security headers"; when incoming
   requests match a custom filter: *Hostname* equals `unearthed.org.uk`. Then **Set static**:

   | Header | Value |
   |---|---|
   | `Strict-Transport-Security` | `max-age=31536000` |
   | `X-Content-Type-Options` | `nosniff` |
   | `Referrer-Policy` | `strict-origin-when-cross-origin` |
   | `X-Frame-Options` | `DENY` |
   | `Content-Security-Policy` | `frame-ancestors 'none'; base-uri 'self'; object-src 'none'; form-action 'self'` |
   | `Permissions-Policy` | `camera=(), microphone=(), geolocation=(), payment=(), usb=()` |

   The policy doesn't restrict scripts: Cloudflare's bot detection adds an inline script that
   changes on every request, which a hash-based policy would block. (Astro can generate one with
   `security.csp` if that's ever switched off.) Check with
   `curl -sI https://unearthed.org.uk/ | grep -iE 'strict|content-security|x-frame'`.

8. **The photos domain.** Serve the public bucket on `photos.unearthed.org.uk` (once; needs the
   zone ID from the zone's Overview page):

   ```sh
   npx wrangler r2 bucket domain add unearthed-public-photos --domain photos.unearthed.org.uk --zone-id <zone id>
   ```

   Add it to the step 7 rule's filter (*Hostname* is in `unearthed.org.uk photos.unearthed.org.uk`)
   so photos get the same headers. Wait for the hourly cron to move any older photos across
   (Logs show "photos moved to the public bucket"; in the dashboard, R2 → `unearthed-photos` has
   no `photos/` folder left), then set the repository variable
   **`PHOTOS_URL`** to `https://photos.unearthed.org.uk` and run **Actions → Deploy**. New pull
   requests and site builds then use it; older links to `api.unearthed.org.uk/photos/…` keep
   working. Check with `curl -sI https://photos.unearthed.org.uk/<sha256>.jpg` (twice: the
   second says `cf-cache-status: HIT`).

9. **The AI Gateway** (once). AI calls go through a gateway called `unearthed` that caches answers
   for a day and stops at $1 a day (already set up for the live account). Dashboard → AI → AI
   Gateway → Create: name `unearthed`, caching on (1 day), rate limiting 600 requests an hour,
   logs off (authentication stays on: the Worker's binding doesn't need a token); then add a
   spending limit (a "Daily budget" policy) of $1 a day. If the gateway is missing or the budget is
   used up, calls fail and the site carries on without suggestions. The deploy token needs
   *Account → Workers AI: Read* for the `AI` binding (add it to the token in step 1 if a deploy
   says so).
10. **The "Products" discussion category** (once), for "Discuss on GitHub" on product pages
    (src/discuss.ts). infra/ turns Discussions on, but neither GitHub's API nor OpenTofu can make
    categories: Discussions → Categories (the pencil) → New category, named **Products**, so its
    slug is `products` (the `DISCUSSION_CATEGORY` var), with the "Open-ended discussion" format.
    The App needs Discussions: read and write (step 2). Until both are done, the button says
    discussions aren't available, and its link still searches the repository's discussions.

## Running it locally

Run the Worker and the site side by side in the dev container, to try sign-in and the online form
before a change is deployed. VS Code forwards both ports to your browser.

### What you need

| | Needed for | Where it goes |
|---|---|---|
| A **development OAuth App** (GitHub → Settings → Developer settings → OAuth Apps), with the callback URL `http://localhost:8787/auth/callback` | signing in | its client ID on the command line (below), its client secret as `GITHUB_CLIENT_SECRET` in `worker/.dev.vars` |
| `SESSION_SECRET`: any long random string (`openssl rand -base64 48`) | signing sessions; without it sign-in fails with "Imported HMAC key length (0)…" | `worker/.dev.vars` |
| Optional: a **development GitHub App** with the [submission App's permissions](../docs/apps/submission-app.md#permissions-and-why), installed only on a test repository | sending a submission (it opens the pull request), and "your submissions" | its private key as `GITHUB_APP_PRIVATE_KEY` in `worker/.dev.vars`; its ID and the test repository on the command line |
| Optional: eBay Browse API keys | reading eBay listings through eBay's API rather than the page | `EBAY_CLIENT_ID` and `EBAY_CLIENT_SECRET` in `worker/.dev.vars` |

Never use the production Apps' keys locally, and never point a local Worker at
`unearthed-report/uk`: a local submission opens a real pull request on whatever `GITHUB_REPO` names.
Without the development App, sign-in, the listing lookup and the whole form work; only **Submit**
fails.

`worker/.dev.vars` is git-ignored. Create it from the example and fill it in:

```sh
cp worker/.dev.vars.example worker/.dev.vars
```

### Start it

Terminal 1, the Worker, on http://localhost:8787:

```sh
npm run worker:dev -- --var GITHUB_CLIENT_ID:<OAuth App client ID>
# with a development App as well:
npm run worker:dev -- --var GITHUB_CLIENT_ID:<id> --var GITHUB_APP_ID:<app id> --var GITHUB_REPO:<you>/<test-repo>
```

Pass IDs with `--var` rather than editing `wrangler.jsonc`, so they can't be committed. The other
defaults in `wrangler.jsonc`'s `vars` are already for local runs (`SUBMIT_PAGE` is
http://localhost:4321/guides/submit/online/, `API_URL` is http://localhost:8787). KV, R2 and the
queue are simulated locally and start empty. AI suggestions and email may not work locally; both
are optional and fail quietly.

Terminal 2, the site, pointed at the local Worker:

```sh
npm run stop    # if a dev server is already on port 4321
SUBMIT_API=http://localhost:8787 npm run dev
```

Then open http://localhost:4321/guides/submit/online/, or a product page and its **Add your
report** button. Without `SUBMIT_API` the site builds as if online submission were off: no online
form, and the check's buttons go to GitHub's form instead.

### If it goes wrong

| What you see | Why, and what to do |
|---|---|
| GitHub says "The redirect_uri is not associated with this application", and the address has `redirect_uri=http://api.unearthed.org.uk/…` | `wrangler dev` gives requests the route's host (`api.unearthed.org.uk`) unless told otherwise. `npm run worker:dev` passes `--local-upstream localhost:8787`; if you run `wrangler dev` yourself, pass it too. |
| The same message with `redirect_uri=http://localhost:8787/auth/callback` | The OAuth App's callback URL isn't exactly `http://localhost:8787/auth/callback`, or the client ID is another app's. |
| `GET /auth/login 502` with "Imported HMAC key length (0)" | `SESSION_SECRET` is empty: `worker/.dev.vars` is missing or not filled in. Restart the Worker after editing it. |
| The Worker won't start: "Incorrect type for map entry '…': the provided value is not of type 'function or ExportedHandler'" | `src/index.ts` exports something that isn't a handler. The runtime treats every named export of the main module as one, so keep constants in other modules (as `src/schedule.ts` does). |
| `listen EADDRINUSE` on 4321 or 8787 | Something is already running there: `npm run stop` for the site; stop the other `wrangler dev` with Ctrl+C. |
| Submit fails, or "your submissions" shows an error | No development App (`GITHUB_APP_PRIVATE_KEY`, `GITHUB_APP_ID`, `GITHUB_REPO`). Expected without one. |

## The test shop

To try the online form, the listing lookup or the daily check without a real marketplace, use the
made-up listings on our own site: **https://unearthed.org.uk/test-products/ok-001/** and the others
in [src/lib/test-shop.ts](../src/lib/test-shop.ts). Each page is one case: every detail and a
seller's business details (`ok-001`; `ok-002` is the same lamp from another seller), no details
(`bad-001`), a title and price only (`sparse-001`), out of stock, ended, a bot check, and any other
ID is a 404. To add a case, add it to that file.

The marketplace is `data/marketplaces/unearthed-test.yaml` (`test: true`). It isn't shown on the
site or in the issue forms, and its pages aren't indexed.

A test submission can go all the way: `/verify`, merge, deploy, the daily checks. Once merged, its
product and seller get pages of their own, marked as test data and not indexed, and nothing else on
the site lists or counts them ([src/lib/test-shop-data.ts](../src/lib/test-shop-data.ts)). A test
listing must have its own product, never a real one (the validator checks). To clear test data
away, delete its files in a pull request.
