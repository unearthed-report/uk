# Production: unearthed.org.uk and github.com/unearthed-report/uk.
# Another environment is a copy of this file with its own names (and its own state_key).

state_bucket = "unearthed-tofu-state"
state_key    = "production/infra.tfstate"

github_owner       = "unearthed-report"
github_repo        = "uk"
github_description = "Public, photo-backed reports of dangerous electrical products sold to UK buyers through online marketplaces."

zone_name            = "unearthed.org.uk"
photos_subdomain     = "photos"
public_photos_bucket = "unearthed-public-photos"

# The Worker's emails come from updates@noreply.unearthed.org.uk (worker/wrangler.jsonc).
email_sending_subdomain = "noreply"

# Mail in: only contact@unearthed.org.uk, handled by the Worker (forwarded to the secret
# CONTACT_FORWARD_TO, with one automatic reply pointing to the GitHub forms).
contact_address = "contact"
worker_name     = "unearthed"

submission_app = {
  id        = 6104531
  client_id = "Iv23lizaWuzCMdjFLrID"
  slug      = "unearthed-report"
}

# The API Worker's settings (variables.tf says what each does). The Worker reads them when it
# deploys: after changing one, run Deploy by hand.
worker_settings = {
  min_account_days = 0 # set to 0 for testing. 30 # against throwaway accounts
  daily_limit      = 5
  hourly_limit     = 200
  ai_enabled       = true
  email_enabled    = true
}

# Shown on the site.
contact_email = "contact@unearthed.org.uk"

# "Sign in with GitHub": an OAuth App (organisation settings → Developer settings → OAuth Apps).
signin_app = {
  client_id = "Ov23lic4Fb1ZuHXpnJ3k"
}

# Who looks after the repository. .github/CODEOWNERS asks the maintainers to review everything,
# the submission reviewers to review evidence (listings, products, reports, sellers), and the
# response reviewers to review sellers' responses and corrections.
# Code owners need write access, so the reviewer teams have push: rulesets still protect main.
teams = {
  maintainers = {
    description           = "Look after Unearthed: review and merge pull requests, run the infrastructure"
    repository_permission = "admin"
    maintainers           = ["rossbuggins"]
  }
  submission-reviewers = {
    description           = "Review evidence submissions: listings, products, reports and sellers"
    repository_permission = "push"
    maintainers           = ["rossbuggins"]
  }
  response-reviewers = {
    description           = "Review sellers' responses and corrections"
    repository_permission = "push"
    maintainers           = ["rossbuggins"]
  }
}

# Jobs in these environments wait for an approval from one of these teams: the Infrastructure
# workflow's apply (the plan runs first, read-only, in infra-plan).
approvers = {
  infra = ["maintainers"]
}

required_checks = ["Validate data", "Test and build", "Pull request scope", "Dependency review"]

# "Review rules": who must approve what (CODEOWNERS), posted by the review App
# (docs/apps/review-app.md), which must be set up before switching it on.
review_rules_required = true
review_app            = { id = 6124693, slug = "unearthed-review" }

merge_queue = {
  merge_method                      = "MERGE"
  grouping_strategy                 = "ALLGREEN"
  max_entries_to_build              = 5
  max_entries_to_merge              = 5
  min_entries_to_merge              = 1
  min_entries_to_merge_wait_minutes = 1
  check_response_timeout_minutes    = 60
}

# A pull request can't merge if CodeQL finds a new high or critical security alert, or an error.
code_scanning = {
  tool                      = "CodeQL"
  alerts_threshold          = "errors"
  security_alerts_threshold = "high_or_higher"
  query_suite               = "extended"
}

# Only GitHub's own actions and the ones listed; CI never gets a write token by default; and nobody
# from outside runs our workflows until a maintainer approves their pull request.
# feature/<name>, fix/<name> and so on (CONTRIBUTING.md, "Branches and pull requests").
branch_prefixes = ["feature", "fix", "docs", "data", "infra", "ci", "chore"]

actions_policy = {
  allowed_actions              = ["opentofu/setup-opentofu@*", "ossf/scorecard-action@*"]
  workflow_token               = "read"
  outside_contributor_approval = "all_external_contributors"
}

# Releases (docs/releases-and-environments.md) can't be changed once published: their tag and files
# are what deploys check and deploy. Title, notes, pre-release and latest can still be edited.
immutable_releases = true

# Generic secrets (passwords, keys without a known format). GitHub ignores "enabled" here without
# its paid Secret Protection (the setting stays disabled and every plan would try again), so off.
secret_scanning_non_provider_patterns = false

# Each holds only what its jobs need (docs/credentials.md):
#   submission-worker  the Worker's deploy, and /verify (the App key)
#   photo-storage      photo moves and removals: an R2-only token, and the App key
#   cache-purge        a token that can only clear this zone's cache
#   infra              the Infrastructure workflow's apply: credentials that can change things
#   infra-plan         its plan and the weekly drift check: read-only credentials
#   github-pages       no secrets, but it deploys the site
secret_environments = ["submission-worker", "photo-storage", "cache-purge", "infra", "infra-plan", "github-pages"]

dns_records = [
  # GitHub Pages
  { type = "A", name = "@", content = "185.199.108.153", proxied = true },
  { type = "A", name = "@", content = "185.199.109.153", proxied = true },
  { type = "A", name = "@", content = "185.199.110.153", proxied = true },
  { type = "A", name = "@", content = "185.199.111.153", proxied = true },
  { type = "AAAA", name = "@", content = "2606:50c0:8000::153", proxied = true },
  { type = "AAAA", name = "@", content = "2606:50c0:8001::153", proxied = true },
  { type = "AAAA", name = "@", content = "2606:50c0:8002::153", proxied = true },
  { type = "AAAA", name = "@", content = "2606:50c0:8003::153", proxied = true },
  # www only needs to exist and be proxied: a redirect rule sends it to the domain.
  { type = "A", name = "www", content = "192.0.2.1", proxied = true, comment = "Created during Cloudflare Rules deployment process for Redirect from WWW to root [Template]" },
  # Domain verification: GitHub (the organisation) and Google Search Console.
  { type = "TXT", name = "_gh-unearthed-report-o", content = "\"e80b0e1077\"" },
  { type = "TXT", name = "@", content = "\"google-site-verification=3XQ1k6y2Vz3ILfp3E9iHSy8MY7ZyInfEioDNUAZ6Zdk\"", ttl = 3600 },
]

# Mail claiming to come from the domain must pass SPF or DKIM, or it goes to spam (Email Routing
# signs the replies from contact@ with the domain's DKIM key). Reports go to Cloudflare's DMARC
# Management (dashboard: Email → DMARC Management). Once they show nothing of ours failing, p=reject.
dmarc = "v=DMARC1; p=quarantine; rua=mailto:3b6d60eeb1464338b8b9ac2b6518a218@dmarc-reports.cloudflare.net"

# Who may issue certificates for the domain and its subdomains: the CAs Cloudflare uses for its
# edge certificates (it adds its own records too, while there are any) and Let's Encrypt for
# GitHub Pages.
caa_issuers = ["letsencrypt.org", "pki.goog", "ssl.com", "sectigo.com"]

security_headers = {
  "Strict-Transport-Security" = "max-age=31536000"
  "X-Content-Type-Options"    = "nosniff"
  "Referrer-Policy"           = "strict-origin-when-cross-origin"
  "X-Frame-Options"           = "DENY"
  # Scripts aren't restricted: Cloudflare's bot detection adds an inline script that changes on
  # every request, which a hash-based policy would block.
  "Content-Security-Policy" = "frame-ancestors 'none'; base-uri 'self'; object-src 'none'; form-action 'self'"
  "Permissions-Policy"      = "camera=(), microphone=(), geolocation=(), payment=(), usb=()"
}

# A month: every deploy purges the cache, so pages are never stale for long.
site_edge_cache_seconds = 2678400

ai_gateway = {
  id                   = "unearthed"
  cache_seconds        = 86400
  requests_per_hour    = 600
  daily_budget_dollars = 1
}

# Everything here existed before OpenTofu; these are imported once (imports.tf).
adopt = {
  enabled                        = true
  main_ruleset_id                = 28975683
  submission_branches_ruleset_id = 28975684
  deployment_policy_ids = {
    "submission-worker" = 69956188
    "infra"             = 70018056
    "github-pages"      = 69928432
  }
  actions_variables = ["CLOUDFLARE_ACCOUNT_ID", "SUBMIT_APP_ID", "SUBMIT_APP_CLIENT_ID", "PHOTOS_URL", "AI_ENABLED", "EMAIL_ENABLED", "CONTACT_EMAIL"]
}
