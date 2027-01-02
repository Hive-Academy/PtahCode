# Fix remote chat and tab restore issues from PR #2270

## Goal

Fix the open follow-ups:

- Forward the remote refusal summary to the remote client (for example, a named Claude account that remote chat cannot use).
- A peer's explicit attach can be fenced by the shared gap (libs/backend/remote-machines/src/lib/chat-connection.ts, about lines 1724-1737).
- Tab restore can duplicate tab ids after a double storage failure (libs/frontend/chat-state/src/lib/tab-workspace-partition.service.ts, about lines 722-725).
- Settle the end state after a refusal before spawn.

## Source

Goal register session, 2 Jan 2027 (registered in PR #2292). Review follow-ups of PR #2270 (TASK_2027_028_1095). Items 2 and 3 may already be closed by #2270; check before starting. Line numbers are from that branch and may have moved.

## Acceptance

- The remote client shows the refusal reason.
- An explicit peer attach is not fenced by another view's gap.
- Restored tabs have unique ids after storage failures.
- After a pre-spawn refusal, the client shows the refusal reason, the run is no longer pending or running, and no process starts.
- Tests cover each item; pull request CI passes.

## Next step

After PR #2270 merges, reproduce each item on main.
