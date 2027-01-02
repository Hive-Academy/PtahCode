# Context: TASK_2027_045_7c1e

## Problem (user report, 2027-01-02)

With Codex or Antigravity as the main provider, the Previous sessions list does not tell the
providers apart, and the rows contradict each other, above all when a plan limit runs out while
many sessions run. Subscription and limit state then loads wrong.

## Scope (user chose "all 5 causes")

Causes found by a read-only study of main at 5d6593830b (the study report is private, in the
worktree's git-ignored `.ptah/tmp/sessions-provider-investigation.md`):

1. High: after a worktree is removed, the list looks for the transcript under the workspace root,
   so worktree sessions show a false "transcript expired".
2. High: when a session's limit owner is unknown (for example after a lookup timeout), the UI shows
   the active provider's account and limits for it.
3. Medium: session rows show no provider badge (Claude, Codex, Antigravity). The list sends only
   `providerId` and `accountProfileId` and drops runtime and native binding.
4. Medium: a Codex limit error in chat is not written to the limit ledger (rate-limit window updates
   are); Antigravity prompt errors are skipped too.
5. Low: "Reconciliation required" child-start cards have no Dismiss action.

Out of scope: worktree children sent to the global provider (fixed by #2286, merged).

## Acceptance

- Each cause has a failing test first, then the fix.
- An unknown limit owner shows "unknown", never another provider's values.
- Rows show the provider with brand art from the existing icon system, in both themes.
- Electron captures of the Previous sessions dialog in both themes, before and after.
