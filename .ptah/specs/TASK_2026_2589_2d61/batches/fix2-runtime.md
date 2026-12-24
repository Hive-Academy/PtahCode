# Worker runtime fix round 2

Closed `pr1-rereview.md` items 2, 3, and 4 in `libs/backend/worker-runtime`. Only files under `libs/backend/worker-runtime` and this report were modified.

## Item 2 — V1 sync cadence and one-second flush timer

- **Change**:
  - Updated `SessionLogWriter` (`libs/backend/worker-runtime/src/lib/session-log-writer.ts`) to track `turnOpen` (`true` on `worker:turn.begin`, `false` on `worker:turn.end` and `worker:turn.interrupted`).
  - V1 stream sync is deferred only while `turnOpen` is `true`, the record is not a turn boundary, and less than 1000 ms has elapsed since `lastSync`. Outside a turn, every v1 record syncs immediately.
  - Added a 1000 ms `flushTimer` armed on deferred writes (`unref()` called so it does not keep the process alive) that invokes `sync()` through the writer queue; cleared when a full sync, canonical `enqueue2`, `fail()`, or `close()` runs.
  - Added `SessionLogWriter.sync()` and `SessionLogWriter.close()` (drains/syncs via the writer queue, clears the flush timer, and closes the underlying log), and updated `WorkerService.shutdown()` (`libs/backend/worker-runtime/src/lib/worker-service.ts`) to close active writers before any remaining logs.
- **Spec**: `libs/backend/worker-runtime/src/lib/legacy-projection.spec.ts` (`syncs every v1 record outside a turn and flushes deferred turn records via an unrefed 1s timer cleared on close`). Failed pre-fix (`SessionLogWriter.close` missing) and passed post-fix.

## Item 3 — `sync()` / `close()` must not drop deferred canonical lines

- **Change**:
  - Updated `LegacyProjection` (`libs/backend/worker-runtime/src/lib/legacy-projection.ts`) so `flushLegacy()` takes `this.pendingLines.splice(0)` before awaiting `second.appendFile(...)`.
  - Serialized `append()`, `sync()`, and `close()` through `ioQueue` (with `closed` rejecting late appends and `close()` awaiting `ioQueue` before checking `pendingLines` and closing handles) so an in-flight append cannot complete after `sync()` or `close()` starts and leave canonical lines unsynced or dropped.
  - `SessionLogWriter.sync()` and `SessionLogWriter.close()` also serialize through the writer queue.
- **Spec**: `libs/backend/worker-runtime/src/lib/legacy-projection.spec.ts`:
  - `does not drop deferred canonical lines when sync or close runs during a held append` (holds `appendFile` on `writer.enqueue` while `writer.close()` runs, then reopens).
  - `does not drop a deferred canonical line when log.sync runs during a held direct append` (holds `appendFile` on `log.append(..., true)` while `log.sync()` runs, then closes and reopens).
  Both pass post-fix.

## Item 4 — Work ending while `submit` is in flight recorded as `unknown`

- **Change**:
  - Added `submitting` to `Route` in `EngineAdmission` (`libs/backend/worker-runtime/src/lib/engine-admission.ts`), set to `true` immediately before `handle.submit(turn.prompt)`.
  - Passed `{ submitInFlight: route.submitting }` from `EngineAdmission.finish()` to `WorkRegistry.recordEnded()` and from `EngineAdmission.stop()` (`force: true`) to `WorkRegistry.forceInterrupt()` (`libs/backend/worker-runtime/src/lib/work-registry.ts`), and forwarded to `WorkJournal.recordWorkEnded()` / `WorkJournal.recordForceInterrupt()` (`libs/backend/worker-runtime/src/lib/work-journal.ts`).
  - When `submitInFlight` is `true` and the initiating command receipt is still `accepted`, `WorkJournal` persists `{ state: 'unknown', work: ref }` via `recordApplied` before writing `work-ended` or `force-interrupt` (and also preserves `unknown` across `force-interrupt` after boot recovery).
  - In `applyJournalRecord` for `force-interrupt`, added the same `refused/CLOSING` fallback when `initCmd.receipt.state === 'accepted'` and `!work.submitted` (i.e. when work ends before `handle.submit` is called).
- **Spec**: `libs/backend/worker-runtime/src/lib/admission.spec.ts` (`records refused when work ends before submit, and unknown when work ends or force-stops while submit is in flight`). Failed pre-fix (returned `refused` instead of `unknown` when ended while `handle.submit` was held) and passed post-fix across live checks and restart (`service.stop()` + `boot()`).

## Verification

All checks ran after the final edit via `node scripts/verify.mjs --exec --task fix2-runtime --`:

- **Jest** (`--config libs/backend/worker-runtime/jest.config.ts --runInBand --coverage=false --runTestsByPath` on `legacy-projection.spec.ts`, `session-log-writer.spec.ts`, `session-event-log.spec.ts`, `worker-service.spec.ts`, `admission.spec.ts`, `work-journal.spec.ts`, `work-registry.spec.ts`, `session-driver.spec.ts`): **8 passed suites, 105 passed tests** (0 failed, 0 skipped; Node emitted the existing `jest.config.ts` ES module warning).
- **Typecheck**: `tsc --noEmit --project libs/backend/worker-runtime/tsconfig.lib.json` and `tsc --noEmit --project libs/backend/worker-runtime/tsconfig.spec.json` both passed (exit code 0).
- **ESLint**: passed on all 8 changed files with **0 errors** and 3 `max-lines` warnings on pre-existing >700-line files (`engine-admission.ts`, `work-journal.ts`, `work-registry.ts`).
- **Prettier**: `--check` passed on all 8 changed files.

## Not done

- No other libraries or `decisions.md` were touched (row 68 was already present; other PR 1 items belong to separate batches).
- Full workspace-wide `nx` / `npm run verify` runs were intentionally omitted per lane scope.
