REVISE

# Code Logic Review — `TASK_2026_2589_2d61` (PR 1, review A)

## Summary

| Metric              | Value          |
| ------------------- | -------------- |
| Overall score       | 4/10           |
| Assessment          | NEEDS_REVISION |
| Blocking issues     | 1              |
| Serious issues      | 3              |
| Moderate issues     | 4 (plus 1 minor) |
| Failure modes found | 9              |

The score is below the "sound" band because a change on the live v1 path (B1) breaks existing session logs. It is above 2 because the authorization and admission structure holds up in the parts read.

Paths below are relative to `libs/backend/worker-runtime/src/lib/`.

Note on "nothing is activated": the profile 2 dispatch and `EngineAdmission` are dormant, but `session-event-log.ts`, `session-log-writer.ts` and `legacy-projection.ts` are on the production v1 path.

## Coverage (what this review did and did not read)

- Read: `profile-dispatch.ts`, `worker-authorizer.ts`, `work-registry.ts`, `legacy-projection.ts`, the event log and log writer diffs, most of `engine-admission.ts`, `connection.ts`, `worker-methods.ts` (history channel), the main parts of `work-journal.ts`, the control helpers in `session-driver.ts`, the answer path in `pending-permissions.ts`, `event-capture.ts`, the `worker-service.ts` diff.
- Not reviewed: `libs/worker-protocol` (`chat-frames.ts`, `chat-profile.ts`, `version.ts`, `client/worker-client.ts`, `client/session-event-reducer.ts`), `turn-capacity.ts`, spec files. I stopped on a session budget limit. These need a second pass before this review covers the whole of `a.diff`.
- No test, typecheck or diagnostics run. Findings come from reading code.

## Blocking issues

### B1. The new identity check rejects records that v1 writes and already has on disk

- File: `legacy-projection.ts:68-76` (`validateIdentity`), applied at `:217-228`, `:233` (load) and `:307` (append).
- Scenario: a new session's first turn. `rpc-handlers/.../chat/session/chat-session.service.ts:2213-2214` passes `tabId as SessionId` to `streamEventsToWebview`, and `chat-stream-broadcaster.service.ts:441-446` publishes `chat:complete { tabId, sessionId }` with that value (the comment at `:263-265` says `sessionId` is the tabId for a fresh session). `worker-host/src/lib/commands/remote-sessions.ts:324-331` routes by `tabId` into the real session's log and `:321` enqueues the payload unchanged.
- Impact: `append` throws `TranscriptUnavailableError`, the writer fails permanently (`session-log-writer.ts` `fail`), the turn is aborted and the client sees a degraded session. The old `SessionEventLog` accepted this record. Logs written by 2.1.4 that hold such a record now fail `validate`, so `LegacyProjection.open` throws; `WorkerService.recoverLogs` (`worker-service.ts`) opens every log at start, so the worker does not start.
- Fix: do not reject v1 session events on `payload.sessionId`. Keep the identity check for canonical (`Record2`) records only, both on load and on append. Add a spec with a `chat:complete` whose `sessionId` differs from the log ID, for append and for reopen of a v1 log.
- Not confirmed by a run. Confirm with that spec.

## Serious issues

### S1. A turn that was never submitted gets the receipt `ended`

- File: `work-journal.ts:2534-2546` (the `work-ended` case changes `accepted` and `unknown` to `ended`).
- Scenarios: `prepare` throws or `handle.ready` rejects (`engine-admission.ts:256-263`, `:323-330`); `handle.submit` throws, so `:306-310` records `unknown` and `abort` then overwrites it; a crash at stage `intent`, where reconcile says `unknown` on purpose (`work-journal.ts:2718-2740`) and `resolveRecoveredOwner` then calls `recordEnded`.
- Impact: `libs/backend/remote-machines/src/lib/controller-receipts.ts:471-473` handles `ended` like `accepted` and `submitted`. The draft is treated as sent although the engine never received the prompt. This is a fabricated outcome and the prompt is lost. `engine-admission.ts:263` can return this receipt directly from `session.start`.
- Fix: in the `work-ended` case, write `ended` only when the receipt is `submitted` (or `work.submitted` is true). Keep `unknown` as `unknown`. For `accepted` with no submission, write `refused` with a fixed code such as `CLOSING`. Apply the same rule on replay (it is the same function).

### S2. A losing answer is reported as `applied`

- File: `work-journal.ts:1745` (`input.winningCommand ?? cardEntry.claimCommand`) and `:2444-2465`; callers `pending-permissions.ts:282-291` and `:338-361`.
- Scenario: a client claims a card. Before `handle.answer` runs (`current.answerDelivery` is then no longer `claimed`), or inside it, the engine settles the card by expiry, rule, sibling or cancel. `recordEngineCard` computes `won = false` and passes no `winningCommand`, but the journal falls back to the claim command and sets that client's receipt to `applied`.
- Impact: the user who pressed Allow sees it applied while the engine denied. `task-description.md` says a late answer shall be refused and shall not be shown as applied.
- Fix: let the caller pass `winningCommand: null` when not won (use `!== undefined`, not `??`), and record `refused/ALREADY_ANSWERED` (or `EXPIRED`) for the claim command in the same settlement.

### S3. Every v1 event now costs two `datasync` calls, and first start imports old logs one `datasync` per record

- File: `legacy-projection.ts:128-131`, `:311-318`, `:258-282`.
- Scenario: the old writer synced at most once a second while a turn was open. Now each stream delta does append plus sync on the v1 file and again on the `events-v2` file, serially. On a slow disk or Windows, a fast stream fills the 10,000-item queue (`session-log-writer.ts` `schedule`), which fails the writer and aborts the turn. After an upgrade, `recoverLogs` calls `importSuffix` for every existing log, so start time grows with total history and can take minutes.
- Impact: 2.1.4 clients get delayed live frames, possible turn aborts, and a slow or apparently hung worker start. Disk and memory per session also double.
- Fix: append without sync in `append`; restore the writer's rule (sync at turn boundaries and at most once per second; keep immediate sync for canonical decision records). The reopen path already imports a missing canonical suffix, so this stays recoverable. In `importSuffix`, write all rows and sync once. Check the chosen order so the v1 file is synced before the canonical file.

## Moderate and minor issues

- M1. `engine-admission.ts:461-462`, `:236-240`: `idle` keeps a route and its engine handle for every finished session until the same session is admitted again. It has no cap, and `close()` (`:701-715`) does not stop these handles. Release on replacement and cap the map.
- M2. `work-journal.ts` has no compaction, and `open` reads the whole file (`:940`). Terminal works stay in memory, `work.list` returns all of them, and `listWorkEntries` copies all of them on each admission. A paired client can grow the file without limit with `operation.get` on random IDs (`:1314-1339`). Add retention and a fence limit per controller.
- M3. `work-journal.ts:1290`: the return value of `handle.write` is ignored. A short write (disk nearly full) still advances `fileSize`; the next record leaves a corrupt interior line and `open` then throws `JournalCorruptError`. Loop until all bytes are written, or use `writeFile` on the handle.
- M4. `profile-dispatch.ts` `work.watch`: the `notices` chain has no bound or coalescing, and each notice runs `permits`, which rescans the workspace session list (`worker-session-index.ts` `refresh`). There is also no `bufferedAmount` check. Keep one pending notice per ref. Related: `pending-permissions.ts:346-353` — if `handle.answer` throws, the card stays `claimed`, every retry gets `ALREADY_ANSWERED`, and the engine may still wait.
- Minor (decision 61): see below.

## Decision 61 (R2 has no live wait mutation)

No material break of `task-description.md`. The wait requirement (question section, item 5) covers the next question of a running turn and keeping the last confirmed value. The live path does both: `engine-admission.ts:671-678` calls `handle.setQuestionWait`, then overlays `wait`. After a worker restart there is no live handle (`:605-618` refuses controls), so no further question uses the old value. The only defect is that recovered `Work.wait` shows the original value, against "the last confirmed value holds". Severity: Minor.

Smallest fix: in `applyJournalRecord`, `case 'applied'` (`work-journal.ts:2171-2188`), when `record.receipt.state === 'applied'` and the result has `workId` and `wait` and no `requestId`, set `works.get(refKey(result)).work.wait = result.wait`. No new record kind is needed. Add one reopen spec.

## Five logic questions

1. Silent failure: S1 (never-submitted turn reads as `ended`), S2 (lost answer reads as `applied`).
2. Unexpected behaviour from a user action: B1 (starting a new remote session degrades it), S2 (answering near a deadline).
3. Input that gives a wrong result: a `chat:complete` with a tab ID as `sessionId` (B1).
4. Dependency failure: engine `prepare`, `ready` or `submit` failure (S1); slow disk (S3); short write (M3); `answer` throw (M4).
5. Missing from requirements: retention for the journal and idle routes (M1, M2).

## Data flow (v1 event)

1. Engine broadcast, `routeKey` by tab ID — OK.
2. `writer.enqueue` — OK.
3. `LegacyProjection.append`: `validateRow` — B1.
4. Commit to v1 file, then canonical file — S3.
5. Fan-out to v1 subscribers when visible — OK.

## Authorization and bounds (in the parts read)

- Per-grant checks run before the handler, inside the commit lock (`context.check`) and again before the reply (`profile-dispatch.ts` `receive`); `operation.get` checks the stored workspace. No cross-grant disclosure found.
- Command keys are `(controllerId, operationId)` and do not bind the token (`work-journal.ts:631`). This follows the plan (controller ID is correlation only). Residual risk: a second token with the same workspace grant that knows both IDs can read the receipt.

## Verdict

- Recommendation: REVISE
- Confidence: MEDIUM (HIGH for S1 and S2 from the code; B1 rests on the traced caller chain and needs the spec; the protocol library is not reviewed)
- Top risk: B1 can stop an upgraded worker from starting.
- A robust version adds: specs for a tab-ID `sessionId` on append and reopen, for the receipt state after each pre-submit failure, for an engine settlement that races a client claim, and a second review of `libs/worker-protocol` and `turn-capacity.ts`.
