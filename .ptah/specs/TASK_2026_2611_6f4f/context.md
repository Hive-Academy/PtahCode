# Context

## Defect

`libs/backend/vscode-core/src/services/workspace-context-manager.spec.ts` fails intermittently in
CI with `Timed out waiting for shared storage`. `waitFor` stopped after 200 `setImmediate` turns.
These turns can end before the real file system work of `prepareWorkspace` ends on a loaded
machine.

## Change (test code only)

- `waitFor` now stops after 10 s of elapsed time. All its callers in the file use this bound.
- The file sets a Jest timeout of 15 s. The default of 5 s would end a test before the bound.
- No assertion changed.

## Verification

- The spec passed 10 times in sequence (12 of 12 tests) under the verify lock.
- `eslint`, `prettier --check` and `tsc --noEmit` with `tsconfig.spec.json` pass.
- The intermittent failure was not reproduced locally.
- No independent review, as requested.
