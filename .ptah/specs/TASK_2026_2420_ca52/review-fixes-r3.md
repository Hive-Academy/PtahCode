# TASK_2026_2420_ca52 round-three compile fix

## Root cause and change

`libs/backend/task-specs/src/lib/git-task-folder-visibility.service.ts:351` wrote to the undeclared `observedWorktreeOwners` field. No code read that field.

Removed the stale write and its lookup in `verifyTaskRootRegistration` at `libs/backend/task-specs/src/lib/git-task-folder-visibility.service.ts:350`. The fresh scan already calls `rememberWorktreeListing` at line 468, recording both the listed spelling and the canonical key. The admission guard reads the shared provenance through `knownWorktreeOwner`. The shared helper is at `libs/backend/vscode-core/src/utils/worktree-registration.ts:16`.

`review-fixes-r2.md` records the session RPC baseline and contains no proposed edits. The registration-path search found one reference to `observedWorktreeOwners` before the fix.

The first focused RPC run compiled and exposed six test failures. At `libs/backend/rpc-handlers/src/lib/handlers/tasks-rpc.handlers.spec.ts:4303`, the five parameterized removal cases now record the removal through the shared helper before the mocked verification returns `ordinary`. At line 4331, the guarded index assertion expects the filesystem's canonical spelling, which preserves the uppercase drive letter on Windows. The unguarded assertion still checks the normalized key.

## Checks

Ran the focused commands sequentially under the repository's shared check lock with `NODE_OPTIONS=--max-old-space-size=6144`.

| Check | Result | Evidence |
| --- | --- | --- |
| `npx tsc --noEmit --project libs/backend/task-specs/tsconfig.lib.json` | PASS | Exit 0 |
| `npx tsc --noEmit --project libs/backend/rpc-handlers/tsconfig.lib.json` | PASS | Exit 0 |
| Task-specs Jest for `git-task-folder-visibility.service.spec.ts` | PASS | 1 suite, 65 tests |
| RPC Jest for `tasks-rpc.handlers.spec.ts` and `file-open-rpc.handlers.spec.ts` | PASS on rerun | 2 suites, 359 tests. Initial run failed six fixture assertions. |
| `npx eslint` on both changed TypeScript files and this report | PASS | Exit 0. The service has an existing `max-lines` warning, and ESLint has no matching configuration for the Markdown report. |

Both Jest runs used `--runInBand --coverage=false --runTestsByPath`. Node emitted an ES module loading warning for the RPC Jest config and Jest completed successfully.
