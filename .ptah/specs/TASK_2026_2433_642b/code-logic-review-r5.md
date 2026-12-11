Verdict: APPROVED

| Item | Status | Evidence |
| --- | --- | --- |
| r4 Serious — duplicate restore after unrelated base advance | FIXED | `task-hygiene-git.adapter.ts:363–380` accepts the original parent on the advanced base's history, excludes a restore commit already on that history, and still checks the task's restore trailers. `task-hygiene-batch.service.ts:776–798` returns the match before preparing a worktree. `task-hygiene-git.adapter.spec.ts:565–587` covers the advanced, unrelated, and merged base cases. |
| r2-2 — coalesced request retries after base advance | CLOSED | `task-hygiene-batch.service.ts:735–748` shares the in-flight promise and clears it on settlement. The joining ID can miss the completed-request cache at `:758–774`. Its retry reaches the same live-branch lookup at `:776–792`, returns the original commit, and records the receipt under the retrying ID. |

## New Blocking or Serious items

None.

## Non-blocking notes

- The adapter returns the restore commit's parent at `task-hygiene-git.adapter.ts:390–396`. The caller registers the stamp and commit, and receipt construction uses the cached receipt or branch, worktree, commit, and carrier data. There is no current-base equality dependency in `task-hygiene-batch.service.ts:782–792,945–974`.
- The ancestry checks conflate Git exit 1 with command errors. A parent-check error skips the candidate, and a landed-check error lets it through to trailer validation (`task-hygiene-git.adapter.ts:369–380`). For valid objects in readable history, exit 0 and exit 1 produce the intended behavior. An ancestry command error should surface through the lookup's existing history-error path (`task-hygiene-batch.service.ts:776–781`).
- Reviewed commit `ef6049c5c0` by inspection. The coordinator reported 30/30 focused tests passing.
