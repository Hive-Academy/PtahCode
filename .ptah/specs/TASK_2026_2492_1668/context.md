# TASK_2026_2492_1668 - Sync release branches through a pull request

Worktree: `F:\My Apps\PtahCode\.claude-worktrees\sync-release-branch-pr`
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

Restructure only `.github/workflows/sync-release-branch.yml`:

1. Push the built commit (or main itself for a fast-forward) to a throwaway
   `sync/release-<target>-<run_id>-<run_attempt>` branch instead of `release/<target>`.
2. Open a PR into `release/<target>` titled
   `chore(release): resync release/<target> with main`.
3. Merge it with method `merge` and that subject only when `trigger_pipeline` is true;
   with `trigger_pipeline=false`, open the PR (left open) and stop.
4. Keep the fail-closed / discard semantics of #1662 and the pinned-main-SHA
   verification of #1665.
5. Document the token assumption the merge relies on.

Nothing else in the repository changes.

## Verification done locally

- `js-yaml` parses the workflow; all 8 `run:` blocks pass `bash -n`.
- The sync step (unchanged except its final push) was exercised against real throwaway
  git repositories in Git Bash - 21 checks across 7 scenarios: fast-forward, already at
  main, same tree with different history, release-only drift (fail closed), discard
  rebuild, real conflict (fail closed), identical trees after both sides changed.
- No workflow/scripts test exists for GitHub Actions YAML in this repository
  (`test:scripts` covers `scripts/` only; nothing there reads `.github/workflows`).

## What only a real dispatch can verify

- That `RELEASE_TOKEN` can merge (ruleset bypass via `--admin`, or auto-merge after a
  review), and the exact ruleset requirements on `release/*`.
- That `gh pr merge --auto --subject` is accepted by the installed gh.
- Whether the merge push triggers deploy-docs / deploy-landing (assumed: yes, it is a
  PAT push), and that publish-electron skips the `chore(release):` merge subject.
- That the release branch's tree equals main's after the merge (the workflow checks it,
  but it cannot run here).

Recorded in decisions.md and the PR body.
