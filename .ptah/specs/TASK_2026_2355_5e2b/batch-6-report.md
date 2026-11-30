# Batch 6 — Task-create RPC error contract

## Changed files

- `libs/shared/src/lib/types/rpc/rpc-tasks.types.ts` adds `TASK_CREATE_TIMEOUT` and `TASK_CREATE_OUTCOME_UNKNOWN` to the literal union in `TasksCreateResult.error.code`.
- `libs/backend/rpc-handlers/src/lib/handlers/tasks-rpc.handlers.spec.ts` exercises the existing structured failure mapping for folder collisions and both new codes.

The RPC handler forwards the writer's error object. The renderer's task store displays its message, and the consumer search found no exhaustive create-error switch.

## Verification

- Pass (exit 0) — `npx.cmd tsc --noEmit --project apps/ptah-electron/tsconfig.app.json`
- Pass (exit 0) — `npx.cmd tsc --noEmit --project libs/backend/rpc-handlers/tsconfig.lib.json`
- Pass (exit 0, 281 tests) — `npx.cmd jest --config libs/backend/rpc-handlers/jest.config.ts --runInBand --coverage=false --runTestsByPath libs/backend/rpc-handlers/src/lib/handlers/tasks-rpc.handlers.spec.ts`. Node emitted a module-loading warning for the Jest config and the suite completed successfully.

- Pass (exit 0) — `npx.cmd tsc --noEmit --project apps/ptah-extension-webview/tsconfig.app.json`

- Pass (exit 0) — `npx.cmd tsc --noEmit --project libs/shared/tsconfig.lib.json`
- Pass (exit 0) — `npx.cmd tsc --noEmit --project libs/backend/platform-cli/tsconfig.lib.json`
- Pass (exit 0) — `npx.cmd tsc --noEmit --project libs/backend/cli-engine/tsconfig.lib.json`
- Pass (exit 0) — `npx.cmd eslint libs/shared/src/lib/types/rpc/rpc-tasks.types.ts libs/backend/rpc-handlers/src/lib/handlers/tasks-rpc.handlers.spec.ts`. ESLint skipped `@nx/enforce-module-boundaries` because the cached project graph was unavailable.

## Remaining errors in unchanged files

The focused checks reported no errors in unchanged files.

Ptah's dependency graph was still building during impact review, and a Ptah consumer search returned a partial result. I used `rg` to confirm the renderer search and the explicit `npx.cmd` commands above for diagnostics. CLI skill discovery was unavailable for this lane.
