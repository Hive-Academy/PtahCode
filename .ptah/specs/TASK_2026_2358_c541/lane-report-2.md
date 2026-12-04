# Cron run review fixes for #1541

## Findings

1. The SDK terminal handler accepts only a success subtype with no explicit error flag. Unknown and missing subtypes fail. Flagged success results retain redacted, capped error prose.
2. Prompt and handler jobs check file modification times against the timestamp captured immediately before marking the run started. The two-second tolerance supplements the existing nonempty-file and workspace containment checks.
3. The job store marks corrupt declarations as invalid and warns once per job ID per store instance. Dispatch fails before invoking a handler or provider. Timestamp-only updates preserve the original column until an explicit output update repairs it. Unreadable run display metadata still reads as null.
4. The RPC, MCP and service paths use the same Zod declaration schema. It rejects rooted paths, drive-relative paths, UNC paths and parent segments in either separator convention. The service validates the effective workspace and outputs on partial updates. The parser wraps Zod failures in CronJobValidationError and the RPC handler maps output validation failures to INVALID_PARAMS.
5. Error subtypes retain diagnostic strings from the SDK errors array or fall back to result prose. The runner redacts the detail before applying the summary cap.
7. Verdict declarations require a complete trimmed line in the full result text. The shared type documents the matching rule.
8. Prettier formatted the migration registry. The upgrade test verifies preexisting row identifiers, job content, run status and null defaults. The merged caller-signal test already checks the persisted skip arguments and the gateway stub retains the #1555 change.

## Files changed

- libs/backend/cron-scheduler/src/index.ts
- libs/backend/cron-scheduler/src/lib/cron-job.service.spec.ts
- libs/backend/cron-scheduler/src/lib/cron-job.service.ts
- libs/backend/cron-scheduler/src/lib/errors.ts
- libs/backend/cron-scheduler/src/lib/job-runner.spec.ts
- libs/backend/cron-scheduler/src/lib/job-runner.ts
- libs/backend/cron-scheduler/src/lib/job.store.spec.ts
- libs/backend/cron-scheduler/src/lib/job.store.ts
- libs/backend/cron-scheduler/src/lib/output-schema.ts
- libs/backend/cron-scheduler/src/lib/run.store.ts
- libs/backend/cron-scheduler/src/lib/types.ts
- libs/backend/persistence-sqlite/src/lib/migrations/0081_cron_run_terminal_detail.spec.ts
- libs/backend/persistence-sqlite/src/lib/migrations/index.ts
- libs/backend/rpc-handlers/src/lib/handlers/cron-rpc.handlers.spec.ts
- libs/backend/rpc-handlers/src/lib/handlers/cron-rpc.handlers.ts
- libs/shared/src/lib/types/rpc.types.ts

## Verification

Prettier exited 0 for the changed scheduler, RPC and migration TypeScript files, including `migrations/index.ts`. The shared DTO edit is a one-line documentation comment.

- `npx jest --config libs/backend/cron-scheduler/jest.config.ts --runInBand --coverage=false --runTestsByPath libs/backend/cron-scheduler/src/lib/job-runner.spec.ts libs/backend/cron-scheduler/src/lib/job.store.spec.ts libs/backend/cron-scheduler/src/lib/run.store.spec.ts libs/backend/cron-scheduler/src/lib/cron-job.service.spec.ts` exited 0. Four suites and 105 tests passed.

- `npx jest --config libs/backend/rpc-handlers/jest.config.ts --runInBand --coverage=false --runTestsByPath libs/backend/rpc-handlers/src/lib/handlers/cron-rpc.handlers.spec.ts` initially exited 1. Fourteen tests passed and one failed because the RPC test double lacked `get`. The double now implements the read, and the suite includes a root-clearing regression.
- `npx jest --config libs/backend/persistence-sqlite/jest.config.ts --runInBand --coverage=false --runTestsByPath libs/backend/persistence-sqlite/src/lib/migrations/0081_cron_run_terminal_detail.spec.ts` exited 0. One suite and one migration test passed.

- `npx jest --config libs/backend/vscode-lm-tools/jest.config.ts --runInBand --coverage=false --runTestsByPath libs/backend/vscode-lm-tools/src/lib/code-execution/mcp-core/cron.tools.spec.ts libs/backend/vscode-lm-tools/src/lib/code-execution/namespace-builders/cron-namespace.builder.spec.ts` exited 0. Two suites and 96 tests passed.
- `npx tsc --noEmit --project apps/ptah-electron/tsconfig.app.json` exited 0. No TypeScript diagnostics.
- `npx tsc --noEmit --project apps/ptah-extension-webview/tsconfig.app.json` exited 0 with no diagnostics.
- `npx eslint @files` exited 0 with zero errors and three existing shared DTO warnings (two unused type imports and max-lines). `@files` expands to the 16 tracked paths listed above.
- `npx ts-node --transpile-only tools/degradation-audit/check-degradation.ts` exited 0. The audit scanned 4,791 files with zero unsuppressed sites.
- `python -I D:/projects/PtahCode/.ptah/scripts/check_nonascii.py @files` initially exited 1. It found altered Unicode comments in both RPC files and encountered a cp1252 console encoding error while printing them. Restored the comments in UTF-8.
- `npx prettier --write libs/backend/cron-scheduler/src/lib/job-runner.spec.ts libs/backend/rpc-handlers/src/lib/handlers/cron-rpc.handlers.spec.ts libs/backend/rpc-handlers/src/lib/handlers/cron-rpc.handlers.ts` exited 0.
- Repeated the encoding command after formatting. It exited 0 with zero missing or new non-ASCII lines in every changed source file.

- Repeated the RPC Jest command after fixing the test double. It exited 0 with one suite and 17 tests passed.
- `npx jest --config libs/backend/cron-scheduler/jest.config.ts --runInBand --coverage=false --runTestsByPath libs/backend/cron-scheduler/src/lib/job-runner.spec.ts` exited 0 with one suite and 35 tests passed, including the final redaction and truncation assertion.
- `git diff --check` passed both before and after final formatting.

## Open items

All requested changes and focused checks are complete. The three existing shared DTO lint warnings remain. The Ptah MCP server and CLI skill discovery were unavailable in the tool catalog. Workspace inspection used PowerShell, rg and native UTF-8 edits.
