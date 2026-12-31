# Decisions - TASK_2026_2492_1668

Issue #1668 asks for the PR-based release sync. The issue settles the shape; these are
the sub-decisions it left open, plus the assumptions only a real dispatch can confirm.

| # | Decision | Evidence | Reversible |
|---|---|---|---|
| D1 | The workflow only opens the PR. It never merges, never pushes to `release/*`, never dispatches a deploy/publish/store workflow. `trigger_pipeline` and `bump` are removed. | Project owner decision for the review of PR #1886 (findings F1-F3): a merge with administrator rights, an auto-merge fallback and a chained `publish-electron` dispatch let one click reach the Store secret. The owner merges by hand and starts Publish Electron by hand. | Yes (re-add a separate, manually started workflow) |
| D2 | Sync branch is `sync/release-<target>-<run_id>-<run_attempt>`, not the issue's `<run_id>` alone. | A re-run keeps `run_id` but increments `run_attempt`; `git commit-tree` stamps a new time, so the rebuilt commit would be a non-fast-forward push over the old branch, and this workflow never force pushes. | Yes |
| D3 | Checkout and the push of the sync branch use the default `GITHUB_TOKEN` with `persist-credentials: false` (git gets an in-memory `http.extraheader` through `GIT_CONFIG_*` in `GITHUB_ENV`, masked). `RELEASE_TOKEN` is passed only to the `gh pr` step that creates the PR. | Review finding F4. A PR created with `GITHUB_TOKEN` does not trigger `pull_request` workflows, so the ruleset's required checks would not run; that is why the one PR step keeps `RELEASE_TOKEN`. A `GITHUB_TOKEN` push to `sync/*` also triggers no other workflow. | Yes |
| D4 | Superseded sync PRs are closed (and their branches deleted) by a step that runs before the new PR is opened, using `GITHUB_TOKEN`. It only touches same-repo PRs into `release/<target>` whose head starts with `sync/release-<target>-`, other than the current run's branch. It also runs when there is nothing to sync. | Review finding F5: each run has a new branch, so old PRs would pile up pinned to older main SHAs, and merging an old one after a newer one would move `release/<target>` back. | Yes |
| D5 | Workflow permissions are `contents: read`; the single job has `contents: write` and `pull-requests: write` and `if: github.repository == 'Hive-Academy/PtahCode'`. No `actions: write`. | Review finding F6. `actions: write` was only needed for the dispatch, which is gone. | Yes |
| D6 | The PR title carries the pinned main SHA: `chore(release): resync release/<target> with main @ <10-char SHA>`. | Review finding F5 (state the pinned SHA so a stale PR is recognizable). | Yes |
| D7 | When the release branch already carries main's tree (only its history differs), the workflow reports nothing to sync instead of opening a PR. | The PR would have an empty diff; a merge of it would be a no-op commit. This is exactly the state a previous sync leaves behind. | Yes |
| D8 | The PR head is verified against the **pinned** main SHA from the start of the run before the PR is opened. The post-merge check, the merged-branch deletion and the open-PR-report-with-merge-hint are removed with the merge step. | #1665: verify against the pinned SHA, not a moving `main`. After a hand merge nothing in this workflow runs. | Yes |
| D9 | Job timeout stays 15 minutes. | The 5-minute auto-merge poll is gone; 15 is more than needed but changing it is out of scope. | Yes |

## Assumptions a real dispatch must confirm

1. **PR creation authority.** `RELEASE_TOKEN` can create a pull request into `release/*`.
2. **Sync-branch push with `GITHUB_TOKEN`.** If the synced tree changes files under
   `.github/workflows/`, GitHub can refuse a push by a token without the `workflows`
   permission, and `GITHUB_TOKEN` cannot have it. The run would fail visibly at the push;
   the fallback is `RELEASE_TOKEN` for that push, a decision for the project owner.
3. **Ruleset requirements.** The `release` ruleset may require checks that never run on PRs
   into release/* (ci.yml only runs on PRs to main); a person decides how to merge.

## Local verification (not a dispatch)

- The workflow parses as YAML and every `run:` block passes `bash -n`.
- `grep -nE -- '--admin|--auto|gh workflow run|publish-electron'` on the workflow matches
  only comments that explain the absence.
- In an earlier revision, the sync step was run against real throwaway git repositories in Git Bash: 7
  scenarios / 21 assertions, all passing - fast-forward, already-at-main,
  same-tree-different-history, release-only drift fails closed, discard rebuild
  produces main's tree with the release tip as first parent, real conflict fails
  closed, identical trees after both sides changed.
