# Batch D: finding R3-1

Read first: fix-common.md, and `## Round 3` of code-review-pr1.md (same folder). Everything else is committed. No other writer is active.

Write set
- libs/backend/agent-sdk/src/lib/delegate-first/delegate-first.service.ts and its spec
- libs/backend/rpc-handlers/src/lib/chat/session/user-lane-submission-recorder.spec.ts (spec only)
- .ptah/specs/TASK_2026_2604_e0c2/fix-batch-d-report.md

## Correction
This replaces the `isNewSession` rule of fix-batch-c.md item 2. The only production sender of `previousSessionId` (`sdk-agent-adapter.ts:2160-2166`) sends `isNewSession: true` with it. So `previousSessionId` alone shows that the same session moved.
In `onSessionIdResolved`, remove the condition `event.isNewSession !== true` before `rememberSessionAlias`. Keep `oldSessionId === previousSessionId`. Change no other behavior.

## Tests (use the payloads that production sends)
- Move: `previousSessionId: 'old'` with `isNewSession: true`. A failed lane with parent `old` opens the live record under `new`.
- New conversation in the same tab: `isNewSession: true` without `previousSessionId`. The same lane event does not reach the record under `new`.
- Correct the test at delegate-first.service.spec.ts:155-180, which expects the wrong result. In the tests of batch C that move an id (this spec and the recorder spec), send `isNewSession: true` as production does.
- See the move test fail before the correction.

Report: files changed, the failure that you saw first, exact check results (focused specs, tsc lib and spec for agent-sdk, tsc spec for rpc-handlers, eslint of the changed files), open points.
