# Batch F report

## Items
- F1 (`delegate-first.service.ts`): when the last write failed, a user message of a record with a session id also calls `persistIfChanged`. When no write failed, a user message writes nothing.
- F2 (`write-target.ts`, `shell-write-classifier.ts`, `delegate-first-edit-request.ts`): `MAX_PATH_LENGTH` (4096) is now in `write-target.ts` and the classifier uses it. `toolWritesOf` removes a longer target and sets `uncounted`. This covers file tools and script literals. A command that also names a normal target still counts that target.
- F3 (`user-lane-submission-recorder.ts`, `chat-follow-up-queue.service.ts`): the defect is real. The second call got no submission of its own, but its failed send (`unbind`), `settleAccepted` and `rejectAdmission` each removed the pending reset of the first call. The opposite order also lost it: the first call failed and the second call was queued.
  Calls with one id now share the reset. Each call undoes only its own part, and the last undo discards it. The three paths above no longer settle the reset. `delivered` and `steered` fire it once; `withdrawn`, `failed` and Stop still cancel it. `chat-session.service.ts` needed no change.
- F4 (`lane-availability-snapshot.ts`): an unblocked lane with a `failed` or `timeout` lookup is not room. With no other unblocked lane the value is `unknown`. A `no-owner` lane or a lane without an entry still counts as room. A lane that local evidence blocks stays blocked.

## Failures seen before the corrections
- F1: 1 test (1 write, expected 2).
- F2: 3 tests (`Write` and `Bash` with a path of 262,142 characters; the length limit).
- F3: 3 tests (second send fails; second send has no queue entry; first send fails). The edit after `delivered` was refused.
- F4: 3 tests (timed-out lookup, failed lookup, failed lookup beside a full lane).

The recorder test "discards a shared pending follow-up when its last call is undone" and the other new F4 rows also passed before the corrections. They protect present behavior.

Three existing assertions in the snapshot spec had the old meaning of a timed-out lookup. The table row and the timeout test now expect `unknown`. The missing-limits test now uses a lane with real room.

## Checks
- agent-sdk, `delegate-first` specs: 5 suites, 230 tests passed.
- rpc-handlers, follow-up, recorder and chat-session specs: 5 suites, 110 tests passed.
- vscode-lm-tools, snapshot spec: 1 suite, 28 tests passed.
- `tsc` lib and spec of agent-sdk, rpc-handlers and vscode-lm-tools: exit 0.
- `eslint` on the changed files: 0 errors, 1 warning (`max-lines` in `shell-write-classifier.ts`; the file was already over the limit).

## Open points
- A failed second call still removes the shared tab binding and the commit mark of the first call (`unbind`, `rejectAdmission`). From the code, withdraw or steer of the queued item can then answer "not queued". This is older than this task, does not affect the gate, and was not tested or changed.
- If a send resolves but the adapter reports neither a held nor a delivered item, the pending reset stays until a state change or the limit of 256 entries. A late `delivered` then resets the gate, which is the safe direction.
- A `failed` lookup is reused for up to 5 minutes (a timed-out one is not), so the gate can allow edits for that time. This caching is not changed.
