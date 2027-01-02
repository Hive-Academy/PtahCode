# Follow-ups from remote machines PR #2270

## Goal

Fix the open follow-ups:

- Forward the remote refusal summary to the remote client (for example, a named Claude account that remote chat cannot use).
- A peer's explicit attach can be fenced by the shared gap (libs/backend/remote-machines/src/lib/chat-connection.ts, about lines 1724-1737).
- Tab restore can duplicate tab ids after a double storage failure (libs/frontend/chat-state/src/lib/tab-workspace-partition.service.ts, about lines 722-725).
- Settle the end state after a refusal before spawn.

## Source

Goal register session, 2 January 2027 (registered in PR #2292). Review follow-ups of PR #2270 (TASK_2026_2270_18ad). Line numbers are from that branch and may have moved.

## Acceptance

- The remote client shows the refusal reason.
- An explicit peer attach is not fenced by another view's gap.
- Restored tabs have unique ids after storage failures.
- A run refused before spawn ends in a defined state.
- Tests cover each item; pull request CI passes.

## Next step

After PR #2270 merges, reproduce each item on main.
