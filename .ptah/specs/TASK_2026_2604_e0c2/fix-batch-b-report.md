# Batch B review corrections

1. Missing provider limits now replace the previous snapshot with a timestamped `unknown`. Reads within 60 seconds reuse it, and the next successful refresh restores availability.
2. Accepted chat and Ptah CLI submissions reset the budget once. Held follow-ups reset at delivery, steering, or native resume acceptance, while rejection, withdrawal, failure, and generated messages leave it used.

## Changed files

- `libs/backend/vscode-lm-tools/src/lib/code-execution/lane-availability-snapshot.ts`
- `libs/backend/vscode-lm-tools/src/lib/code-execution/lane-availability-snapshot.spec.ts`
- `libs/backend/rpc-handlers/src/lib/chat/session/user-lane-submission-recorder.ts`
- `libs/backend/rpc-handlers/src/lib/chat/session/user-lane-submission-recorder.spec.ts`
- `libs/backend/rpc-handlers/src/lib/chat/follow-up/chat-follow-up-queue.service.ts`
- `libs/backend/rpc-handlers/src/lib/chat/follow-up/chat-follow-up-queue.service.spec.ts`
- `libs/backend/rpc-handlers/src/lib/chat/session/chat-session.service.ts`
- `libs/backend/rpc-handlers/src/lib/chat/session/chat-session.delegate-first.spec.ts`
- `libs/backend/rpc-handlers/src/lib/chat/ptah-cli/chat-ptah-cli.service.ts`

## Decisions and open points

- The recorder retains the provisional lane pin and owns pending resets. The queue dependency is optional and has no DI cycle. The recorder depends on registry, configuration, logger, and delegate-first ports, and none depends on the queue. A pin registry failure preserves acceptance tracking.
- The recorder uses the message's session ID for the reset and keeps the canonical tab that recorded it, including when another tab adopts the visible queue. It arms the reset before dispatch so synchronous idle admission can claim it.
- `libs/backend/rpc-handlers/src/lib/chat/session/surface-submit-turn.service.ts` is outside the write set. Its `send` calls `note()` and can undo a rejected submission, but has no acceptance call. To preserve the reset when a Surface submission reaches a gated session, the coordinator needs to authorize wiring `submission?.accept?.()` after the adapter resolves in that file.

## Verification

Both new regressions failed before the fixes.

- `batch-b-snapshot-red` (snapshot spec, `-t 'caches missing limits'`) exited 1. 1 failed, 22 skipped. The previous `available` value survived missing limits.
- `batch-b-chat-red` (delegate-first chat spec, `-t 'keeps the small edit used when|sends a user message'`) exited 1. 2 failed, 1 passed, 13 skipped. A held follow-up and a rejected direct send both reopened the budget.

Final runs of `node scripts/verify.mjs --exec --task <task> -- npx jest --config <project>/jest.config.ts --runInBand --coverage=false --runTestsByPath <specs>`.

- `batch-b-snapshot-tests` exited 0. 1 suite, 23 tests passed.
- `batch-b-rpc-tests` exited 0. 6 suites, 121 tests passed. Covered recorder, queue, delegate-first chat, follow-up chat, provider-session continue, and permission write-site specs.
- `batch-b-ptah-cli-tests` exited 0. 1 suite, 33 tests passed.
- Node emitted an ES module loading warning for the TypeScript Jest configs. All final Jest runs completed.

- `npx tsc --noEmit --project libs/backend/rpc-handlers/tsconfig.lib.json` exited 0 with no diagnostics.
- `npx tsc --noEmit --project libs/backend/rpc-handlers/tsconfig.spec.json` exited 0 with no diagnostics.
- `npx tsc --noEmit --project libs/backend/vscode-lm-tools/tsconfig.lib.json` exited 0 with no diagnostics.
- `npx tsc --noEmit --project libs/backend/vscode-lm-tools/tsconfig.spec.json` exited 0 with no diagnostics.
- `npx eslint <the nine changed TypeScript files above>` exited 0 with 0 errors and 2 warnings. `chat-ptah-cli.service.ts:131:9` has `no-useless-assignment` for `agentName`, and `chat-session.service.ts:960:1` has `max-lines` (3,675 versus 700).
- The initial type-check surfaced two contract errors, which were corrected before the final runs. The stored snapshot type did not admit `unknown`, and a Surface test double supplies an undo-only recorder handle.

## Batch C

- R2-1. Queued acceptance resets its captured gate record, and lane events sent under a retired ID follow rebinds to the live record. A new conversation keeps the previous ID separate.
- R2-2. Pending resets survive tab closure and rebinding. Queued delivery and direct acceptance each reset once.

### Changed files

- `libs/backend/agent-sdk/src/lib/delegate-first/delegate-first.service.ts`
- `libs/backend/agent-sdk/src/lib/delegate-first/delegate-first.service.spec.ts`
- `libs/backend/rpc-handlers/src/lib/chat/session/user-lane-submission-recorder.ts`
- `libs/backend/rpc-handlers/src/lib/chat/session/user-lane-submission-recorder.spec.ts`
- `libs/backend/rpc-handlers/src/lib/chat/session/chat-session.delegate-first.spec.ts`

### Verification

Both findings reproduced before the production changes.

- `batch-c-agent-red` exited 1. 1 failed, 1 passed, 34 skipped, 0 snapshots. The lane completion under the old ID missed the live record. The new-conversation control passed.
- `batch-c-rpc-red` exited 1. 3 failed, 8 skipped, 0 snapshots. Delivery under the old ID and queued and direct acceptance after tab closure all left the budget used.

Final focused Jest runs used `node scripts/verify.mjs --exec --task <task> -- npx jest --config <project>/jest.config.ts --runInBand --coverage=false --runTestsByPath <specs>`.

- `batch-c-agent-tests` exited 0. 1 suite passed, 37 tests passed, 0 snapshots. Covered `delegate-first.service.spec.ts`.
- `batch-c-rpc-tests` exited 0. 4 suites passed, 95 tests passed, 0 snapshots. Covered `user-lane-submission-recorder.spec.ts`, `chat-session.delegate-first.spec.ts`, `chat-follow-up-queue.service.spec.ts`, and `surface-submit-turn.service.spec.ts`.
- `batch-c-write-audit` exited 1. 1 suite failed, 1 test failed, 18 passed, 0 snapshots. `permission-write-sites.spec.ts` reported `count mismatch: chat/session/user-lane-submission-recorder.ts › UserLaneSubmissionRecorder.note › set:dynamic expected 1, got 2`.
- Node emitted an ES module loading warning for both TypeScript Jest configs. All suites ran.

- `npx tsc --noEmit --project libs/backend/agent-sdk/tsconfig.lib.json` exited 0 with no diagnostics.
- `npx tsc --noEmit --project libs/backend/agent-sdk/tsconfig.spec.json` initially exited 2 with TS2322 at line 165 of the new spec because the event accepts `true | undefined`. After correcting the fixture, it exited 0 with no diagnostics and the SDK suite passed again.
- `npx tsc --noEmit --project libs/backend/rpc-handlers/tsconfig.lib.json` exited 0 with no diagnostics.
- `npx tsc --noEmit --project libs/backend/rpc-handlers/tsconfig.spec.json` exited 0 with no diagnostics.
- `npx eslint <the five changed TypeScript files above>` exited 0 with 0 errors and 0 warnings.
- `ptah_get_diagnostics` reported clean coverage with 0 errors and 0 warnings for the five changed files.

### Decisions and open points

- Moved session aliases are bounded to 300 entries. The lookup follows chains, and resolving or inheriting an ID as a real session removes its alias. A captured reset falls back to normal lookup if the original record is unavailable.
- Pending resets use the queue item's session ID and client message ID, with FIFO eviction at 256 entries. Existing reset-only recorder callers continue to use the acceptance-time reset.
- The coordinator needs to update the reviewed recorder write-site count from 1 to 2 for the additional in-memory `Map.set`. The inventory spec falls outside the Batch C write set.
- The coordinator's Surface acceptance correction passed its focused suite. Round 2 finding R2-3, early reset of Ptah CLI follow-ups during an active turn, remains outside Batch C.
