# Logic review: worker allows persisted autopilot

Verdict: REVISE (1 blocking, 1 serious, 1 moderate, 1 minor)

## Checks
1. `handle` in serve.ts: PASS. After the removed block, the `isAdmin` branch, the `!grant || !peer` check, the registry-backed `effective` grant and the workspace checks are unchanged. The removed block only ran for `session.start` and `session.continue` and mutated nothing.
2. Callers of removed symbols: PASS for source. `assertManualApprovalSettings` and `requireManualApproval` have no remaining references in non-test code. The `runtime` import in serve.ts is still used. The `--auto-approve` refusal is intact (`assertManualApproval`, pending-permissions.ts:~15-23, serve.ts:106, worker-service.spec.ts:74).
3. Dependents of the old refusal: FAIL, see the blocking finding. No UI string or Electron remote-machines code depends on it.
4. Updated serve.spec test: weak, see the serious finding.
5. worker.md: accurate. `REMOTE_PERMISSION_TIMEOUT_MS = 60_000` and `remotePermissionDeadline` (pending-permissions.ts:~25-60) cap every remote request at 60 s. That is under the existing text, "Permission answers use the existing SDK timeout. A request with `timeoutAt: 0` waits indefinitely". That sentence is stale: for worker-served sessions the 60 s cap applies, per the module's own comment ("supersedes `timeoutAt: 0`"). The new sentence "each tool call waits for the controlling client's answer" also omits the timeout. See the moderate finding.

## Blocking
- `libs/backend/worker-host/src/lib/commands/serve-sessions.spec.ts:853-905`. The `describe('security and stores (Batch 21)')` block still has two tests for the removed behaviour.
  - `refuses to serve while autopilot is persisted at %s` expects `serveCommand` to reject with `autopilot is enabled at level "..."`. After the change `serveCommand` starts normally, so the test fails. It may also hang or leak a listening server, because the rejection never happens.
  - `refuses a turn once autopilot is switched to an auto-approving level while serving` expects `INTERNAL` and no `chat:start` call. The turn now proceeds, so this test also fails.
  - Fix: delete the first test. Rewrite the second to assert the new behaviour: with `behaviour.autopilot = { enabled: true, permissionLevel: 'yolo' }`, `session.start` returns `ok: true` and `chat:start` is called. Add the same for `session.continue`. The `autopilot` field and the `config:autopilot-get` fake (lines 66, 186) can stay or be dropped.

## Serious
- `libs/backend/worker-host/src/lib/commands/serve.spec.ts:~146-150`. The rewritten test mocks `transport.call` to return yolo, but nothing asserts anything about it. The old code would have thrown at startup on yolo, so the test does detect a regression to the old startup refusal. However, it never checks that the worker no longer calls `config:autopilot-get`, and it does not exercise `session.start` under yolo, which is the case that matters. The comment "if startup reads them" is vague.
  - Fix: assert `expect(call).not.toHaveBeenCalledWith('config:autopilot-get', expect.anything())`. Put the real turn-level assertion in serve-sessions.spec.ts (see the blocking finding).

## Moderate
- `libs/backend/worker-host/docs/worker.md:63`. The sentence "A request with `timeoutAt: 0` waits indefinitely" contradicts `REMOTE_PERMISSION_TIMEOUT_MS = 60_000` (pending-permissions.ts:~29). With autopilot `ask`, a remote permission request is denied after 60 s without an answer. Fix: replace the sentence with "Each remote permission request waits at most 60 s for the controller (earlier if the engine's own deadline is earlier); an unanswered request is denied. The first answer wins; late or duplicate answers fail."

## Minor
- `libs/backend/worker-host/docs/worker.md:36`. The table row was edited without re-padding, so it breaks Prettier's table alignment. Run Prettier on the file.
- A behaviour note for the changelog or the docs, not a defect: with persisted `yolo` the remote client can run any tool with no prompt. That is the intended decision, and the `--auto-approve` refusal remains.

## Re-review

Verdict: APPROVED. All four earlier findings are fixed, and I found no new defect. I did not run tests; I read the diffs and the fixtures.

- **Blocking (stale refusal tests), fixed.** `serve-sessions.spec.ts:854-900` replaces both tests.
  - The `it.each` over yolo and auto-edit now starts a worker with that persisted autopilot level and asserts `session.start` returns `ok` and reaches `chat:start`.
  - The second test switches autopilot to yolo on the live worker, then asserts both `session.start` and `session.continue` succeed. The `sess-old` fixture (`sessionsByPath.set(inside.path, ['sess-old'])`, line 879) is the same pattern used at lines 506, 689 and 757, so it is valid.
  - The continue assertion checks `chat:continue` with `sessionId: 'sess-old'`.
  - No assertion about the refusal remains, and the `autopilot` fixture field is still used.
- **Serious (weak `serve.spec.ts`), fixed.** `serve.spec.ts:~181` asserts that `config:autopilot-get` is not among the recorded `transport.call` methods after the worker is listening. With the yolo mock, the old startup check would have thrown or called it, so the assertion would catch a regression. The shared `call` mock is declared before `bootstrap`, so there is no scope issue.
- **Moderate (`worker.md:63` timeout text), fixed.** The 60 s cap, the earlier engine deadline and the denial of unanswered requests match `REMOTE_PERMISSION_TIMEOUT_MS` and `remotePermissionDeadline` in `pending-permissions.ts`. The first-answer-wins sentence is kept. The stale `timeoutAt: 0` claim is gone.
- **Minor (table alignment), fixed.** Prettier was applied to the table in `worker.md`.

Residual: the fix-report's jest, eslint and prettier results were not re-run here, so the coordinator's own run is the evidence for them.
