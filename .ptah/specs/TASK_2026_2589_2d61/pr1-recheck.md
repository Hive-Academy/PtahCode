# Code Logic Recheck — `TASK_2026_2589_2d61` (PR 1, fix round 2)

APPROVED

Scope: items 1-4 and the `work-watch.ts` Minor of `pr1-rereview.md`, plus decisions 67-68. Read-only; no tests, type check or diagnostics ran, and spec files were not reviewed.

Counts: 0 Blocking, 0 Serious, 0 Moderate, 1 Minor.

Paths: `RT` = `libs/backend/worker-runtime/src/lib`, `RM` = `libs/backend/remote-machines/src/lib`.

## Status

| Item | Status | Evidence |
| --- | --- | --- |
| 1. Ledger fills with prompt receipts | Closed | `RM/chat-connection.ts` `queryOperation` now stores the result. `RM/controller-receipts.ts` `pruneAndSerializeEntries` evicts terminal entries first, then the oldest `accepted`/`submitted`. It never evicts `pending`, `unknown` or the entry being written. |
| 2. V1 sync cadence | Closed | `RT/session-log-writer.ts` defers only while a turn is open, for under one second, and arms a flush timer that syncs through the writer queue. Canonical records sync at once. Matches decision 68. |
| 3. Deferred lines dropped by `sync`/`close` | Closed | `RT/legacy-projection.ts` `flushLegacy` takes the batch with `splice(0)`; `append` and `sync` share `ioQueue`; `close` drains it first. |
| 4. In-flight submit reported `refused` | Closed | `RT/engine-admission.ts` sets `route.submitting` before `handle.submit`; `RT/work-journal.ts` persists `unknown` before the terminal record on both end paths, so replay gives the same result. |
| Minor: trailing standalone events dropped | Closed | `libs/backend/worker-host/src/lib/commands/work-watch.ts` `fitLegacy` advances `first` on standalone events when no message is open. |

## New defects checked

- Ledger idempotency: a repeated `operationId` whose entry was evicted is sent again, and the worker journal still deduplicates it. A later receipt update for an evicted entry returns `null` without error.
- Timer and close ordering: `close` clears the timer, blocks new work and queues its sync behind earlier appends. A closed or failed writer does not arm the timer again.
- Deadlock: the queued sync never waits on the queue it runs in (writer `drain` or `ioQueue`).
- `fail()` paths: a failing sync rejects its caller, rejects the queued items and reports the failure once.
- Released 2.1.4 v1: no wire or file format change found. The extra `unknown` record uses an existing journal record kind.

## Minor

### A turn that ends before `submit` resolves stays `unknown`

- File: `RT/engine-admission.ts:310-321`; `RT/work-journal.ts:1875-1886`.
- Scenario: the engine emits its terminal event before `handle.submit` resolves. The receipt becomes `unknown`, `recordSubmitted` is skipped, and nothing upgrades it. Before this round it became `ended`. The controller ledger never evicts `unknown`. No production `EngineHandle` was found in the backend libraries, so the path is dormant.
- Fix: state in the `EngineHandle.submit` contract that it resolves on acceptance, or, when `submit` resolves and the work already ended normally, record the initiating receipt as `ended`.

## Residual

Evicting a ledger entry does not clear its protected draft, and no caller of `clearProtectedDraft` was found in `RM`. The draft lifecycle should be settled when the ledger is wired to a caller.
