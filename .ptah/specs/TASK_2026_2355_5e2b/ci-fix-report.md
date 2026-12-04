# PR #1553 CI fixes

## Windows real Git

The worktree guard compared Git’s registered path against the caller’s spelling. A Windows temporary directory under `RUNNER~1` could resolve to the same checkout as Git’s long path and still fail the guard.

`libs/backend/vscode-core/src/utils/worktree-node-modules.ts` now compares native real paths on Windows with the existing case-insensitive path key. When the spelling changes, it checks each component for directory links before accepting the alias. The guard still requires a registered secondary checkout and protects the primary checkout. `worktree-node-modules.spec.ts` covers a short-name caller and long-name Git registration without relying on NTFS short-name generation.

## CLI and Electron registration

Both `src/git/task-cleanup.adapter.ts` modules added a runtime import from `@ptah-extension/vscode-core`. Registration loads those adapters, and the barrel reaches `di/register.ts` and `error-handling/error-handler.ts`, which imports `vscode`. Jest resolved that import to `@types/vscode/index.d.ts` and tried to execute `declare module`.

`libs/backend/platform-cli/jest.config.ts` and `libs/backend/platform-electron/jest.config.ts` now map `^vscode$` to the shared `__mocks__/vscode.ts` fixture, following the existing `rpc-handlers` and `vscode-lm-tools` configs. The mapping is scoped to the two affected Jest projects. The cleanup adapter specs also reach the barrel and already declare their own virtual VS Code mock.

## RPC handlers

`skills-sh-rpc.handlers.spec.ts` mocks `node:child_process` without `execFile`. Its imports reach `vscode-core` → `worktree-node-modules.ts` → `worktree-mutation.ts` → `process-start-time.ts`, where module initialization called `promisify(execFile)`.

`libs/backend/vscode-core/src/utils/process-start-time.ts` now constructs the promisified function inside `readProcessStartTime`, after the Linux `/proc` branch. The call runs only on platforms that use a subprocess.

## Verification

Each Jest invocation used `npx.cmd jest --config <project config> --runInBand --coverage=false --runTestsByPath <spec paths>`. Checks ran serially in the supplied Windows worktree.

- `vscode-core` unit Jest config, `worktree-node-modules.spec.ts` — passed all 7 tests, including the short-name case. An initial run found that Jest could not restore `process.platform` with `replaceProperty`. The test now restores the original property descriptor.
- `vscode-core/jest.real-git.config.ts`, `git-info.service.ref-guard.real-git.spec.ts` — passed all 9 tests on Windows, including add for an existing and a new branch, forced dirty removal, and removal of a path starting with `-`.
- `platform-cli/jest.config.ts`, `registration.spec.ts` and `task-cleanup.adapter.spec.ts` — passed both suites, 10 tests.
- `platform-electron/jest.config.ts`, `registration.workspace-state-storage.spec.ts` and `task-cleanup.adapter.spec.ts` — passed both suites, 12 tests.
- `rpc-handlers/jest.config.ts`, `skills-sh-rpc.handlers.spec.ts` — passed all 64 tests.
- `git diff --check` passed. `git grep` and the branch diff found one newly added production module-level `promisify(execFile)` call, in `process-start-time.ts`. The scoped Jest projects also cover the cleanup adapter specs that reach the same barrel.
- `npx.cmd tsc --noEmit --project libs/backend/vscode-core/tsconfig.spec.json` passed.
- `npx.cmd tsc --noEmit --project apps/ptah-electron/tsconfig.app.json` passed.
- `npx.cmd tsc --noEmit --project apps/ptah-extension-webview/tsconfig.app.json` passed.

## Handoff

All seven focused Jest suites passed, with 102 tests total. All three TypeScript checks passed. The budget monitor requested a handoff after the renderer check, so changed-file ESLint is the remaining verification. Run it from the supplied worktree:

```powershell
npx.cmd eslint libs/backend/platform-cli/jest.config.ts libs/backend/platform-electron/jest.config.ts libs/backend/vscode-core/src/utils/process-start-time.ts libs/backend/vscode-core/src/utils/worktree-node-modules.ts libs/backend/vscode-core/src/utils/worktree-node-modules.spec.ts
```

The Ptah source search stalled, so log and source inspection used `rg`, `git grep`, and PowerShell.
