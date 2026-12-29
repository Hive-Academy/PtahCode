# Fix Round 2 Report — Remote Machines & Worker Host

Fixed Item 1 (Serious) and the second Minor item from `pr1-rereview.md`. Edits were restricted to `libs/backend/remote-machines/**`, `libs/backend/worker-host/src/lib/commands/work-watch.ts`, `libs/backend/worker-host/src/lib/commands/remote-sessions.spec.ts`, and this report; all other uncommitted worktree changes (including `libs/backend/worker-runtime`) were left untouched.

## Items

### Item 1 (Serious): Controller ledger fills with prompt receipts

- **Change**:
  - `libs/backend/remote-machines/src/lib/chat-connection.ts`: In `ChatConnection.queryOperation`, persisted the receipt returned by `operation.get` into `ControllerReceiptsLedger` via `updateReceipt(operationId, receipt)` before calling `this.requireCurrent(attempt)`. Guarded updates so `receipt.operationId` matches `operationId`, an existing ledger entry matches the queried `(machineId, workerId)`, and an `unknown` response does not downgrade an already terminal (`ended`, `refused`, `applied`) entry.
  - `libs/backend/remote-machines/src/lib/controller-receipts.ts`: Added `FALLBACK_EVICTABLE_RECEIPT_STATES` (`accepted`, `submitted`) alongside `TERMINAL_RECEIPT_STATES` (`ended`, `refused`, `applied`). Updated `pruneAndSerializeEntries` to evict all oldest terminal entries first (by `updatedAt`, then `recordedAt`) and, only when no terminal entry remains, fall back to evicting the oldest `accepted`/`submitted` entries. Kept `pending` (and `unknown`) entries and the currently written `protectedOpId` non-evictable; `LEDGER_TOO_LARGE` is thrown only when non-evictable entries alone exceed the entry or byte limit. In the byte-cap pruning loop, bounded each batch at the terminal/fallback boundary so fallback entries are never evicted before re-measuring whether terminal eviction alone fit the budget.
- **Spec**:
  - `libs/backend/remote-machines/src/lib/controller-receipts.spec.ts`:
    - Added `fills with accepted and submitted prompt receipts and evicts oldest once no terminal entry remains without evicting pending` covering terminal-first eviction over older `accepted`/`submitted` entries, filling the ledger with `accepted`/`submitted` entries past both `maxLedgerEntries` and `maxLedgerBytes`, preserving `pending` entries throughout, and throwing `LEDGER_TOO_LARGE` when only `pending` entries remain. Failed before the fix (`ControllerLedgerError: Controller ledger exceeds 4 recorded operations.`).
    - Updated the final assertion of the existing S3 eviction spec (`evicts oldest terminal entries when reaching entry or byte limits while keeping non-terminal entries (S3)`) so `op-9` evicts `op-5` (`accepted`) once terminal entries are gone and `op-10` throws `LEDGER_TOO_LARGE` when all 5 remaining entries are `pending`.
  - `libs/backend/remote-machines/src/lib/chat-connection.spec.ts`:
    - Added `persists queryOperation receipts into the controller ledger and preserves terminal state` verifying `operation.get` updates an `accepted` entry to `ended` in memory and on disk across reopen, and that a later `unknown` reply does not downgrade `ended`. Failed before the fix (`ledger.get(opId)` remained `state: 'accepted'`, `sessionId: null`).
- **Result**: Passed.

### Second Minor item: `fitLegacy` drops trailing standalone events when no framed message fits the budget

- **Change**:
  - `libs/backend/worker-host/src/lib/commands/work-watch.ts`: Replaced the `framed` pre-scan in `fitLegacy` with an explicit `STANDALONE_EVENT_TYPES` set covering the standalone `FlatStreamEventUnion` event types (`compaction_start`, `compaction_complete`, `background_agent_started`, `background_agent_completed`, `background_agent_stopped`, `background_tasks_snapshot`, `agent_progress`, `agent_status`, `agent_completed`, `turn_state`). When walking backwards within the frame byte budget, standalone events advance `first = i` whenever `pending.size === 0` (no open framed message to the right) and `continue` without advancing `first` when interleaved inside an open framed message; non-standalone message-body events (such as unframed `text_delta`) still hit `break` when not part of a pending framed message, preserving clean cut boundaries without broken partial prefixes.
- **Spec**:
  - `libs/backend/worker-host/src/lib/commands/remote-sessions.spec.ts`:
    - Added `keeps trailing standalone events when no framed message fits the legacy budget without emitting broken partial prefixes` verifying:
      1. Trailing `agent_completed` and `background_agent_completed` events are preserved through both `legacySnapshot` and `legacyFrame` (within the 1 MiB byte budget) when the preceding framed message exceeds 1 MiB. Failed before the fix (returned only the notice events and dropped both trailing standalone events).
      2. An unframed `text_delta` before a trailing standalone event is dropped while the trailing standalone event is kept.
      3. A standalone event interleaved inside an oversized framed message does not expose an orphan `message_complete` suffix.
- **Result**: Passed (alongside existing `remote-sessions.spec.ts` and `profile-matrix.spec.ts` legacy truncation specs).

## Checks

All focused checks were executed through `node scripts/verify.mjs --exec --task fix2-remote --`:

- **Red phase (before fixes)**:
  - `controller-receipts.spec.ts` new test: failed (`ControllerLedgerError: Controller ledger exceeds 4 recorded operations.`).
  - `chat-connection.spec.ts` new test: failed (`ledger.get(opId)` stayed `accepted` / `sessionId: null` instead of `ended` / `session-1`).
  - `remote-sessions.spec.ts` new test: failed (`trailingSnapshot.events` returned only notice events and dropped trailing `agent_completed` and `background_agent_completed`).
- **Green phase (after fixes)**:
  - Jest `libs/backend/remote-machines` (`controller-receipts.spec.ts`, `chat-connection.spec.ts`, `machine-connection.regressions.spec.ts`): 3 suites passed, 60/60 tests passed.
  - Jest `libs/backend/worker-host` (`remote-sessions.spec.ts`, `profile-matrix.spec.ts`): 2 suites passed, 48/48 tests passed.
  - `tsc --noEmit`:
    - `libs/backend/remote-machines/tsconfig.lib.json`: 0 errors.
    - `libs/backend/remote-machines/tsconfig.spec.json`: 0 errors.
    - `libs/backend/worker-host/tsconfig.lib.json`: 0 errors.
    - `libs/backend/worker-host/tsconfig.spec.json`: 0 errors.
  - `eslint` on all 6 changed files (`controller-receipts.ts`, `controller-receipts.spec.ts`, `chat-connection.ts`, `chat-connection.spec.ts`, `work-watch.ts`, `remote-sessions.spec.ts`): 0 errors (3 pre-existing `max-lines` warnings on `chat-connection.ts`, `controller-receipts.ts`, and `work-watch.ts`).
  - `prettier --check` on all 6 changed files (after formatting `controller-receipts.spec.ts`): passed.
  - Post-format re-check on `controller-receipts.spec.ts` (Jest 9/9 passed, `tsc --noEmit` `tsconfig.spec.json` 0 errors, `eslint` 0 errors): passed.

## Not Done

None.
