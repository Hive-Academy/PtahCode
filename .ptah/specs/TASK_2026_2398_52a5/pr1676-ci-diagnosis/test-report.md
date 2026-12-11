# PR #1676 initial CI test diagnosis

## Scope

GitHub Actions run `47477629444`, jobs `145540755787` (test shard 3/4) and `145540755679` (test shard 4/4), at branch head `0957289161`. This was a read-only diagnosis of the failed jobs; no tests or production files were changed for this report.

## Findings

1. **Shard 3/4 — deterministic branch regression.** `rpc-handlers` suite `codex-chat-host-ports.spec.ts` failed before tests ran with TS2322. At the CI revision, lines 543–546 assign a `waitForSessionCatalog` mock returning only `{ catalogServedAt }`. The declared `McpSessionEvidence` also requires `port`, `sessionId`, `workspaceRoot`, `toolProfile`, and `lastObservedAt`. The suite summary was 1 failed, 286 passed; 7,461 tests passed and 4 skipped. The spec is changed on this branch relative to `origin/main`. The current worktree has a fuller typed mock at lines 575–585, but that edit was not in the failing run.
2. **Shard 4/4 — deterministic branch regression.** `canvas` case `CanvasDetailTranscriptComponent visibility › fenced display updates remain available without an inline Rail sheet` failed with `TypeError: this.chatStore.unmatchedPermissionsForTab is not a function`. The branch's chat view calls the method at `libs/frontend/chat/src/lib/components/templates/chat-view.component.ts:1483`, while the canvas test's `ChatStore` provider stub at `libs/frontend/canvas/src/lib/canvas-detail/canvas-detail-transcript.component.spec.ts:165` did not supply it. The suite summary was 1 failed / 28 passed, with 1 failed / 621 passed tests. The chat view changed on this branch; the canvas spec had not changed relative to `origin/main`. The current worktree has an uncommitted fix to the stub, but that edit was not in the failing run.

## Narrow reproduction

Use the repository verify script, which acquires the shared lock:

```sh
npm run verify -- -t test -p rpc-handlers
npm run verify -- -t test -p canvas
```

Run these against `0957289161` to reproduce the initial failures. In the current shared worktree, both fixes are being verified by the parent session. I did not run local tests, so this report does not claim a local pass.

## Verdict

Both failed jobs reflect concrete branch test fixture defects, not evidence of provider parity runtime failure or flaky CI. The initial run is red; the current edits require a fresh green check run before merge.
