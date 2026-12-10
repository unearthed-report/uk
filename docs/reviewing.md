# Reviewing

For members of the `submission-reviewers` and `response-reviewers` teams, and for maintainers. You
approve evidence before it's published. Your approval is what lets a pull request merge.

## What your approval covers

The required **Review rules** check ([worker/src/review-rules.ts](../worker/src/review-rules.ts))
decides whose approval counts, from [.github/CODEOWNERS](../.github/CODEOWNERS):

| Team | Can approve |
|---|---|
| `submission-reviewers` | `data/listings/`, `data/products/`, `data/reports/`, `data/sellers/` |
| `response-reviewers` | `data/responses/`, `data/corrections.yaml` |
| `maintainers` | everything, including code, workflows and `infra/` |

- **Only approvals of the latest commit count.** If someone pushes after you approve, approve again.
- **"Request changes" holds the pull request** until you approve or dismiss your review.
- **A pull request that also touches something outside your folders** still needs a maintainer. The check lists what's missing. "Pull request scope" stops data and code mixing anyway.
- **You can't approve your own pull request.**

**Labels say where a report came from.** The bots set them; contributors can't. `submission` is a new report; `from website` was sent through the form; `from fork` is a fork's pull request that `/verify` replaced (on a `verified/<N>` branch); `verified` means `/verify` has slimmed it. They only describe: anyone with triage access can change a label, so nothing that decides what merges reads them.

**Working on changes yourself:** open pull requests from a fork. Only maintainers and the App may push branches in the repository. You can still push to a website submission's `submission/` branch to fix it up.

## Reviewing a website submission

Submissions arrive as pull requests from `unearthed-report[bot]`, on a `submission/<id>` branch, labelled `submission`. Open the **Files changed** tab and the photos. Check:

1. **Each finding is plainly shown by its photos.** "Plastic earth pin": can you see the pin? If you're unsure, ask the submitter for another photo in a comment.
2. **Each passed check is shown too**, for a "checked: no problems found" report. It must never say or suggest the product is *safe*: only that these checks found nothing wrong on this unit.
3. **The checks were made unplugged,** and nothing was taken apart beyond the plug top and covers meant to be opened.
4. **Nothing private shows.** Look at every photo:
   - names, addresses, order numbers, emails or phone numbers on labels and screenshots;
   - faces, or the inside of someone's home.

   If anything private shows, don't merge it: ask for a new photo, or remove it from the pull request. If a private photo is already published, see [When things go wrong](runbook.md#a-private-photo-is-published).

   A report's `video` (a YouTube link) needs the same checks: watch all of it, with the sound on (a voice can name someone, or say where they live), and check it shows what its caption says. It stays on YouTube, so its owner can change or delete it after review; if it's later swapped for something else, remove the `video` with a correction.
5. **The words are plain facts.** "The earth pin is plastic" is a fact; "this seller is a crook" isn't. Edit it, or ask the submitter to.
6. **The listing, product and seller are right.** Search the site for the product before accepting a new one. The pull request lists possible matches.
7. **Set the verification level.** Comment on the pull request:
   - `/verify`: **reviewed**. You've checked the evidence.
   - `/verify corroborated <note>`: two or more independent buyers reported it. Maintainers don’t test products.
   - `/verify official <source>`: a recall, Trading Standards action, or removal citing safety.

   A 👀 on your comment, within seconds, means the bot has picked it up; it reacts or replies again when it's done. No 👀 after a minute: check the *Verify command* run in Actions. The App commits the level to the pull request, and CI runs again.

   On a maintainer's pull request (a branch in this repository) that adds full-size photos, any level but `pending` also **slims** it: the full photos go to R2, and the branch becomes one new commit on top of `main` with previews in their place. The bot replies with links to the full photos and labels it `verified`. Approve that new commit: approvals of earlier ones don't count. If `main` has changed a file the pull request touches, it asks for the branch to be updated first. If anything is pushed after that, comment `/verify` again.

   On a **fork's** pull request (most contributors'), **approve first, then comment `/verify`**. The bot works only from the commit you approved; if more was pushed since, it asks you to approve the latest commit. It opens a **replacement pull request** from that commit, on a `verified/<N>` branch, with any full photos slimmed and the level set, crediting the contributor; then it closes the original with a link. Approve the replacement as well (step 8): check its diff is the original's, with previews in place of photos, and that it takes nothing away that `main` has. If `main` has changed a file the pull request touches, the bot asks the contributor to update their branch first; approve and comment `/verify` again once they have. `/verify pending` does nothing on a fork.

   Before it stores anything, `/verify` removes every full photo's metadata (location included) and makes it upright, at most 2000px and a JPEG, as `npm run images:normalise` does. On a fork, each new report's folder is renamed to `<date>-<four letters>` (the date the pull request was opened, a name free on `main`), with `submitted:` set to that date and `submitted_by:` to the pull request's author (or left `anonymous`); any `hero_photo` or `hero_video` that pointed at the old name is updated. The replacement's title is `Report <name>: <product> (from @<author>)`. It refuses, saying why, if a file name has a space or a hidden character (GitHub's website can leave one in a typed name), a photo the report lists is missing, a photo isn't listed in the report, or a small photo still has metadata. A full-size photo that isn't a JPEG (a PNG screenshot, say) is stored as one, renamed `<name>.jpg` everywhere the report uses it; the replacement's description lists each rename.

   If a replacement needs more than a small fix, close it, ask the contributor to update their pull request, reopen theirs, approve it and comment `/verify` again. A maintainer can push a small fix to the `verified/<N>` branch; it needs approving like any other push. If a `verified` pull request closes without merging, its full photos are deleted from R2 a week later.
8. **Approve** (Review changes → Approve), and turn on auto-merge. The merge queue merges it once every check passes. In the merge queue, *Validate data* refuses a report still `pending` and a photo with no `sha256` or bigger than a preview, so nothing merges without `/verify`: if the bot is down, the pull request waits.

**A second pair of eyes (optional):** in Claude Code, `/review-report <PR number>` ([.claude/skills/review-report/](../.claude/skills/review-report/SKILL.md)) reads the report, looks at its photos, runs the checks and drafts questions for the submitter. It only advises: it never approves, comments or runs `/verify`, and it isn't a privacy check. You still look at every photo yourself.

**Not sure?** Leave a comment and don't approve. A maintainer can decide. Never merge something you have doubts about: it's published, under our name, about a real business.

## Reviewing a seller's response or a correction

For `response-reviewers`. These arrive as issues from the correction form; whoever handles one turns it into a pull request, which you review.

- **Publish responses unedited**, as `data/responses/<YYYY-MM-DD-who>.md`, with `about:` listing what they concern.
- **Set `verified_sender: true` only when you've confirmed who sent it,** for example a reply from the seller's own domain.
- **Log every factual correction** in `data/corrections.yaml`, and fix the record it's about.
- **Complaints and change requests come only through the correction form.** `contact@` isn't for anything about products.

## Never

- **Call a product "safe"** or "certified", or suggest Unearthed has tested it.
- **Contact a seller,** or promise a submitter anything on Unearthed's behalf.
- **Approve something you haven't looked at** because the checks are green. The checks only cover the format.
