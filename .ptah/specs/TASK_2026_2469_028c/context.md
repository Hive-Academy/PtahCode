# Context — close out a merged task from caller PR evidence

## Request

`ptah_task_close_out` returns `{"status":"refused","reason":"Task must be valid and done."}`
for merged tasks, for example `TASK_2026_2438_653b` (PR 1763) and `TASK_2026_2444_0645`
(PR 1769, branch `feat/codex-multi-account`). Find the validation, find why valid merged
tasks fail, add a failing regression test, and make a merged task with PR evidence close out.

## Reproduction (this worktree, live host)

```
ptah_task_close_out { taskId: TASK_2026_2444_0645, workspaceRoot: <this worktree>,
                      branch: feat/codex-multi-account, prNumber: 1769 }
-> {"status":"refused","reason":"Task must be valid and done."}
```

## Finding 1 — the running app predates PR #1772 (primary cause of the symptom)

- The string `Task must be valid and done.` exists nowhere in the repository today.
  `git log -S` finds two commits: `3f13fb1d1d` (introduced it) and `6027949f63`
  (replaced it), and `6027949f63` is in `main` through merge `25c8ed7b41` (PR #1772).
- The current guard is `task-close-out.namespace.ts:151`, and its text is
  `Task must be valid and in progress, in review or done.`
- `CLOSE_OUT_STATUSES` is `in_progress`, `in_review`, `done`
  (`task-close-out.namespace.ts:6`), so `in_review` is already accepted.
- `ptah_task_get TASK_2026_2444_0645` reports `status: in_review`,
  `frontmatterValid: true`, `validationIssues: []`. `TASK_2026_2438_653b` has the same
  shape. Both carriers are valid.
- Conclusion: the host binary that answered the call was built before `6027949f63`.
  Code cannot cure a stale build. The user must rebuild and restart the desktop app.

## Finding 2 — caller PR evidence is discarded when a session link exists (real gap)

`closeOut` resolves exactly one branch (`task-close-out.namespace.ts:162-190`):

1. It takes the first recorded link that has both `worktreePath` and `branch`.
2. When such a link exists, the caller's `branch` argument is ignored.
3. It asks `getPrStatus` once for that one branch. Any answer other than `merged`
   refuses with `A merged PR could not be confirmed.`

A stale or unrelated session link therefore blocks a close-out that the caller's own
evidence proves. The caller passes `branch` and `prNumber` for exactly this case, and
the task holds a merged PR, yet close-out refuses. This gap survives the rebuild.

## Fix

Resolve the branch from candidates instead of from one link:

- Candidate order: the live link branch first, then the caller's `branch` when it differs.
  This keeps the recorded decision "prefer the live link branch over an explicit branch
  argument when both are present" (M4 test) for every case that already worked.
- Take the first candidate whose PR is `merged` with a number and a URL.
- Keep `worktreePath` and `linked: true` when the chosen branch belongs to a link;
  otherwise use the evidence-only path (`UNLINKED_WORKTREE_PATH`, `linked: false`,
  no worktree or branch removal).
- Keep the `in_progress` guard on the presence of a live link, not on the final
  `linked` flag, so no status eligibility changes.
- At most two `getPrStatus` calls per close-out.

## Out of scope

- Status eligibility (`CLOSE_OUT_STATUSES`) stays as merged in #1772.
- The automatic scan `task-pr-reconcile-scan.ts` keeps its own eligibility rules.
- Rebuilding or packaging the desktop app.
