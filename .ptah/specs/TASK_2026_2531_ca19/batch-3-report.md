# Batch 3 · PR mention scanner and Electron scheduling

A due, opted-in Electron poll collects eligible PR heads from the successful discovery attempt. The orchestrator records discovery success before scanning. Startup, Refresh, and ordinary discovery retain the one-argument call. The scanner uses the batch 1 GitHub capability and batch 2 queue APIs. Review core registers the scanner with existing tokens.

The scanner has a 30-second deadline per repository. Rate-limit retry times are kept in memory per repository. A typed collaborator permission 403 stops that repository for the tick and emits one sanitized operator message. A post-commit reaction requires the existing host publication guard and a fresh opt-in and publication-policy check.

## Files changed

- `libs/backend/review-core/src/di/registration.ts`
- `libs/backend/review-core/src/lib/review-mention-scanner.service.ts`
- `libs/backend/review-core/src/lib/review-mention-scanner.service.spec.ts`
- `libs/backend/review-core/src/lib/review-orchestrator.service.ts`
- `libs/backend/review-core/src/lib/review-orchestrator.service.spec.ts`
- `libs/backend/review-core/src/lib/stages/discovery-stage.runner.ts`
- `libs/backend/review-core/src/lib/stages/discovery-stage.runner.spec.ts`
- `apps/ptah-electron/src/services/review/review-sync-schedule.service.ts`
- `apps/ptah-electron/src/services/review/review-sync-schedule.service.spec.ts`
- `apps/ptah-electron/src/activation/review-worker.activation.spec.ts`
- `.ptah/specs/TASK_2026_2531_ca19/batch-3-report.md`

## Focused checks

- 113 passed, 0 failed across 3 suites. `npx jest --config libs/backend/review-core/jest.config.ts --runInBand --coverage=false --runTestsByPath libs/backend/review-core/src/lib/review-mention-scanner.service.spec.ts libs/backend/review-core/src/lib/review-orchestrator.service.spec.ts libs/backend/review-core/src/lib/stages/discovery-stage.runner.spec.ts`
- 16 passed, 0 failed across 2 suites. `npx jest --config apps/ptah-electron/jest.config.ts --runInBand --coverage=false --runTestsByPath apps/ptah-electron/src/services/review/review-sync-schedule.service.spec.ts apps/ptah-electron/src/activation/review-worker.activation.spec.ts`
- Passed with 0 errors. `npx tsc --noEmit --project libs/backend/review-core/tsconfig.lib.json`
- Passed with 0 errors. `npx tsc --noEmit --project apps/ptah-electron/tsconfig.app.json`
- Passed with 0 errors and 9 existing unused catch-binding warnings across 10 files. `npx eslint libs/backend/review-core/src/di/registration.ts libs/backend/review-core/src/lib/review-mention-scanner.service.ts libs/backend/review-core/src/lib/review-mention-scanner.service.spec.ts libs/backend/review-core/src/lib/review-orchestrator.service.ts libs/backend/review-core/src/lib/review-orchestrator.service.spec.ts libs/backend/review-core/src/lib/stages/discovery-stage.runner.ts libs/backend/review-core/src/lib/stages/discovery-stage.runner.spec.ts apps/ptah-electron/src/services/review/review-sync-schedule.service.ts apps/ptah-electron/src/services/review/review-sync-schedule.service.spec.ts apps/ptah-electron/src/activation/review-worker.activation.spec.ts`

Two intermediate review-core runs each passed one suite and stopped two suites at TypeScript compilation. The first exposed fixture and private-method access errors. The second exposed nullable metadata filtering. The final run passed all three suites. Node emitted a module-format warning while loading the review-core Jest config.

## Scanner test matrix

| Plan coverage | Evidence |
| --- | --- |
| Opt-in, ordering and host compatibility | Scanner tests cover missing and false settings, missing port and queue capabilities, one authenticated login lookup, and ascending PR order. |
| Exact command and trust boundary | Scanner tests cover both case-insensitive whole commands, tabs, self-comments, null authors, partial names, quotes, inline code, extra prose, newlines between tokens, slash commands, and pre-activation creations. Queue calls contain only target identities and numeric receipt metadata. |
| Effective permissions and bot scope | Scanner tests call the production adapter with mocked GitHub responses for none, read, unknown, 404, write, maintain, and admin. The denial cases allow a subsequent writer. A collaborator permission 403 stops the repository with one sanitized status. Another repository can continue. |
| Transient errors and deadlines | Tests cover missing token, malformed response, network failure, 5xx, 403 and 429 retry times, denied receipts preserved without a watermark, incomplete pages, cancellation, and a timed-out operation that settles late. |
| Activation, paging and edits | Tests cover the floor, a deferred future floor, full pagination before a decision, one-second overlap, deduplication across pages, an unmatched comment edited into a command, and edited receipts. |
| Eligibility and durable decision | Scanner tests cover closed, draft, fork, untrusted-author, and changed-SHA cases. The scanner sends authorized comments in one decision and respects the queue's consumed result. Batch 2 covers busy and coalesced receipt dispositions in SQLite. |
| Reaction | Scanner tests cover committed acceptance, host publication guard, persisted and current dry-run, global and repository pauses, current opt-out, and one attempt after reaction failure. |
| Discovery, scheduling and activation | Discovery tests collect skipped heads across pages. Orchestrator tests cover fresh retry snapshots, successful poll accounting, scan failure isolation, and discovery-only calls. Electron tests exercise the existing registration and due, early, disabled, aborted, and failed ticks. |

## Write-set extensions

None.

## Open risks

- A busy or large low-numbered PR can use the repository's scan budget and delay later PRs. The plan requires ascending order.
- A restart clears in-memory rate-limit backoff. A crash between commit and acknowledgement can lose the optional reaction while the receipt and review attempt remain durable.
- Tests use local doubles and mocked GitHub HTTP. Rendered Electron verification and independent code review are owned by the coordinator.
