# Logic review round 2 — TASK_2026_2469_028c (fix round for review-logic.md)

VERDICT: APPROVED — S1, M1, M2, M3, m3 and m4 are resolved; m1 is not resolved (its test does not reach the m1 path); three Minor items remain, none blocks the merge.

Scope: the uncommitted `git diff` of `task-close-out.namespace.ts`, its spec and `task-close-out.tools.ts`,
read against `review-logic.md` and `batch-B-report.md`. Reviewer only. No file other than this report was
written. No check was run again: every finding below comes from code reading.

---

## Findings of round 1

**S1 — resolved.** `task-close-out.namespace.ts:177` adds the caller branch only when
`task.status !== 'in_progress'`. Every path into `service.start` (`:202`) for an `in_progress` task:
(a) no link with `worktreePath` and `branch` → refused at `:167-171` before any PR lookup;
(b) a live link → `branches` is `[liveLink.branch]` only (`:173`), so `confirmedPr.branch` is always the
host-recorded branch. The caller `branch` cannot enter `branches`, and `prNumber` can only refuse
(`:198-199`), never select. Links with a worktree but no branch fall into (a), because the `find` at
`:164-166` needs both. No combination of links, statuses and arguments starts a run on a caller branch
for an `in_progress` task. The test at `spec.ts:219-229` proves it: open live PR, merged caller PR,
`start` not called, and exactly one lookup, for `task-branch`. Without the `:177` status check, the test
gets two lookups and an `accepted` result, so it fails for the right reason.

**M1 — resolved for the chosen link; see R1 for a remaining small mismatch.** `:164`
`[...links].reverse().find((link) => link.worktreePath && link.branch)` is the same predicate and the same
order as `task-pr-reconcile-scan.ts:107`. One link: both pick it. Two links: both pick the newest link
that has a worktree and a branch. No link: the scan skips the task, and the manual path refuses
`in_progress` (`:167`) or uses caller evidence only for `in_review`/`done` (the documented difference
of the manual tool). The test at `spec.ts:105-126` fails on the old oldest-first code, because
`old-branch` is merged by the default mock and would be chosen. The later `worktreePath` lookup at
`:200` still searches `links` in the original order. It can disagree with the chosen link (R1).

**M2 — resolved.** `spec.ts:87-103` now passes `allowRemoval: () => true` and asserts `linked: true`,
`worktreePath: 'worktree'` and `autoRemoveMergedWorktreeAndBranch: true`. A regression that forces the
setting to `false` on every path now fails this test. The evidence-only tests at `spec.ts:152`, `:186`
and `:335` also pass `allowRemoval: () => true` and assert `false`, so both sides of `:215` are covered.

**M3 — resolved.** `spec.ts:186-217` is the reported user case: `in_review`, one live link whose PR is
`open`, a merged caller branch, matching `prNumber: 9`. It asserts both lookups in order (and the trim
of `' evidence-branch '`), `linked: false`, `worktreePath: '(no linked worktree)'`,
`autoRemoveMergedWorktreeAndBranch: false` with `allowRemoval` on, `sessionIds: ['session']`, and the
PR number and URL from the second lookup. The `mockResolvedValueOnce` order makes the assertions
depend on the real loop, not on a value that the helper hardcodes.

**m1 — not resolved.** `spec.ts:128-150` does not reach the m1 path. The caller branch `task-branch` is
the branch of the second link, and the second link is now the live link (newest first). So
`callerBranch === linkBranch` at `:177`, the caller branch is dropped, and the run goes through the
host-recorded live link. The test passes for the same reason with no `branch` argument at all. It is a
duplicate of `spec.ts:87`, not proof of the caller-selects-another-link path. The batch report says so,
but the test name claims otherwise. The real m1 path is now: caller branch equal to an OLDER, non-live
link's branch, live PR not merged, caller PR merged → `linked: true` with the older link's worktree.
It stays untested. Grade: Minor (R2).

**m3 — resolved for the two named comments.** `task-close-out.namespace.ts:77-80` and
`task-close-out.tools.ts:15-18` match the code: live branch first; fallback when no live link or no
confirmed merged PR; no fallback for `in_progress`. Two small gaps: a `pr-number-mismatch` on a merged
live branch refuses and does not fall back, and a thrown lookup does not fall back (m2). The text
"no confirmed merged PR" covers the first case correctly. Two other texts still drift (R3).

**m4 — resolved; the bound is exact.** `:174-177` compares trimmed link and caller branches, so one
logical branch gives one lookup (`spec.ts:245-258`). `branches` holds at most two entries (`:173`,
`:178`), so the two-call bound is exact. `:173` pushes the untrimmed link branch to `getPrStatus`. That
is theoretical, not a defect: it is the same value the code used before this change and the same value
the scan passes (`task-pr-reconcile-scan.ts:114`), and git ref names cannot start or end with
whitespace. The `:200` lookup compares the same untrimmed value, so it stays consistent.

## Regression check (question 5)

- Linked path with a merged live branch: `branch` is `liveLink.branch`, `linked` is `true`, the opt-in
  setting applies (`:215`), and `pr-number-mismatch` still refuses without a fallback. Tested at
  `spec.ts:87`, `:105`, `:174`, `:321`.
- `sessionIds` (`:211`) still maps every recorded link, in every path. Tested at `spec.ts:186`.
- The only behavior change on the linked path is R1 (which worktree path is recorded when two links
  share a branch). It cannot widen a removal, because of the service guards.

---

## Remaining defects

### R1 — Minor: the recorded `worktreePath` can come from an older link than the chosen one

- Location: `task-close-out.namespace.ts:200`.
- When two links share the chosen branch with different `worktreePath` values (for example, a worktree
  re-created for the same branch), `links.find` returns the OLDEST path. The scan records the newest
  (`task-pr-reconcile-scan.ts:114`). Before this fix round, the chosen link and the lookup were both
  oldest-first, so they agreed.
- Effect is limited. Removal of a stale path is guarded: inspection must match path, branch, clean and
  merged (`task-close-out.service.ts:339-355`). If the stale path is gone, the worktree step reports
  `already-removed` and the branch step then fails, because git refuses to delete a branch that is checked
  out in the live worktree. Result: a missed cleanup, no data loss.
- Smallest fix: search in the same order as the selection,
  `[...links].reverse().find((link) => link.branch === branch && link.worktreePath)?.worktreePath`
  (or use `liveLink.worktreePath` when `branch === liveLink.branch`).

### R2 — Minor: the m1 test does not test the m1 path

- Location: `task-close-out.namespace.spec.ts:128-150`.
- Smallest fix: give links `[{ old-session, old-worktree, old-branch }, { session, second-worktree, task-branch }]`,
  `getPrStatus` `open` then merged, caller `branch: 'old-branch'`, `allowRemoval: () => true`. Assert two
  lookups (`task-branch`, then `old-branch`), `branch: 'old-branch'`, `worktreePath: 'old-worktree'`,
  `linked: true`, `autoRemoveMergedWorktreeAndBranch: true`. Rename the test. With R1 fixed, this test
  also pins the lookup order.

### R3 — Minor: two documentation texts still describe the old rule

- `task-close-out.namespace.ts:45`: "`false` for the evidence-only path: no live link, confirmed by branch
  only." `linked` is now also `false` when a live link exists but the caller branch wins (`spec.ts:186`).
  Change it to "`false` when the confirmed branch belongs to no recorded link with a worktree."
- `task-close-out.tools.ts:31-33`: the MCP `description` is the text that agents actually see (the zod
  JSDoc is not sent to clients). "No link? Pass branch (+prNumber) as merge evidence." is still true but
  omits the stale-link case that this task fixes. Optional: "Pass branch (+prNumber) as merge evidence
  when no link exists or the linked branch has no merged PR (not for in_progress)."
