# Review fix 6c — CodeRabbit findings on PR #1649

All paths are relative to `C:/projects/PtahCode/.claude-worktrees/bots-phase-2a`. No git actions were taken.

## Findings

| # | Finding | Severity | Verdict | Change |
| - | ------- | -------- | ------- | ------ |
| 1 | `sqlite-bot-session-provenance.ts:530` (`reconcileChild` compared the raw stored parent id) | MAJOR | Valid | `libs/backend/memory-curator/src/lib/sqlite-bot-session-provenance.ts:526-537`: the stored `terminal.parent_session_id` now goes through `this.get(...)`, and the code compares `storedParent.sessionId` with `parent.sessionId`. The bot and root checks are unchanged. |
| 2 | `0088_memory_owner.ts:59` (no index on `alias_of`) | minor | Valid | `libs/backend/persistence-sqlite/src/lib/migrations/0088_memory_owner.ts:60`: adds the partial index `idx_bot_session_provenance_alias ON bot_session_provenance(alias_of) WHERE alias_of IS NOT NULL`. |
| 3 | `memory-ownership.fixture.ts:241` (`markUnresolved` only inserted) | minor | Valid | `libs/backend/memory-curator/src/lib/testing/memory-ownership.fixture.ts:236`: inserts the row when it is absent. Otherwise it sets the terminal row (the `alias_of` target for an aliased row) to refused, unless that row is already refused. This matches how the real association behaves. |
| 4 | `memory-ownership.fixture.ts:393` (temp database leaked when start failed) | minor | Valid | `memory-ownership.fixture.ts:410-426`: if `openAndMigrate` fails, the fixture closes the connection and removes the temp directory. Each cleanup step is in its own `try` with a degradation-audit marker, and the original error is rethrown. The audit accepts the marker-only catch bodies (TOTAL 0). |
| 5 | `boot-scan-runner.ts:547` (an owner refusal used up boot retries) | MAJOR | Valid | See "Owner deferral design" below. |
| 6 | `boot-scan-runner.ts:521` (the dispatch doc comment was wrong about the watermark) | minor | Valid | `libs/backend/memory-curator/src/lib/triggers/boot-scan-runner.ts:577-587`: the comment now says that a refusal becomes `'owner-deferred'` and is recorded as a deferral without spending an attempt, and that the watermark then moves past it. A lookup error is `'failed'` and is recorded as an attempt. Only a deferral or failure that could not be recorded stops the scan below the file. The `BootScanResult.failed` doc (`:52-56`) and the `ownerResolver` option doc (`:113-117`) were updated to match. |

## Owner deferral design (finding 5)

- `boot-scan-runner.ts:36-48`: `BootScanItemOutcome` gains `'owner-deferred'`. This is an additive union member. Nothing in the repository switches exhaustively over it: the only other users are type references in `index.ts` and `memory-trigger.service.spec.ts`.
- `boot-scan-runner.ts:612`: `dispatch` returns `'owner-deferred'` when `owner === null` (a typed ownership refusal). An untyped lookup error still returns `'failed'`.
- Scan loop, `boot-scan-runner.ts:338-368`: `'owner-deferred'` increments `failed` and calls `failures.recordDeferral(...)`.
  - If the deferral is recorded, the watermark moves past the session.
  - With no ledger, or if the write returns `false`, the scan logs a warning and stops with the watermark below the file.
  - `'failed'` behaves exactly as before.
- Retry loop, `boot-scan-runner.ts:539-548`: `'owner-deferred'` undoes `tally.retried++`, calls `recordDeferral` and continues. No attempt is spent, the row is not given up, and the scan is not stalled. The `retryFailures` doc was updated.
- `boot-scan-failure-ledger.ts:57-79` (`RECORD_DEFERRAL_SQL`) and `:158-185` (`recordDeferral(fp, entry & {sessionMtimeMs}, nowMs): boolean`):
  - A new row is inserted as `pending` with `attempt_count 0`.
  - On conflict it updates `last_failed_at`, the path fields and `session_mtime_ms`, and sets `status = 'pending'` and `give_up_reason = NULL`.
  - `attempt_count` is reset to 0 only when the row was `given_up`, and the same reset applies to `first_failed_at`.
  - It uses the same guard as `RECORD_FAILURE_SQL`: `WHERE status = 'pending' OR session_mtime_ms IS NOT excluded.session_mtime_ms`. A `given_up` row therefore reopens only when the transcript changed.
  - Updating `last_failed_at` moves a deferred row behind the other pending rows in `listPending`, so a session that is refused every time cannot crowd out retries that can still succeed.
  - Write errors are caught, logged at warn and return `false`, with a degradation-audit marker.
  - Table 0052 has no CHECK constraint on `attempt_count`, so 0 is valid.

## Callback contract note for `memory-trigger.service.ts` (owned by another subagent; NOT edited)

The runner now accepts `'owner-deferred'` from the `run` callback and handles it like a refusal it resolved itself. `'failed'` still behaves as before: it counts as an attempt. For the boot callback to stop spending attempts on ownership refusals and holds, the owner of `libs/backend/memory-curator/src/lib/triggers/memory-trigger.service.ts` should return `'owner-deferred'` instead of `'failed'` in two places:

1. About `:1793`: `if (this.rekeyHold.isHeld(scanSessionId)) return 'failed';` should return `'owner-deferred'`.
2. About `:1837-1838`: the `!this.ownerStillCurrent(...)` branch should return `'owner-deferred'` after its `rateLimiter.refund`.

Leave `'failed'` in the bot empty or unreadable transcript branch (about `:1840-1846`), because it is a failed read and not an owner refusal. Also update the comment at about `:1740-1742` ("defers as `'failed'` there") to say `'owner-deferred'`. Until these changes land, those two paths still count attempts. The resolver refusal in the runner itself (the main case) is already fixed.

## Specs

- `libs/backend/memory-curator/src/lib/triggers/boot-scan-failure-ledger.spec.ts` (NEW). It runs against a real migrated database from `createMemoryOwnershipFixture`:
  - A new deferral is pending with 0 attempts.
  - Repeated deferrals keep the count of a pending row (1) and never give it up.
  - A deferral moves the row behind other pending rows.
  - A `given_up` row with the same mtime stays terminal, with count, reason and `last_failed_at` unchanged.
  - A `given_up` row with a changed mtime reopens as pending with 0 attempts.
  - A write error returns `false` and logs a warning.
- `libs/backend/memory-curator/src/lib/triggers/boot-scan-runner.spec.ts`, in `describe('capture owner resolution')`:
  - `makeLedger` now includes `recordDeferral`.
  - A refusal defers the session: `recordDeferral` is called, `recordFailure` and `run` are not.
  - The watermark moves past a recorded deferral.
  - The watermark stays put when there is no ledger.
  - The watermark stays put when `recordDeferral` returns `false`.
  - A callback that returns `'owner-deferred'` is handled like a refusal.
  - A refusal on the retry path skips the row: `recordDeferral` is called, `recordFailure` is not, and `retried` and `givenUp` are both 0.
- The predecessor's specs (run here for the first time):
  - Provenance: `sqlite-bot-session-provenance.spec.ts:265` (repeated registration accepted after the parent was re-keyed) and `:290` (a different parent is still refused).
  - Migration 0088: the schema test asserts the partial `alias_of` index (`0088_memory_owner.spec.ts:226-229`).

## Checks (focused; logs in `.ptah/tmp/fix6c2-*.log`)

- Jest, memory-curator (`fix6c2-jest-mc.log`): 10 suites and 315 tests passed. This run covered the provenance, boot-scan-runner and the new ledger specs, plus every spec that uses `markUnresolved` (`memory-owner-resolver`, `observation-queue.store`) and other fixture users (`bot-memory-access`, `bot-memory-admission`, `memory-ownership.isolation`, `memory-ownership.compat`, `memory-owner-liveness`).
- Jest, memory-curator, the remaining fixture users (`fix6c2-jest-mc2.log`): 11 suites and 379 tests passed.
- Jest, persistence-sqlite `0088_memory_owner.spec.ts` (`fix6c2-jest-ps.log`): 1 suite and 8 tests passed.
- `npx tsc --noEmit` on memory-curator `tsconfig.lib.json`, memory-curator `tsconfig.spec.json` and persistence-sqlite `tsconfig.lib.json`: 0 errors each.
- `npx eslint` on all 9 changed or new files: 0 errors and 1 warning. The warning is `no-useless-assignment` at `boot-scan-runner.ts:209` (`let entries: string[] = []`). That line predates these changes and was not touched.
- `npx ts-node --transpile-only tools/degradation-audit/check-degradation.ts`: `TOTAL 0 unsuppressed site(s)`.
- `npm run verify` and Nx were not run, as the scope required.

## Deviations

- `boot-scan-failure-ledger.ts` and its new spec are outside the original file list. The coordinator approved this.
- `memory-trigger.service.ts` was not edited. The contract change it needs is described above.
