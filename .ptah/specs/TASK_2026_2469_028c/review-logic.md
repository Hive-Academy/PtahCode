# Logic review — TASK_2026_2469_028c (candidate branches in `closeOut`)

VERDICT: REVISE — one Serious defect: caller evidence alone now closes out an `in_progress` task whose live link reports an open PR.

Scope: `git diff` of
`libs/backend/vscode-lm-tools/src/lib/code-execution/namespace-builders/task-close-out.namespace.ts`
and its spec. Reviewer only. No source file was changed. Jest was not re-run, because the
findings come from code reading and from the assertions of the existing tests.

---

## Blocking

None.

## Serious

### S1 — A linked `in_progress` task is closed out from caller evidence that has no relation to the task

- Location: `task-close-out.namespace.ts:166-175` (guard and candidate list), test
  `task-close-out.namespace.spec.ts:134-165` (encodes the behavior as intended).
- Old behavior: an `in_progress` task could reach `service.start` only through the branch of a
  host-recorded link. The removed comment said why: "A caller-supplied branch cannot establish
  which task is in progress."
- New behavior: the guard only checks that some live link exists. Then the caller `branch` is a
  fallback candidate for every status. Failure path:
  1. Task `T` is `in_progress`. Its live link is branch `feat/t`, and the PR of `feat/t` is
     `open`. The work is still active.
  2. A caller (agent or lane) calls `ptah_task_close_out { taskId: T, branch: <any branch with a
     merged PR> }`. `prNumber` is optional. When the caller gives it, the caller also controls it,
     so it is not an independent check.
  3. `getPrStatus(feat/t)` returns `open`. `getPrStatus(<other>)` returns `merged`.
  4. `service.start` records a close-out run with `linked: false`, the unrelated PR number and URL,
     and `sessionIds` of the live session.
- Effects (no disk removal, because `linked` is `false`):
  - `task-status-overlay.ts:31-34`: a close-out record maps `in_progress` to `done`. The host
    shows an active task as done.
  - Memory curation and learning run over the live session while work continues.
  - The run is keyed by `(repoId, taskId, prNumber)` (`sqlite-task-end.store.ts:189-198`). When the
    real PR of `feat/t` merges later, a second run starts for the same task.
- The context file says "Keep the in_progress guard on the presence of a live link ... so no
  status eligibility changes". That premise is not correct. Before the diff, no
  `in_progress` task could close from caller evidence. After the diff, any linked `in_progress`
  task can. Host-recorded evidence (the live link's PR is open) directly contradicts the caller
  here, so this case is less safe than the unlinked `in_review`/`done` case that the guard permits.
- Smallest fix: keep the caller branch as a candidate only for `in_review` and `done`. For example:
  `if (callerBranch && callerBranch !== liveLink?.branch && task.status !== 'in_progress') branches.push(callerBranch);`
  An equivalent fix is a refusal after the loop:
  `if (task.status === 'in_progress' && !linked) return { status: 'refused', reason: 'Without a session link, the task must be in review or done.' };`.
  Then change the spec case at `:134` to the real target: an `in_review` task with a stale link
  (see M3), and add an `in_progress` case that refuses with `start` not called.

## Moderate

### M1 — The stale link is the oldest link; the manual path and the automatic scan pick different links

- Location: `task-close-out.namespace.ts:163-165` (`links.find(...)`) compared with
  `task-pr-reconcile-scan.ts:107` (`[...links].reverse().find(...)`).
- `listTaskLinks` with task IDs orders rows `ORDER BY task_id, created_at, session_id`
  (`session-organization.store.ts:269-274`). Thus the manual path uses the OLDEST link with a
  worktree and branch. The automatic scan uses the NEWEST.
- Failure path: a task has link A (old session, abandoned branch, open or no PR) and link B
  (new session, merged branch). The scan closes it out through B. The manual tool tries A first.
  Without a caller `branch`, the result is "A merged PR could not be confirmed." With the caller
  branch equal to B's branch, the result is accepted through the second-link path (see m1).
  This divergence is probably the real source of the "stale link" in the context file, and
  the diff works around it instead of removing it.
- This code predates the diff. It is reported here because it limits the fix.
- Smallest fix: choose the live link as the scan does,
  `[...links].reverse().find((link) => link.worktreePath && link.branch)`. Behavior stays the same
  for one link, and the M4 test stays green.

### M2 — No test proves that the linked path still honors `autoRemoveMergedWorktreeAndBranch`

- Location: `task-close-out.namespace.ts:212`. The spec asserts only `false` (`spec.ts:115, 158, 292`).
- `setup()` passes no `allowRemoval`, so every linked-path test sees `false`. A regression that
  sets `autoRemoveMergedWorktreeAndBranch: false` on every path passes the whole suite. Point 5
  (no loss of capability) is correct by code reading only. No test protects it.
- Smallest fix: in the test at `spec.ts:122` (or the M4 test), pass `allowRemoval: () => true`
  and assert `autoRemoveMergedWorktreeAndBranch: true` with `linked: true` and `worktreePath: 'worktree'`.

### M3 — The actual user scenario is not tested

- The reported tasks are `in_review` with a link. The only test for "live link not merged, caller
  branch merged" uses `in_progress` (`spec.ts:134`), which is the S1 hazard. No test covers
  `in_review` or `done` plus a live link with an open PR plus a merged caller branch.
- Smallest fix: copy the `spec.ts:134` case with status `in_review` and assert `linked: false`,
  `worktreePath: '(no linked worktree)'`, `autoRemoveMergedWorktreeAndBranch: false`,
  `sessionIds: ['session']`.

## Minor

### m1 — The caller branch can select a later link's worktree; this path is not tested

- Location: `task-close-out.namespace.ts:197-198, 212`.
- If the caller branch equals the branch of a second recorded link that has a `worktreePath`,
  the run is `linked: true` with that worktree, and the opt-in setting applies. The caller
  cannot name a path. It can only pick among host-recorded links of the same task, and only
  for a branch with a merged PR. The disposal guards still apply
  (`task-close-out.service.ts:258-273`, `decide-disposal.ts:91-99`). This is acceptable, but no
  test covers it. Add a test with two links, where the caller branch equals the second link's
  branch, and assert `worktreePath`, `linked: true` and the setting.

### m2 — `getPrStatus` that throws on the first candidate stops the fallback

- Location: `task-close-out.namespace.ts:182-188`. A rejection from the call for the link branch
  goes to the `catch` at `:224` and returns `retryable-failure`. The caller branch is not tried.
  This is safe and the old code did the same for one call. Record it as intended. If a lookup
  error on a deleted stale branch is common, catch per candidate instead.

### m3 — Documentation now contradicts the behavior

- `task-close-out.namespace.ts:77-80` and `task-close-out.tools.ts:15-19` still say the caller
  `branch` is "Ignored when a live link's own branch is found." It is now a fallback when the link's
  PR is not merged. Callers read the tool documentation to decide whether to pass `branch`.
  Update both comments.

### m4 — The link branch is not trimmed before the duplicate check

- Location: `task-close-out.namespace.ts:173-175`. The caller branch is trimmed (and the zod
  schema at `task-close-out.tools.ts:20` trims it too), but `liveLink.branch` is compared untrimmed.
  A link branch with surrounding whitespace gives two calls for one logical branch. Git branch
  names cannot contain such whitespace, so the effect is theoretical. Compare with
  `liveLink.branch.trim()` if you want the bound to be exact.

---

## Answers to the 8 review points

1. **Security and authority — partly confirmed.** The evidence-only path never removes
   anything: when no link owns the chosen branch, `worktreePath` is `'(no linked worktree)'`,
   `linked` is `false` and `autoRemoveMergedWorktreeAndBranch` is `false` (`:197-198, 205, 212`).
   The service skips the worktree and branch steps for `linked: false`
   (`task-close-out.service.ts:253, 282`). The "link exists but caller branch wins" path also
   gives `linked: false` unless the branch belongs to another recorded link (m1). Defect: the
   caller branch can close out a linked `in_progress` task (S1).
2. **Guard order — confirmed.** With no live link and status `in_progress`, the refusal at
   `:167-171` returns before the candidate list is built. `getPrStatus` is not called
   (`spec.ts:230-250`). The candidate list cannot bypass this guard. A linked `in_progress` task
   is a different case (S1).
3. **`pr-number-mismatch` — confirmed.** The check at `:195-196` uses the chosen PR, and a
   mismatch refuses. It does not try the next candidate. The refusal is the better rule. When
   the live link's PR is merged with a number different from `prNumber`, the host-recorded
   evidence contradicts the caller. Trying the next candidate would let caller-controlled
   input replace a merged host link and give a run for a different PR key. A human must resolve
   that contradiction. Note: no test covers the linked case of a mismatch (a live link merged as
   #2, a caller branch and `prNumber: 9`). Add one that asserts one `getPrStatus` call and the
   `pr-number-mismatch` refusal.
4. **Call bound — confirmed.** `branches` holds at most two entries. The caller branch is
   trimmed and dropped when equal to the link branch (`:173-175`). Tests at `spec.ts:167-189`
   prove both. See m4 for the untrimmed link side.
5. **No loss of capability — confirmed by reading, not by tests.** When the live link's branch
   wins, `links.find((link) => link.branch === branch && link.worktreePath)` returns the live
   link itself. An earlier link with that branch and a worktree would itself be the live link.
   So `worktreePath`, `linked: true` and `allowRemoval` behave as before. M2 covers the missing
   test of the setting.
6. **`sessionIds` — confirmed.** `:208` still maps every recorded link, on every path.
7. **Callers outside the diff — confirmed, no break.** `ptah_lsp_references` on
   `buildTaskCloseOutNamespace` finds `tasks-namespace.builder.ts:43, 1207` (spread into the
   `tasks` namespace), the spec, and `task-cleanup-completed.tool.spec.ts` (uses only
   `cleanupCompleted`). The only caller of `tasks.closeOut` is `task-close-out.tools.ts:70`. Its
   schema already trims `branch` and makes `prNumber` a positive integer, and the result shape is
   the same. `ptah-api-builder.service.ts:1074-1089` wiring (`getLinks`, `getPrStatus`,
   `allowRemoval`) is unchanged and fits the new code. Only the documentation drifted (m3).
8. **Test quality — partly confirmed.** Without the source change, these tests fail:
   `spec.ts:134` (the old code refuses) and `spec.ts:167` (the old code makes one call). These
   tests also pass on the old code: `spec.ts:100` and `spec.ts:122` (regression guards only),
   and `spec.ts:181` (it guards the duplicate check of the new code, not the old behavior).
   No assertion is tautological. The `setup()` overrides are narrow. Missing cases:
   `in_review` with a stale link (M3), the linked path with `allowRemoval: true` (M2), a
   linked `pr-number-mismatch` (point 3), the second-link selection (m1), and a linked
   `in_progress` refusal after the S1 fix.
