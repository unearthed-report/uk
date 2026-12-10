# Architecture: how it works today

What runs where, what talks to what, and where data is kept. **This page shows what's live on
`main`.** A pull request that changes something drawn here updates the diagram in the same pull
request. Planned changes are drawn in their design documents, not here: see
[submission-store.md](submission-store.md#target-architecture) for the next ones.

Last checked against the code: 2026-12-10.

## The parts

```mermaid
flowchart LR
  reader(["Reader"])
  webc(["Contributor<br/>on the website"])
  handc(["Contributor<br/>by pull request"])
  reviewer(["Reviewer"])

  subgraph CF["Cloudflare (shared account)"]
    proxy["unearthed.org.uk<br/>proxy and cache"]
    worker["API Worker<br/>api.unearthed.org.uk"]
    queue[["Queue<br/>unearthed-submissions<br/>+ dead letters"]]
    kv[("KV<br/>RATE_LIMIT · TRACKING<br/>AI_INDEX · WATCHES")]
    r2priv[("R2 private<br/>unearthed-photos<br/>jobs, previews, hidden photos")]
    r2pub[("R2 public<br/>unearthed-public-photos<br/>full photos by SHA-256<br/>photos.unearthed.org.uk")]
    ai["Workers AI<br/>via AI Gateway<br/>optional"]
    email["Email Service<br/>optional"]
    ae[("Analytics Engine<br/>listing checks, lookups")]
  end

  subgraph GH["GitHub: unearthed-report/uk"]
    repo[("main<br/>data/ with previews")]
    prs["Pull requests<br/>+ merge queue"]
    actions["Actions<br/>ci · deploy · release · photos<br/>verify · slim · fuzz<br/>remove-photo · infra"]
    pages["GitHub Pages<br/>static site"]
    discussions["Discussions<br/>one per product,<br/>on the first request"]
    releases[("Releases<br/>site + Worker, attested")]
    subapp{{"Submission App"}}
    revapp{{"Review App"}}
  end

  market["Marketplaces<br/>+ Wayback Machine"]

  reader --> proxy --> pages
  reader -- "search, watch, discuss,<br/>is it on Unearthed?" --> worker
  reader -. "sent on to" .-> discussions
  webc -- "sign in, look up, submit" --> worker
  handc -- "full photos in photos/" --> prs
  reviewer -- "approve, /verify" --> prs

  worker --> kv
  worker --> r2priv
  worker -- "full photo at submit" --> r2pub
  worker --> queue --> worker
  worker -. "fails quietly" .-> ai
  worker -.-> email
  worker --> ae
  worker -- "lookups, daily checks" --> market
  worker -- "opens PRs and discussions as" --> subapp --> prs
  subapp --> discussions
  revapp -- "webhooks" --> worker
  worker -- "Review rules check as" --> revapp

  prs -- "merge" --> repo
  repo --> actions
  actions -- "build downloads every full photo" --> r2pub
  actions -- "release: build once" --> releases
  releases -- "deploy: checked, as built" --> pages
  releases -- "deploy: checked, as built" --> worker
  actions -- "move full photos, open PR" --> prs
```

Settings for everything above (DNS, rules, buckets, the AI Gateway, rulesets, teams,
environments) are in [infra/](../infra/README.md). The Worker's own bindings are in
[worker/wrangler.jsonc](../worker/wrangler.jsonc). Each App's job and keys:
[apps/](apps/README.md).

## Where state is kept

| What | Where |
|---|---|
| Reports, listings, products, sellers; a preview of every photo | git, `data/` |
| Full photos, by SHA-256 | R2 public bucket |
| Queued submission jobs, previews waiting to be committed, photos hidden after a rejection | R2 private bucket |
| Each web submission's record and its lists (`sub:`, `active:`, `user:`, `open:`, `photos:`, `cleanup:`); `photos:pr-<N>` and `cleanup:pr-<N>` for a `/verify`'d pull request closed unmerged | KV `TRACKING` |
| Limits (`submit:<user>:<day>`, `global:<hour>`, email, AI and contact counters) and the GitHub write pace | KV `RATE_LIMIT` |
| Product embeddings; health times | KV `AI_INDEX` |
| Product watches and their confirmations | KV `WATCHES` |
| Each product's discussion | GitHub Discussions, found by a marker at the end of the body; each data centre's cache keeps the address for a day |
| Per-IP limits per minute | Rate Limiting bindings |
| Counts for stats | Analytics Engine |

## A web submission

```mermaid
sequenceDiagram
  autonumber
  actor C as Contributor
  participant W as API Worker
  participant KV as KV
  participant R2 as R2
  participant Q as Queue
  participant GH as GitHub (Submission App)
  participant RA as Review App

  C->>W: POST /api/submit (photos already resized in the browser)
  W->>KV: read and add to day and hour counts (two steps)
  W->>R2: full photos to the public bucket, job to the private one
  W->>KV: save record "queued"
  W->>Q: send job
  W-->>C: queued, with a status link
  Q->>W: one job at a time, paced to GitHub's limits
  W->>GH: branch, signed commit (previews + report), pull request
  W->>KV: record "open"
  Note over GH: reviewers approve, /verify sets the level,<br/>merge queue runs CI
  RA->>W: webhook: pull request merged or closed
  W->>KV: record "merged" or "closed"
  W-->>C: optional email
  Note over W,KV: Hourly backstop: refresh open PRs from GitHub.<br/>Public reads are cached 30 s and never call GitHub.<br/>A week after a rejection, its photos are deleted<br/>(also a /verify'd pull request's, closed unmerged).
```

## Photos

```mermaid
flowchart LR
  subgraph Web["Web submission"]
    w1["Browser makes<br/>512px preview"] --> w2["Full photo to R2 public<br/>at submit"]
    w2 --> w3["PR has preview + sha256"]
  end
  subgraph Hand["Hand-made pull request"]
    h1["Full photo in photos/"] --> hv{"Branch in this<br/>repository?"}
    hv -- "yes" --> hs["/verify (slim.yml): full photo to R2,<br/>branch becomes one commit on main<br/>with previews; approve again"]
    hv -- "fork" --> hr["approve, then /verify (slim.yml):<br/>full photo to R2, replacement PR<br/>on verified/N with previews,<br/>fork's PR closed; approve it"]
    hv -.->|"queued without /verify"| refused["Merge queue refuses:<br/>Validate data needs every photo<br/>hashed and preview-sized,<br/>no report pending"]
  end
  w3 --> main[("main: previews")]
  hs --> main
  hr --> main
  hs & hr -.->|"closed unmerged:<br/>photos deleted a week later"| gone["R2: deleted<br/>(cleanup.ts)"]
  main --> sizes["photos.yml: site's sizes in R2 public<br/>-640.webp, -1600.webp, sizes.json<br/>then a site-only deploy"]
  main --> build["Site build: downloads no photos<br/>links to the sizes in sizes.json,<br/>else resizes the preview;<br/>copies each product video's<br/>thumbnail from YouTube"]
  sizes -.-> build
  build --> pages["GitHub Pages<br/>at most 1 GB"]
```

## Scheduled work

| When | What | Where |
|---|---|---|
| Hourly (`17 * * * *`) | refresh open submission PRs; delete rejected photos; move photos to the public bucket; "Review rules" backstop; product embeddings | Worker `scheduled` |
| Daily 05:40 UTC | check every recorded listing, Wayback snapshot, open a self-merging PR | Worker `scheduled` |
| Daily 17:10 UTC | email product watchers about changes | Worker `scheduled` |
| Every push to `main`, and daily 05:17 UTC | build the site and the Worker once, attest them, publish a pre-release, start its deploy ([releases-and-environments.md](releases-and-environments.md)). The daily run keeps the published counters current | release.yml |
| After each release | check the release's attestations, deploy the site and (if its code changed) the Worker, mark the release latest | deploy.yml |
| Weekly | infra drift check | infra.yml |
| Weekly (Sunday 03:23 UTC) | fuzz the photo metadata stripper with many more inputs than CI (tests/unit/jpeg.test.ts) | fuzz.yml |
