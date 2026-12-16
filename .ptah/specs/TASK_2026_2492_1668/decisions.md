# Decisions - TASK_2026_2492_1668

Issue #1668 asks for the PR-based release sync. The issue settles the shape; these are
the sub-decisions it left open, plus the assumptions only a real dispatch can confirm.

| # | Decision | Evidence | Reversible |
|---|---|---|---|
| D1 | With `trigger_pipeline=false` the PR is **left open**, not closed. | The input exists to "only open the pull request": a closed PR would hide the proposed sync and orphan its branch, and a later manual merge is the documented path. The issue allows either and asks for it to be documented. | Yes (close it by hand or change one line) |
| D2 | Sync branch is `sync/release-<target>-<run_id>-<run_attempt>`, not the issue's `<run_id>` alone. | A re-run keeps `run_id` but increments `run_attempt`; `git commit-tree` stamps a new time, so the rebuilt commit would be a non-fast-forward push over the old branch, and this workflow never force pushes. | Yes (drop the suffix and force-push, which the workflow forbids) |
| D3 | Git push, PR creation and the merge all run with `RELEASE_TOKEN` (the token publish-electron already uses for `gh pr create`), not `GITHUB_TOKEN`. | Issue: "GITHUB_TOKEN cannot bypass [the ruleset]"; `publish-electron.yml:141,612,616` proves RELEASE_TOKEN has repo git + PR API access. `GITHUB_TOKEN` stays only for the `gh workflow run` dispatch (`actions: write`). | Yes |
| D4 | Merge is attempted as `gh pr merge <n> --merge --admin --match-head-commit <sha> --subject "<subject>"`; on refusal it falls back to `--auto` with the same subject and polls up to 5 minutes, then fails closed. | Issue: "Prefer `gh pr merge --merge --admin` if the token allows, or an equivalent auto-merge path". `--admin` needs ruleset bypass; `--auto` needs the ruleset's review to arrive. Failing closed leaves the PR open instead of hanging the job. | Yes |
| D5 | The merge subject is passed explicitly (`--subject "chore(release): resync release/<target> with main"`), not taken from GitHub's default `Merge pull request #N ...`. | Issue requires that exact subject; publish-electron's prepare skips a `chore(release):` head commit, and docs/landing have no guard, so the subject is what decides which push triggers fire. | Yes |
| D6 | The explicit pipeline dispatch stays for every target after a confirmed merge (and when there is nothing to sync), unchanged from today. | The merge push is assumed to trigger docs/landing, but that depends on the merge token; the dispatch is the guaranteed path and `deploy-docs`/`deploy-landing` serialize duplicates with `concurrency: cancel-in-progress`. Removing it would silently stop deploys if the assumption is wrong. | Yes |
| D7 | When the release branch already carries main's tree (only its history differs), the workflow reports nothing to sync instead of opening a PR. | The PR would have an empty diff; a merge of it would be a no-op commit. This is exactly the state a previous sync leaves behind. | Yes |
| D8 | After a merge, the release branch's tree is re-checked against the **pinned** main SHA from the start of the run, then the sync branch is deleted. | #1665: verify against the pinned SHA, not a moving `main`. Deleting the merged branch keeps the sync/ namespace from growing. | Yes |
| D9 | Job timeout 10 -> 15 minutes. | The bounded 5-minute auto-merge poll plus the sync itself can exceed 10. | Yes |

## Assumptions a real dispatch must confirm

1. **Merge authority.** `RELEASE_TOKEN` either belongs to an actor with bypass on the
   `release` ruleset (so `--admin` merges), or the PR can get its required review and
   auto-merge fires (repository auto-merge must be enabled). Nothing local can prove
   which; the workflow fails closed and leaves the PR open if neither works.
2. **`gh pr merge --auto --subject`** is accepted by the gh shipped on the runner
   (gh 2.100.0 here accepts `--auto` and `--subject` as flags, but only a live call
   proves the combination).
3. **Push triggers.** A merge push made with a PAT fires deploy-docs / deploy-landing
   (no head-commit guard) and publish-electron skips the `chore(release):` merge
   subject. If the merge token does not trigger workflows, the explicit dispatch still
   covers all three targets.
4. **Ruleset requirements.** The `release` ruleset may require checks that never run on
   PRs into release/* (ci.yml only runs on PRs to main); auto-merge would then wait
   until the poll deadline.

## Local verification (not a dispatch)

- `js-yaml` parses the workflow; all 8 `run:` blocks pass `bash -n` (WSL bash 5.2).
- The sync step was run against real throwaway git repositories in Git Bash: 7
  scenarios / 21 assertions, all passing - fast-forward, already-at-main,
  same-tree-different-history, release-only drift fails closed, discard rebuild
  produces main's tree with the release tip as first parent, real conflict fails
  closed, identical trees after both sides changed.
