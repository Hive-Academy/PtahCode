# Code Logic Re-review — `TASK_2026_2589_2d61` (PR 1, fix round)

REVISE

## Summary

| Metric              | Value          |
| ------------------- | -------------- |
| Overall score       | 6/10           |
| Assessment          | NEEDS_REVISION |
| Blocking issues     | 0              |
| Serious issues      | 1              |
| Moderate issues     | 3              |
| Minor issues        | 2              |
| Failure modes found | 6              |

Most in-scope fixes close their findings. The score stops at 6 because review D S3 stays open for prompt commands and the review A fixes leave narrow new risks. It is above 5 because no new defect on a normal released path was found.

Paths: `RT` = `libs/backend/worker-runtime/src/lib`, `RM` = `libs/backend/remote-machines/src/lib`.

## Serious

### 1. The ledger still fills with prompt receipts (review D S3 not closed)

- File: `RM/controller-receipts.ts:81,686`; `RM/chat-connection.ts:976,1006`.
- Scenario: `session.start` and `session.continue` receipts are stored as `accepted` or `submitted`. Only `ended`, `refused` and `applied` are evicted. In this library the only receipt writes are in the send path. `queryOperation` returns the receipt and does not store it. A prompt entry therefore never becomes terminal.
- Impact: after enough prompts every `record` throws `LEDGER_TOO_LARGE`, as in the original finding. The code is dormant today.
- Fix: persist the `queryOperation` result and reconcile ended work into the ledger (or evict the oldest `accepted`/`submitted` entries past an age bound). Add a test that fills the ledger with `accepted` entries.
- Eviction itself is safe for double execution: the worker journal still holds the receipt and fingerprint for a repeated `operationId`. The controller loses only its local draft link.

## Moderate

### 2. V1 sync cadence: weaker than released behaviour outside a turn, and differs from the plan

- File: `RT/session-log-writer.ts:58-68`.
- Scenario: the released writer synced every record while no turn was open, and at most once per second during a turn. The new writer has no turn-open state. A record that arrives within one second after `worker:turn.end` is deferred. No timer follows, so it stays unsynced (and its canonical line stays in memory) until the next record. A long permission wait has the same open window.
- Impact: subscribers have the frame. A process crash is repaired by the suffix import. A power or OS crash loses the record, and the same epoch then reuses its sequence number.
- Plan: R1 in `implementation-plan.md` requires both syncs before publication and says to replace the one-second delay. `batches/fix-a.md` records the deviation; `decisions.md` does not.
- Fix: defer only while a turn is open, add a one-second flush timer (through the writer queue), and record the R1 deviation as a decision.

### 3. `sync()` and `close()` can drop deferred canonical lines

- File: `RT/legacy-projection.ts:325-331` (called from `:333` and `:342`).
- Scenario: `sync()` does not use the writer queue or the `writing` flag. `flushLegacy` appends the joined lines, awaits, then sets `pendingLines = []`. A deferred append that pushes during that await is discarded. Later lines then leave a sequence gap. Shutdown calls `log.sync()` directly (`worker-service.ts`), so this needs a record still in the queue at shutdown.
- Impact: reopen throws `TranscriptUnavailableError`, and `recoverLogs` stops the worker from starting.
- Fix: take the batch with `splice(0)` before the await, or run `sync`/`close` through the writer queue. Add a test with a held append.

### 4. Work that ends while `submit` is in flight is reported `refused` (review A S1 fix)

- File: `RT/work-journal.ts:2593`; `RT/engine-admission.ts` `submit` (about lines 300-315).
- Scenario: `recordSubmitted` runs only after `handle.submit` resolves. A forced stop, or a terminal engine event queued first, ends the work while the receipt is still `accepted` and `work.submitted` is false. The new rule writes `refused/CLOSING` "Work ended before submission", although the engine may hold the prompt. `recordSubmitted` is then skipped. The code is dormant.
- Impact: the client treats the draft as not sent, and a resend can run the prompt twice.
- Fix: mark the route before calling `handle.submit`. If the work ends after that point, record `unknown`. Keep `refused` for ends before the call.

## Minor

- `libs/frontend/machines-ui/src/lib/services/remote-work-store.ts:402-413`: if watch paging is interrupted (next page has a newer revision), both that page and a snapshot without `reset` are rejected. The machine stays `catching-up` until `reset` or reconnect. The M2 caller must use `reset`, or the store must drop the stale stage.
- `libs/backend/worker-host/src/lib/commands/work-watch.ts:118-130` (live v1 path): `first` advances only at a framed `message_start`. When no framed message fits the budget, trailing standalone events are still dropped and only the notice remains.

## Status of in-scope findings

| Finding | Status |
| --- | --- |
| A B1 | Closed. Identity is checked for canonical records only, on load and append. Released v1 rows load again. |
| A S1 | Closed for the reported cases; see item 4. |
| A S2 | Closed. |
| A S3 | Sync count closed; see items 2 and 3. |
| A M3, decision 61 | Closed. |
| B S1, M1, M2, M3, m1, m2 | Closed; see the second Minor item for M1. |
| C S1, M1-M4, m1 | Closed. |
| D S1, S2, S4, S6, S7 | Closed (cross-adapter duplicates stay with decision 66). |
| D S3 | Open for prompt receipts (item 1). |
| D S5 | Closed; see the first Minor item. |
| D M1, M5, M8, never-sent pending | Closed. |

## Specific checks requested

- 2.1.4 compatibility on the v1 path: no wire or file format change found. Peer close 1009 reconnects again.
- Publication ordering: v1 is always synced before its canonical lines are written, and reopen rebuilds the same canonical numbers after a process crash. The exceptions are items 2 and 3.
- `onEvent` failure (D M5): no replay loop. `failViewOwner` clears `wantAutoAttach`. The gap re-attach is bounded by `gapReattachFrom`.
- `NOT_CONNECTED` from `callV2` is raised only before the send, so marking it `refused` is correct. A close after the send gives `CONNECTION_CLOSED` and stays `pending`.

## Limits

Read-only review of the uncommitted diff and the code around it. No tests, type check or diagnostics were run, because a verification run was active. Spec files were not reviewed. Items 1-4 come from reading code and are not confirmed by a run.

## Verdict

- Recommendation: REVISE
- Confidence: MEDIUM
- Top risk: the controller ledger still reaches its limit through ordinary prompt sends once the dormant path is wired.
