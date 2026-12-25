# Batch F: findings of the second pull request review

Read first: fix-common.md (same folder). Everything else is committed. No other writer is active.

Write set (each file with its spec)
- libs/backend/agent-sdk/src/lib/delegate-first/delegate-first.service.ts
- libs/backend/agent-sdk/src/lib/delegate-first/write-target.ts, delegate-first-edit-request.ts, delegate-first-hooks.ts, and shell-write-classifier.ts only for a shared constant
- libs/backend/rpc-handlers/src/lib/chat/follow-up/chat-follow-up-queue.service.ts
- libs/backend/rpc-handlers/src/lib/chat/session/user-lane-submission-recorder.ts, chat-session.service.ts and chat-session.delegate-first.spec.ts, only if F3 needs them
- libs/backend/vscode-lm-tools/src/lib/code-execution/lane-availability-snapshot.ts
- .ptah/specs/TASK_2026_2604_e0c2/fix-batch-f-report.md

## F1. Try a failed role write again during normal use
After a failed write, `persistIfChanged` runs only at the next session id event, so a session in normal use stays unsaved. When the last write failed, a user message of a record with a session id also calls `persistIfChanged`. When no write failed, a user message writes nothing.

## F2. Limit the path length before `path.resolve`
`resolveWriteTarget` normalizes file-tool paths and script literals of any length; 262,142 characters took 4 s. The shell classifier already stops at 4096 characters (`MAX_PATH_LENGTH`). Use one shared limit. A longer target is not resolved and is treated like an unparsed target: allowed and counted as `uncounted`, never a refusal. Choose the smallest design that does this and does not change normal targets.

## F3. A second call does not cancel the pending reset of the first call
Two calls with the same follow-up id can overlap: `acceptedRetry` knows the first only when it is queued. Trace whether the second call can remove the pending reset of the first (`unbind`, `rejectAdmission`, `settleFollowUp`). If it can, only the call that owns the callback may cancel it; `delivered` and `steered` still settle it for each owner. If it cannot happen, change nothing and show why.

## F4. A failed limit lookup is not room
In `load`, a usable lane whose limit entry has a failed or timed-out lookup, without other evidence, counts as a lane with room. If no lane has confirmed room and at least one lookup failed or timed out, store `unknown` (the gate then allows the edit). A lane with real room still gives `available`. A lane whose limits are never tracked keeps its present meaning. All lanes blocked and no lookup failure: `none`.

## Tests
One test for each item that fails before its correction, with the real classes where possible. For F2 also a time test like the neighbors in the classifier spec.

Report: files, the failures that you saw first, exact check results (focused specs of the three projects, tsc lib of each changed project, tsc spec of agent-sdk and rpc-handlers, eslint), open points. Write no absolute home path.
