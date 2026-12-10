# The GitHub repository's settings, rulesets, environments and variables.
#
# Not managed here: secrets (they'd be stored in the state), the GitHub Apps themselves, and the
# AI_ENABLED variable, which is a kill switch to flip by hand (worker/README.md).

locals {
  photos_host = "${var.photos_subdomain}.${var.zone_name}"
}

resource "github_repository" "site" {
  name         = var.github_repo
  visibility   = "public"
  homepage_url = "https://${var.zone_name}/"

  has_issues      = true
  has_projects    = false
  has_wiki        = false
  has_discussions = false

  # Pull requests merge with merge commits only: the "main" ruleset says so, so the repository
  # leaves the other methods allowed rather than saying it twice.
  allow_merge_commit = true
  allow_squash_merge = true
  allow_rebase_merge = true
  # The submission App's listing checks and photo moves merge themselves once CI passes.
  allow_auto_merge            = true
  allow_update_branch         = false
  delete_branch_on_merge      = true
  merge_commit_title          = "MERGE_MESSAGE"
  merge_commit_message        = "PR_TITLE"
  squash_merge_commit_title   = "COMMIT_OR_PR_TITLE"
  squash_merge_commit_message = "COMMIT_MESSAGES"
  web_commit_signoff_required = false

  security_and_analysis {
    secret_scanning {
      status = "enabled"
    }
    secret_scanning_push_protection {
      status = "enabled"
    }
    # Only when it's on: the provider doesn't read this block back while it's off, so a "disabled"
    # block showed as a change on every plan. To turn it off again after it's been on, set it off
    # in the repository's settings as well.
    dynamic "secret_scanning_non_provider_patterns" {
      for_each = var.secret_scanning_non_provider_patterns ? ["enabled"] : []
      content {
        status = "enabled"
      }
    }
  }

  archive_on_destroy = true
  lifecycle {
    prevent_destroy = true
  }
}

resource "github_repository_pages" "site" {
  repository = github_repository.site.name
  build_type = "workflow"
  cname      = var.zone_name
}

resource "github_repository_vulnerability_alerts" "site" {
  repository = github_repository.site.name
  enabled    = true
}

resource "github_repository_dependabot_security_updates" "site" {
  repository = github_repository.site.name
  enabled    = true
}

# --- GitHub Actions -----------------------------------------------------------------------------

resource "github_actions_repository_permissions" "site" {
  repository           = github_repository.site.name
  enabled              = true
  allowed_actions      = "selected"
  sha_pinning_required = true

  allowed_actions_config {
    github_owned_allowed = true
    verified_allowed     = false
    patterns_allowed     = var.actions_policy.allowed_actions
  }
}

resource "github_workflow_repository_permissions" "site" {
  repository                       = github_repository.site.name
  default_workflow_permissions     = var.actions_policy.workflow_token
  can_approve_pull_request_reviews = false
}

# The approval rule for outside contributors has no provider resource yet: the Infrastructure
# workflow sets it from this output after each apply.

# main: pull requests only, merge commits only, through the merge queue, with CI passing and no new
# serious code scanning alerts.
resource "github_repository_ruleset" "main" {
  name        = "main"
  repository  = github_repository.site.name
  target      = "branch"
  enforcement = "active"

  conditions {
    ref_name {
      include = ["~DEFAULT_BRANCH"]
      exclude = []
    }
  }

  # Admins can merge a pull request without the checks in an emergency, but can't push directly.
  bypass_actors {
    actor_id    = 5 # the Repository admin role
    actor_type  = "RepositoryRole"
    bypass_mode = "pull_request"
  }
  # Nothing else: the submission App proposes its listing checks and photo moves as pull requests
  # like everyone else, and the scope check keeps them to data.

  rules {
    deletion         = true
    non_fast_forward = true
    # Every commit that lands on main is signed: people's with their own keys, merge commits and the
    # App's (createCommitOnBranch, the contents API) by GitHub. docs/apps/submission-app.md.
    required_signatures = true

    pull_request {
      allowed_merge_methods             = [lower(var.merge_queue.merge_method)]
      dismiss_stale_reviews_on_push     = false
      require_code_owner_review         = false
      require_last_push_approval        = false
      required_approving_review_count   = 0
      required_review_thread_resolution = false
    }

    required_status_checks {
      strict_required_status_checks_policy = false
      dynamic "required_check" {
        for_each = var.required_checks
        content {
          context        = required_check.value
          integration_id = 15368 # GitHub Actions
        }
      }
      # Posted by the review App, never by a workflow or the submission App: neither can fake it.
      dynamic "required_check" {
        for_each = var.review_rules_required ? ["Review rules"] : []
        content {
          context        = required_check.value
          integration_id = var.review_app != null ? var.review_app.id : var.submission_app.id
        }
      }
    }

    required_code_scanning {
      required_code_scanning_tool {
        tool                      = var.code_scanning.tool
        alerts_threshold          = var.code_scanning.alerts_threshold
        security_alerts_threshold = var.code_scanning.security_alerts_threshold
      }
    }

    merge_queue {
      merge_method                      = var.merge_queue.merge_method
      grouping_strategy                 = var.merge_queue.grouping_strategy
      max_entries_to_build              = var.merge_queue.max_entries_to_build
      max_entries_to_merge              = var.merge_queue.max_entries_to_merge
      min_entries_to_merge              = var.merge_queue.min_entries_to_merge
      min_entries_to_merge_wait_minutes = var.merge_queue.min_entries_to_merge_wait_minutes
      check_response_timeout_minutes    = var.merge_queue.check_response_timeout_minutes
    }
  }

  lifecycle {
    prevent_destroy = true
  }
}

# Only the submission App may create its own branches: submissions, the daily listing checks
# (worker/src/checks.ts), photo moves (.github/workflows/photos.yml) and /verify's slimmed commits
# (.github/workflows/slim.yml).
resource "github_repository_ruleset" "submission_branches" {
  name        = "App branches"
  repository  = github_repository.site.name
  target      = "branch"
  enforcement = "active"

  conditions {
    ref_name {
      include = [for prefix in local.app_branch_prefixes : "refs/heads/${prefix}/**/*"]
      exclude = []
    }
  }

  bypass_actors {
    actor_id    = var.submission_app.id
    actor_type  = "Integration"
    bypass_mode = "always"
  }

  rules {
    creation = true
  }
}

# Branch names: a new branch must start with one of the agreed prefixes, the App's or the
# tools' (Dependabot, the merge queue). Anyone, admins included, gets an error pushing any other
# name; existing branches are left alone.
#
# Patterns end in /**/*, not /**: GitHub matches them like fnmatch with paths, where a trailing **
# is one level only. "dependabot/**" would allow dependabot/x but refuse Dependabot's real
# branches (dependabot/npm_and_yarn/x) and the merge queue's (gh-readonly-queue/main/pr-1-<sha>).
locals {
  # verified/: /verify builds a slimmed commit there before moving the pull request's branch to it
  # (scripts/verify-slim.ts); from PR 7 of docs/submission-store.md, fork replacements too.
  app_branch_prefixes  = ["submission", "checks", "photos", "verified"]
  tool_branch_prefixes = ["dependabot", "gh-readonly-queue"]
}

resource "github_repository_ruleset" "branch_names" {
  name        = "branch names"
  repository  = github_repository.site.name
  target      = "branch"
  enforcement = "active"

  conditions {
    ref_name {
      include = ["~ALL"]
      exclude = concat(
        ["~DEFAULT_BRANCH"],
        [for prefix in concat(var.branch_prefixes, local.app_branch_prefixes, local.tool_branch_prefixes) : "refs/heads/${prefix}/**/*"],
      )
    }
  }

  rules {
    creation = true
  }
}

# Who may push to which branches. People's branches (feature/, fix/, ...) are the maintainers'
# alone, and the App's (submission/, checks/, photos/) the App's and the maintainers'. The "Review
# rules" check passes the self-merging checks/ and photos/ without a review. And a reviewer who
# could push to a submission branch could approve their own commits on it (the App is its author,
# so they wouldn't count as the author). Reviewers set verification with /verify (the App commits
# it), suggest other edits in their review, or open a pull request from a fork.
resource "github_repository_ruleset" "who_pushes" {
  name        = "who pushes"
  repository  = github_repository.site.name
  target      = "branch"
  enforcement = "active"

  conditions {
    ref_name {
      include = [for prefix in concat(var.branch_prefixes, local.app_branch_prefixes) : "refs/heads/${prefix}/**/*"]
      exclude = []
    }
  }

  bypass_actors {
    actor_id    = github_team.teams["maintainers"].id
    actor_type  = "Team"
    bypass_mode = "always"
  }
  bypass_actors {
    actor_id    = 5 # the Repository admin role
    actor_type  = "RepositoryRole"
    bypass_mode = "always"
  }
  bypass_actors {
    actor_id    = var.submission_app.id
    actor_type  = "Integration"
    bypass_mode = "always"
  }

  rules {
    creation = true
    update   = true
  }
}

# Dependabot's branches are Dependabot's: nobody else may create them or add commits to them, so
# a pull request from dependabot/ only ever holds Dependabot's changes (and a maintainer's fixes).
resource "github_repository_ruleset" "dependabot_branches" {
  name        = "Dependabot branches"
  repository  = github_repository.site.name
  target      = "branch"
  enforcement = "active"

  conditions {
    ref_name {
      include = ["refs/heads/dependabot/**/*"]
      exclude = []
    }
  }

  bypass_actors {
    actor_id    = 29110 # Dependabot (GitHub's own App)
    actor_type  = "Integration"
    bypass_mode = "always"
  }
  bypass_actors {
    actor_id    = github_team.teams["maintainers"].id
    actor_type  = "Team"
    bypass_mode = "always"
  }
  bypass_actors {
    actor_id    = 5 # the Repository admin role
    actor_type  = "RepositoryRole"
    bypass_mode = "always"
  }

  rules {
    creation = true
    update   = true
  }
}

# Release tags (v2026.12.10.1, …; .github/workflows/release.yml). Only workflows may create them:
# a deploy trusts only files attested by release.yml on main, but a stray tag would still upset the
# numbering and the release notes. And nobody, admins included, may move or delete one, so a tag
# always names the commit its release was built from. Immutable releases (immutable_releases,
# set by the workflow) also lock each published release's tag and files.
resource "github_repository_ruleset" "release_tags_created" {
  name        = "release tags: created by workflows"
  repository  = github_repository.site.name
  target      = "tag"
  enforcement = "active"

  conditions {
    ref_name {
      include = ["refs/tags/v*"]
      exclude = []
    }
  }

  bypass_actors {
    actor_id    = 15368 # GitHub Actions: release.yml's GITHUB_TOKEN
    actor_type  = "Integration"
    bypass_mode = "always"
  }

  rules {
    creation = true
  }
}

resource "github_repository_ruleset" "release_tags_kept" {
  name        = "release tags: never moved or deleted"
  repository  = github_repository.site.name
  target      = "tag"
  enforcement = "active"

  conditions {
    ref_name {
      include = ["refs/tags/v*"]
      exclude = []
    }
  }

  rules {
    update   = true
    deletion = true
  }
}

# Environments holding secrets: only jobs on main can use them, and admins can't bypass that.
resource "github_repository_environment" "secrets" {
  for_each = var.secret_environments

  repository        = github_repository.site.name
  environment       = each.key
  can_admins_bypass = false
  # Whoever started a run may approve it: with one maintainer, nobody else could. The approval is a
  # pause to read the plan before anything changes.
  prevent_self_review = false

  dynamic "reviewers" {
    for_each = contains(keys(var.approvers), each.key) ? [var.approvers[each.key]] : []
    content {
      teams = [for team in reviewers.value : github_team.teams[team].id]
    }
  }

  deployment_branch_policy {
    protected_branches     = false
    custom_branch_policies = true
  }

  lifecycle {
    prevent_destroy = true
  }
}

resource "github_repository_environment_deployment_policy" "secrets_main" {
  for_each = var.secret_environments

  repository     = github_repository.site.name
  environment    = github_repository_environment.secrets[each.key].environment
  branch_pattern = "main"
}

# Repository variables the workflows read (not secret). AI_ENABLED is left out: it's the kill switch.
locals {
  actions_variables = {
    CLOUDFLARE_ACCOUNT_ID = var.cloudflare_account_id
    SUBMIT_APP_ID         = tostring(var.submission_app.id)
    SUBMIT_APP_CLIENT_ID  = var.submission_app.client_id
    SUBMIT_APP_SLUG       = var.submission_app.slug
    SIGNIN_CLIENT_ID      = var.signin_app.client_id
    MIN_ACCOUNT_DAYS      = tostring(var.worker_settings.min_account_days)
    DAILY_LIMIT           = tostring(var.worker_settings.daily_limit)
    HOURLY_LIMIT          = tostring(var.worker_settings.hourly_limit)
    AI_ENABLED            = var.worker_settings.ai_enabled ? "1" : "0"
    EMAIL_ENABLED         = var.worker_settings.email_enabled ? "1" : "0"
    CONTACT_EMAIL         = var.contact_email
    PHOTOS_URL            = "https://${local.photos_host}"
  }
}

resource "github_actions_variable" "repo" {
  for_each = local.actions_variables

  repository    = github_repository.site.name
  variable_name = each.key
  value         = each.value
}

# --- Teams ----------------------------------------------------------------------------------------

resource "github_team" "teams" {
  for_each = var.teams

  name        = each.key
  description = each.value.description
  privacy     = "closed"
}

resource "github_team_membership" "people" {
  for_each = merge([for team, t in var.teams : merge(
    { for u in t.maintainers : "${team}/${u}" => { team = team, user = u, role = "maintainer" } },
    { for u in t.members : "${team}/${u}" => { team = team, user = u, role = "member" } },
  )]...)

  team_id  = github_team.teams[each.value.team].id
  username = each.value.user
  role     = each.value.role
}

resource "github_team_repository" "teams" {
  for_each = var.teams

  team_id    = github_team.teams[each.key].id
  repository = github_repository.site.name
  permission = each.value.repository_permission
}

# Report pull requests, and where each came from. Set by the bots (the Worker, /verify), never asked
# of contributors: a fork's author can't label a pull request. Labels only describe: anyone with
# triage access can change them, so nothing that decides what merges reads them.
resource "github_issue_label" "submission" {
  repository  = github_repository.site.name
  name        = "submission"
  color       = "ededed"
  description = "A new report"
}

resource "github_issue_label" "from_website" {
  repository  = github_repository.site.name
  name        = "from website"
  color       = "c5def5"
  description = "Sent through the website's form"
}

resource "github_issue_label" "from_fork" {
  repository  = github_repository.site.name
  name        = "from fork"
  color       = "d4c5f9"
  description = "A fork's pull request, replaced by /verify (verified/<N>)"
}

# On pull requests /verify has slimmed (.github/workflows/slim.yml).
resource "github_issue_label" "verified" {
  repository  = github_repository.site.name
  name        = "verified"
  color       = "0e8a16"
  description = "Slimmed by /verify: full photos in R2, previews in git"
}
