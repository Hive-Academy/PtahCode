# Issue 1541

Migration 0081 adds nullable execution detail and output declarations. It preserves the existing status constraint and existing rows. The runner checks the SDK subtype before reading prose, requires a terminal result, and records redacted, length-limited terminal detail independently of the verdict. A failed output check and its missing-output list are written together. Abort source and skipped status are also written together.

File checks require a regular nonempty file within the declared workspace, with lexical and real-path containment checks. Verdict markers use the full result before summary truncation or MCP warning decoration. Successful named handlers use their returned summary when outputs are declared. An empty declaration list clears requirements on update.

## Files changed

- `libs/backend/cron-scheduler/src/index.ts`
- `libs/backend/cron-scheduler/src/lib/types.ts`
- `libs/backend/cron-scheduler/src/lib/cron-job.service.ts`
- `libs/backend/cron-scheduler/src/lib/cron-job.service.spec.ts`
- `libs/backend/cron-scheduler/src/lib/job-runner.ts`
- `libs/backend/cron-scheduler/src/lib/job-runner.spec.ts`
- `libs/backend/cron-scheduler/src/lib/job.store.ts`
- `libs/backend/cron-scheduler/src/lib/job.store.spec.ts`
- `libs/backend/cron-scheduler/src/lib/run.store.ts`
- `libs/backend/cron-scheduler/src/lib/run.store.spec.ts`
- `libs/backend/cron-scheduler/src/lib/output-schema.ts`
- `libs/backend/persistence-sqlite/src/lib/migrations/index.ts`
- `libs/backend/persistence-sqlite/src/lib/migrations/0081_cron_run_terminal_detail.ts`
- `libs/backend/persistence-sqlite/src/lib/migrations/0081_cron_run_terminal_detail.spec.ts`
- `libs/shared/src/lib/types/rpc.types.ts`
- `libs/backend/rpc-handlers/src/lib/handlers/cron-rpc.handlers.ts`
- `libs/backend/rpc-handlers/src/lib/handlers/cron-rpc.handlers.spec.ts`
- `libs/backend/vscode-lm-tools/src/lib/code-execution/mcp-core/cron.tools.ts`
- `libs/backend/vscode-lm-tools/src/lib/code-execution/namespace-builders/cron-namespace.builder.ts`

## Verification

The first scheduler Jest run passed the runner and both store suites. The service suite had one failing assertion (91 passed, 1 failed) because its fixture expected an uppercase Windows drive letter after workspace normalization. The fixture now uses the normalizer and checks output declarations.

- `npx jest --config libs/backend/cron-scheduler/jest.config.ts --runInBand --coverage=false --runTestsByPath libs/backend/cron-scheduler/src/lib/job-runner.spec.ts libs/backend/cron-scheduler/src/lib/job.store.spec.ts libs/backend/cron-scheduler/src/lib/run.store.spec.ts libs/backend/cron-scheduler/src/lib/cron-job.service.spec.ts` initially exited 1 as described above.
- `npx jest --config libs/backend/persistence-sqlite/jest.config.ts --runInBand --coverage=false --runTestsByPath libs/backend/persistence-sqlite/src/lib/migrations/0081_cron_run_terminal_detail.spec.ts` exited 0 with 1 test passed.
- `npx jest --config libs/backend/rpc-handlers/jest.config.ts --runInBand --coverage=false --runTestsByPath libs/backend/rpc-handlers/src/lib/handlers/cron-rpc.handlers.spec.ts` exited 0 with 15 tests passed, including write-boundary validation.

- `npx jest --config libs/backend/vscode-lm-tools/jest.config.ts --runInBand --coverage=false --runTestsByPath libs/backend/vscode-lm-tools/src/lib/code-execution/mcp-core/cron.tools.spec.ts libs/backend/vscode-lm-tools/src/lib/code-execution/namespace-builders/cron-namespace.builder.spec.ts` exited 0 with 96 tests passed.

- `npx tsc --noEmit --project apps/ptah-electron/tsconfig.app.json` exited 0 with no diagnostics.
- `npx tsc --noEmit --project apps/ptah-extension-webview/tsconfig.app.json` exited 0 with no diagnostics.
- `npx ts-node --transpile-only tools/degradation-audit/check-degradation.ts` exited 0. It scanned 4,791 files and found 0 unsuppressed sites.
- The scheduler Jest command above was rerun against the final changes. It exited 0 with 4 suites and 93 tests passed.
- `npx eslint libs/backend/cron-scheduler/src/index.ts libs/backend/cron-scheduler/src/lib/cron-job.service.spec.ts libs/backend/cron-scheduler/src/lib/cron-job.service.ts libs/backend/cron-scheduler/src/lib/job-runner.spec.ts libs/backend/cron-scheduler/src/lib/job-runner.ts libs/backend/cron-scheduler/src/lib/job.store.spec.ts libs/backend/cron-scheduler/src/lib/job.store.ts libs/backend/cron-scheduler/src/lib/run.store.spec.ts libs/backend/cron-scheduler/src/lib/run.store.ts libs/backend/cron-scheduler/src/lib/types.ts libs/backend/persistence-sqlite/src/lib/migrations/index.ts libs/backend/rpc-handlers/src/lib/handlers/cron-rpc.handlers.spec.ts libs/backend/rpc-handlers/src/lib/handlers/cron-rpc.handlers.ts libs/backend/vscode-lm-tools/src/lib/code-execution/mcp-core/cron.tools.ts libs/backend/vscode-lm-tools/src/lib/code-execution/namespace-builders/cron-namespace.builder.ts libs/shared/src/lib/types/rpc.types.ts libs/backend/cron-scheduler/src/lib/output-schema.ts libs/backend/persistence-sqlite/src/lib/migrations/0081_cron_run_terminal_detail.spec.ts libs/backend/persistence-sqlite/src/lib/migrations/0081_cron_run_terminal_detail.ts` exited 0 with 0 errors and 3 warnings in rpc.types.ts (two existing unused imports and file length). The Nx boundary rule reported that the project graph cache was unavailable and skipped that check.
- `python -I D:/projects/PtahCode/.ptah/scripts/check_nonascii.py libs/backend/cron-scheduler/src/index.ts libs/backend/cron-scheduler/src/lib/cron-job.service.spec.ts libs/backend/cron-scheduler/src/lib/cron-job.service.ts libs/backend/cron-scheduler/src/lib/job-runner.spec.ts libs/backend/cron-scheduler/src/lib/job-runner.ts libs/backend/cron-scheduler/src/lib/job.store.spec.ts libs/backend/cron-scheduler/src/lib/job.store.ts libs/backend/cron-scheduler/src/lib/run.store.spec.ts libs/backend/cron-scheduler/src/lib/run.store.ts libs/backend/cron-scheduler/src/lib/types.ts libs/backend/persistence-sqlite/src/lib/migrations/index.ts libs/backend/rpc-handlers/src/lib/handlers/cron-rpc.handlers.spec.ts libs/backend/rpc-handlers/src/lib/handlers/cron-rpc.handlers.ts libs/backend/vscode-lm-tools/src/lib/code-execution/mcp-core/cron.tools.ts libs/backend/vscode-lm-tools/src/lib/code-execution/namespace-builders/cron-namespace.builder.ts libs/shared/src/lib/types/rpc.types.ts libs/backend/cron-scheduler/src/lib/output-schema.ts libs/backend/persistence-sqlite/src/lib/migrations/0081_cron_run_terminal_detail.spec.ts libs/backend/persistence-sqlite/src/lib/migrations/0081_cron_run_terminal_detail.ts` exited 0. Every changed source file had 0 new non-ASCII lines. One superseded comment about abort reasons was removed.
- `git diff --check` passed.

## Open items

The lint limitation above is the only outstanding verification caveat. Ptah MCP tools and CLI skill discovery were unavailable in the tool catalog. Used rg, PowerShell, and native UTF-8 edits. No UI changes.
