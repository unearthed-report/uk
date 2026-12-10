# Everything that names or tunes something. Values are in terraform.tfvars; the Cloudflare account
# ID comes from the environment (TF_VAR_cloudflare_account_id, from the repository variable).

# --- Where things are ---------------------------------------------------------------------------

variable "cloudflare_account_id" {
  description = "The Cloudflare account ID (the repository variable CLOUDFLARE_ACCOUNT_ID)."
  type        = string
}

variable "state_bucket" {
  description = "The R2 bucket holding OpenTofu's state (made by bootstrap.sh)."
  type        = string
}

variable "state_key" {
  description = "The state file's path in the bucket."
  type        = string
}

variable "github_owner" {
  description = "The GitHub organisation."
  type        = string
}

variable "github_repo" {
  description = "The repository's name."
  type        = string
}

variable "github_description" {
  description = "The repository's one-line description (GitHub's About box)."
  type        = string
}

variable "zone_name" {
  description = "The site's domain, a Cloudflare zone, served by GitHub Pages."
  type        = string
}

variable "photos_subdomain" {
  description = "The subdomain serving the public photos bucket."
  type        = string
}

variable "contact_address" {
  description = "The one address the zone receives mail at (its local part, e.g. contact). Everything else bounces."
  type        = string
}

variable "contact_forward_to" {
  description = "Where mail to the contact address goes: a maintainer's own inbox. From the infra environment's secret (TF_VAR_contact_forward_to), never from git."
  type        = string
  sensitive   = true
}

variable "worker_name" {
  description = "The API Worker's name (worker/wrangler.jsonc), which handles mail to the contact address."
  type        = string
}

variable "email_sending_subdomain" {
  description = "The subdomain the Worker sends email from (Cloudflare Email Service), e.g. noreply."
  type        = string
}

variable "public_photos_bucket" {
  description = "The public R2 bucket of full-size photos (made by wrangler deploy)."
  type        = string
}

# --- The submission App -------------------------------------------------------------------------

variable "branch_prefixes" {
  description = "Prefixes people may start a branch name with, as in feature/<name>. The App's and tools' own are added in github.tf."
  type        = list(string)
  validation {
    condition     = alltrue([for p in var.branch_prefixes : can(regex("^[a-z][a-z0-9-]*$", p))])
    error_message = "Prefixes are lowercase words, without the slash."
  }
}

variable "submission_app" {
  description = "The GitHub App that opens pull requests for submissions, listing checks and photo moves."
  type = object({
    id        = number
    client_id = string
    slug      = string # its pull requests are by <slug>[bot]
  })
}

variable "signin_app" {
  description = "The OAuth App behind \"Sign in with GitHub\" (docs/apps/signin-app.md): no permissions, it only reads who signed in. Separate, so the submission App can stay private."
  type = object({
    client_id = string
  })
}

variable "worker_settings" {
  description = <<-EOT
    The API Worker's settings, set as repository variables that the deploy passes to it. The Worker
    reads them when it deploys, so run Deploy after changing one.
      min_account_days: how old a GitHub account must be to submit online (0 turns it off)
      daily_limit:      submissions per account per day
      hourly_limit:     a ceiling per hour across everyone, against floods
      ai_enabled:       the optional AI suggestions (worker/src/ai.ts)
      email_enabled:    every email (worker/src/email.ts)
  EOT
  type = object({
    min_account_days = number
    daily_limit      = number
    hourly_limit     = number
    ai_enabled       = bool
    email_enabled    = bool
  })
  validation {
    condition = alltrue([
      for n in [var.worker_settings.min_account_days, var.worker_settings.daily_limit, var.worker_settings.hourly_limit] : n >= 0 && floor(n) == n
    ])
    error_message = "Days and limits are whole numbers, 0 or more."
  }
}

variable "contact_email" {
  description = "The public contact address shown on the site (CONTACT_EMAIL, read by the site build)."
  type        = string
}

# --- People -------------------------------------------------------------------------------------

variable "teams" {
  description = <<-EOT
    Organisation teams and their access to the repository (pull, triage, push, maintain, admin).
    maintainers can manage the team; members are in it. GitHub usernames.
  EOT
  type = map(object({
    description           = string
    repository_permission = string
    maintainers           = optional(list(string), [])
    members               = optional(list(string), [])
  }))
}

# --- GitHub rules -------------------------------------------------------------------------------

variable "required_checks" {
  description = "CI jobs that must pass before a pull request merges into main."
  type        = list(string)
}

variable "review_app" {
  description = <<-EOT
    The GitHub App that alone posts the "Review rules" check (docs/apps/review-app.md). Its key is
    only in the API Worker. null: the check is pinned to the submission App, as before it existed.
  EOT
  type = object({
    id   = number
    slug = string
  })
  default = null
  validation {
    condition     = var.review_app == null || try(var.review_app.id > 0, false)
    error_message = "Set review_app to the review App's ID and slug (docs/apps/review-app.md)."
  }
}

variable "review_rules_required" {
  description = <<-EOT
    Require the "Review rules" check, posted by the review App (worker/src/review-rules.ts).
    Switch on only once the App is set up and the check is showing on pull requests, or nothing
    can merge.
  EOT
  type        = bool
  default     = false
}

variable "merge_queue" {
  description = "The merge queue on main."
  type = object({
    merge_method                      = string
    grouping_strategy                 = string
    max_entries_to_build              = number
    max_entries_to_merge              = number
    min_entries_to_merge              = number
    min_entries_to_merge_wait_minutes = number
    check_response_timeout_minutes    = number
  })
}

variable "code_scanning" {
  description = <<-EOT
    Block merges into main that add code scanning alerts: which tool, and from what level. Alerts:
    none, errors, errors_and_warnings, all. Security alerts: none, critical, high_or_higher,
    medium_or_higher, all. query_suite: CodeQL default setup's queries, "default" or "extended"
    (more security queries; set by the workflow, as the provider can't).
  EOT
  type = object({
    tool                      = string
    alerts_threshold          = string
    security_alerts_threshold = string
    query_suite               = string
  })
  validation {
    condition     = contains(["default", "extended"], var.code_scanning.query_suite)
    error_message = "query_suite is default or extended."
  }
}

variable "actions_policy" {
  description = <<-EOT
    GitHub Actions in the repository. allowed_actions: GitHub's own (actions/*, github/*) plus
    these owner/name@ref patterns, every one pinned to a commit SHA. workflow_token: the default
    GITHUB_TOKEN permission (read or write). outside_contributor_approval: which pull requests from
    outside the repository need a maintainer's approval before their workflows run
    (first_time_contributors_new_to_github, first_time_contributors, all_external_contributors).
  EOT
  type = object({
    allowed_actions              = list(string)
    workflow_token               = string
    outside_contributor_approval = string
  })
}

variable "immutable_releases" {
  description = "Lock each published release's tag and files, and have GitHub sign a release attestation for it. Set by the workflow (no provider resource)."
  type        = bool
}

variable "secret_scanning_non_provider_patterns" {
  description = "Also look for generic secrets (passwords, private keys, connection strings), not just known token formats."
  type        = bool
}

variable "secret_environments" {
  description = "GitHub environments that only jobs on main may use, with no admin bypass: the ones holding secrets, and github-pages (the site's deploys)."
  type        = set(string)
}

variable "approvers" {
  description = "Environments (from secret_environments) whose jobs wait for an approval, and the teams (from teams) who may give it."
  type        = map(list(string))
  default     = {}
}

# --- The site at Cloudflare ---------------------------------------------------------------------

variable "dns_records" {
  description = "The site's DNS records. name is \"@\" for the domain itself, else a subdomain."
  type = list(object({
    type    = string
    name    = string
    content = string
    proxied = optional(bool, false)
    ttl     = optional(number, 1)
    comment = optional(string)
  }))
}

variable "dmarc" {
  description = "The domain's DMARC policy (its _dmarc TXT record), or null to leave the record to Cloudflare."
  type        = string
  default     = null
  validation {
    condition     = var.dmarc == null || can(regex("^v=DMARC1; p=(none|quarantine|reject)(;|$)", var.dmarc))
    error_message = "Start with \"v=DMARC1; p=none|quarantine|reject\"."
  }
}

variable "caa_issuers" {
  description = "Certificate authorities that may issue certificates for the domain and its subdomains (CAA issue records). Empty: no CAA records."
  type        = list(string)
  default     = []
}

variable "security_headers" {
  description = "Response headers set on the site and the photos domain."
  type        = map(string)
}

variable "site_edge_cache_seconds" {
  description = "How long Cloudflare caches the site's pages."
  type        = number
}

# --- The AI Gateway -----------------------------------------------------------------------------

variable "ai_gateway" {
  description = "The AI Gateway in front of Workers AI (its name is AI_GATEWAY in worker/wrangler.jsonc)."
  type = object({
    id                   = string
    cache_seconds        = number
    requests_per_hour    = number
    daily_budget_dollars = number
  })
}

# --- Adopting what already exists ---------------------------------------------------------------

variable "adopt" {
  description = <<-EOT
    Import resources made before OpenTofu managed them (imports.tf). A new environment leaves this
    out and everything is created. GitHub has no lookup for rulesets, so their IDs are listed.
  EOT
  type = object({
    enabled                        = bool
    main_ruleset_id                = optional(number)
    submission_branches_ruleset_id = optional(number)
    # environment name → the ID of its "main" deployment branch policy
    deployment_policy_ids = optional(map(number), {})
    # repository variables that already existed (ones added later are created)
    actions_variables = optional(list(string), [])
  })
  default = { enabled = false }
}
