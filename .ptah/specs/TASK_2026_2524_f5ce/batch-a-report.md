# Batch A close-out

## Changes and coverage

- 1a. The Electron close-out port returns `{ kind: 'unknown' }` for GitInvalidRefError and logs a fixed debug message without input or exception details. Other thrown errors retain lookupFailed. The composition spec exercises the registered port with a fake service using assertSafeRef and a simulated timeout.
- 1b. SQLite now accepts a different normalized concrete worktree on matching linked runs when the incoming observation is linked, the path and branch are nonblank, the path differs from the main root, and both cleanup steps are pending or refused. The transaction preserves attempts and completed memory and learning steps. Only no-task-worktree cleanup refusals reset. The existing main-root placeholder enrichment remains independent of the concrete replacement guard. Removal inspection and schemas are unchanged.
- Store coverage checks pending replacement across equivalent roots, completed memory and learning, either cleanup step running, worktree ok, branch skipped, stale refusal attempts, and identity conflicts. Existing placeholder and unlinked tests passed unchanged.

## Focused checks

All four commands exited 0. Jest reported 117 passed and one existing Windows-only scan test skipped on Linux. Both backend Jest configurations emitted Node module-loading warnings before completing.

```sh
npx jest --config apps/ptah-electron/jest.config.ts --runInBand --coverage=false --runTestsByPath apps/ptah-electron/src/di/task-end-hook-composition.spec.ts
```

35 passed.

```sh
npx jest --config libs/backend/task-end-hook/jest.config.ts --runInBand --coverage=false --runTestsByPath libs/backend/task-end-hook/src/lib/persistence/sqlite-task-end.store.spec.ts libs/backend/task-end-hook/src/lib/close-out/task-pr-reconcile-scan.spec.ts
```

52 passed, one Windows-only test skipped.

```sh
npx jest --config libs/backend/vscode-lm-tools/jest.config.ts --runInBand --coverage=false --runTestsByPath libs/backend/vscode-lm-tools/src/lib/code-execution/namespace-builders/task-close-out.namespace.spec.ts
```

30 passed.

```sh
npx eslint apps/ptah-electron/src/di/task-end-hook-composition.ts apps/ptah-electron/src/di/task-end-hook-composition.spec.ts libs/backend/task-end-hook/src/lib/persistence/sqlite-task-end.store.ts libs/backend/task-end-hook/src/lib/persistence/sqlite-task-end.store.spec.ts
```

ESLint reported zero errors and one max-lines warning in the already oversized store. The module-boundaries rule skipped because the project graph was uncached.
