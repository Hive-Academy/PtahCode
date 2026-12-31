# TASK_2026_2492_1668 - Sync release branches through a pull request

Branch: `ci/sync-release-branch-pr` (from `main` @ 678d8d6f6b)
Type: DEVOPS
Issue: #1668 - ci(sync-release-branch): open a PR into release/* instead of pushing

## Problem

`sync-release-branch.yml` builds the correct sync commit (main's tree, release tip as
first parent) and pushes it straight to `release/<target>`. The `release` ruleset
(id 14467202) requires a pull request and `GITHUB_TOKEN` cannot bypass it, so the push
is rejected with GH013 ("Changes must be made through a pull request") - run
47395045729 built the right commit for target=electron, discard=true, and still failed.
`release/electron` was then synced by hand through PR #1667.

## Scope

Restructure `.github/workflows/sync-release-branch.yml` (and teach the `prepare` job of
`publish-electron.yml` to decide a push by its merged pull request, see item 3):

1. Push the built commit (or main itself for a fast-forward) to a throwaway
   `sync/release-<target>-<run_id>-<run_attempt>` branch instead of `release/<target>`.
2. Open a PR into `release/<target>` titled
   `chore(release): resync release/<target> with main @ <10-char main SHA>`.
3. Stop there: the workflow only OPENS the pull request. It never merges (no
   administrator bypass, no auto-merge, no merge step), never pushes to `release/*`, and
   never dispatches `publish-electron`, `deploy-docs`, `deploy-landing` or any store
   workflow. A person merges the PR by hand after review and
   starts the Publish Electron workflow by hand. Merging does not start a publish run:
   the new `gate` job of `publish-electron.yml` looks up the pull request of the pushed
   commit and ends the run without publishing for a merge of a sync PR (this repository,
   base `release/electron`, head `sync/release-electron-<n>-<n>`). It never reads the commit
   message. A failed or unclear lookup stops the run with an error. The `trigger_pipeline`
   and `bump` inputs are removed.
4. Keep the fail-closed / discard semantics of #1662 and the pinned-main-SHA
   verification of #1665.
5. Close superseded sync PRs of the same target and close them after opening the
   new one (branches are left and listed in the summary), only those this workflow opened itself (same repository, opened by the Actions
   bot, exact generated branch form; a look-alike from anyone else stops the run, and a
   failed close fails the run), so an older sync PR cannot be merged after a newer one.
6. Least privilege: checkout and the sync-branch push use the default `GITHUB_TOKEN`
   with `persist-credentials: false`; the PR is created with the same token and no
   repository secret is read. The job carries `contents: write` and `pull-requests: write` only,
   and runs only in `Hive-Academy/PtahCode`.
7. Document what merging the PR starts, in the PR body and the step summary.

Besides the two workflow files, the repository changes only by the spec below and its entry
in `tools/ci/whole-tree-specs.mjs`.

## Verification done locally

- The workflow parses as YAML and every `run:` block passes `bash -n`.
- `grep -nE -- '--admin|--auto|gh workflow run|publish-electron'` on the workflow matches
  only comments that explain the absence.
- The sync step (unchanged except for how git is authenticated) was exercised against real
  throwaway git repositories in an earlier revision of this task: fast-forward, already at
  main, same tree with different history, release-only drift (fail closed), discard
  rebuild, real conflict (fail closed), identical trees after both sides changed.
- `apps/ptah-electron/src/config/sync-release-branch.spec.ts` (a whole-tree spec) runs the
  sync step on real git repositories, the closing step and the PR creation against stub
  `gh` commands, and the real `gate` lookup step against a stub `gh` with real `jq`
  (sync PR, ordinary PR, no PR, several, API error, fork with a sync name, edited
  title, retry), and checks that every later job needs the gate.

## What only a real dispatch can verify

- The `gate` lookup itself: that `commits/{sha}/pulls` returns the merged sync PR for the
  merge commit of a real push to `release/electron`. Read-only calls for past merges
  (#2242, #1667) returned exactly their own PR with `merge_commit_sha` equal to the commit.

- That `GITHUB_TOKEN` can create a pull request into `release/*` (the repository setting is
  on; no workflow runs on such a PR).
- That `GITHUB_TOKEN` (`contents: write`) may push the throwaway `sync/*` branch when the
  synced tree changes files under `.github/workflows/`. A token without the `workflows`
  permission can be refused for such a push. If it is, the failure is loud and the push
  step must use `RELEASE_TOKEN` (documented fallback; a person decides).
- That the release branch's tree equals main's after a person merges the PR (the PR head is
  verified against the pinned main SHA before the PR is opened).

Recorded in decisions.md and the PR body.
