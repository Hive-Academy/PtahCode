# Retirement review fixes R1

All paths and commands below are relative to the requested worktree.

| Finding | Fix and files | Regression coverage |
| --- | --- | --- |
| 1. Branch and parent identity | The Electron adapter commits against a private detached HEAD at the prepared SHA, verifies the candidate's sole parent, and publishes the prepared branch with an expected-old-SHA update while holding the checkout HEAD and index locks. | Real-Git integration cases advance the branch and switch the worktree to another branch after prepare. Both must refuse publication and preserve the foreign commit. |
| 2. Restore discovery | The private HEAD shares the repository's objects and hooks. The adapter verifies the recorded tree, parent and message before updating the discoverable branch. | A real pre-commit hook edits and restages a Restore carrier. A fresh adapter finds no receipt on retry. After the hook accepts, the retry publishes a distinct branch and discovery returns its verified carrier. |
| 3. Selected chains | The shared retirement resolver follows selected rows to the first surviving successor. The batch dialog recomputes the displayed link on selection changes. Apply verifies the edges and uses that same resolver for superseded and merged rows. | Service tests confirm A and B in either order, verify cancellation, archive and C on both carriers, simulate landing the writes, then replan. The rendered dialog test toggles B and checks A's displayed link. |
| 4. Clean filters | The adapter passes the repo-relative carrier path to Git when hashing writer-supplied stdin and uses the resulting blob for both indexes. | Two real-Git cases enable autocrlf and check the LF blob and exact worktree status, with and without a later edit. |
| 5. Immutable successor evidence | The batch service uses the hygiene Git port to read both carrier blobs for each edge at the prepared SHA. The predecessor retains its compare-and-replace guard. | The service spec supplies qualifying evidence in the worktree and an unrelated successor on the base. An integration test reads the base blob with a dirty carrier. |
| 6. Rollback preservation | The service passes intended writes to guarded rollback. The adapter inspects staged, unstaged, untracked and ignored state, allowing partial carrier writes that match the operation. Refusal retains the worktree and is reported by the service. | A rejecting hook leaves both versions of an unrelated staged-then-edited file intact. The existing partial-write cleanup test supplies its known writer snapshot. |

## Files by finding

- Findings 1, 2, 4, 5 and 6 — `apps/ptah-electron/src/di/task-hygiene-git.adapter.ts` and `apps/ptah-electron/src/di/task-hygiene-git.adapter.integration.spec.ts`. Unit runner expectations in `apps/ptah-electron/src/di/task-hygiene-git.adapter.spec.ts` cover rollback and invalid input.
- Findings 3, 5 and 6 — `libs/backend/task-specs/src/lib/hygiene/task-hygiene-batch.service.ts` and `libs/backend/task-specs/src/lib/hygiene/task-hygiene-batch.service.spec.ts`. Findings 5 and 6 also change `libs/backend/task-specs/src/lib/hygiene/task-hygiene-git.port.ts`.
- Finding 3 — `libs/shared/src/lib/types/rpc/rpc-tasks-hygiene.types.ts`, `libs/frontend/tasks-ui/src/lib/components/task-doctor-batch-dialog.component.ts`, its HTML template and component spec.

## Focused verification

PowerShell used `$env:npm_config_yes='false'` and `$env:NODE_OPTIONS='--max-old-space-size=6144'` for the type checks. Git mutations in the tests target scratch repositories.

| Scope | Exact command | Result |
| --- | --- | --- |
| 1, 2, 4, 5, 6 · Electron | `npx jest --config apps/ptah-electron/jest.config.ts --runInBand --coverage=false --runTestsByPath apps/ptah-electron/src/di/task-hygiene-git.adapter.spec.ts apps/ptah-electron/src/di/task-hygiene-git.adapter.integration.spec.ts` | Final run passed, 43/43. Two earlier runs each failed 7/43 on valid publications with the initial ref-transaction implementation. |
| 3, 5, 6 · batch and writer | `npx jest --config libs/backend/task-specs/jest.config.ts --runInBand --coverage=false --runTestsByPath libs/backend/task-specs/src/lib/hygiene/task-hygiene-batch.service.spec.ts libs/backend/task-specs/src/lib/task-writer.service.spec.ts` | Passed twice, 72/72 each run. |
| 3 · rendered dialog | `npx jest --config libs/frontend/tasks-ui/jest.config.ts --runInBand --coverage=false --runTestsByPath libs/frontend/tasks-ui/src/lib/components/task-doctor-batch-dialog.component.spec.ts` | Passed, 25/25 |
| 3 · shared | `npx jest --config libs/shared/jest.config.ts --runInBand --coverage=false --runTestsByPath libs/shared/src/lib/types/rpc/rpc-tasks-hygiene.types.spec.ts` | Passed, 4/4 |
| Electron | `npx tsc --noEmit --project apps/ptah-electron/tsconfig.app.json` | Passed |
| Batch service | `npx tsc --noEmit --project libs/backend/task-specs/tsconfig.lib.json` | Passed |
| Dialog | `npx tsc --noEmit --project libs/frontend/tasks-ui/tsconfig.lib.json` | Passed |
| Shared types | `npx tsc --noEmit --project libs/shared/tsconfig.lib.json` | Passed |
| Changed files | `npx eslint apps/ptah-electron/src/di/task-hygiene-git.adapter.ts apps/ptah-electron/src/di/task-hygiene-git.adapter.spec.ts apps/ptah-electron/src/di/task-hygiene-git.adapter.integration.spec.ts libs/backend/task-specs/src/lib/hygiene/task-hygiene-batch.service.ts libs/backend/task-specs/src/lib/hygiene/task-hygiene-batch.service.spec.ts libs/backend/task-specs/src/lib/hygiene/task-hygiene-git.port.ts libs/frontend/tasks-ui/src/lib/components/task-doctor-batch-dialog.component.ts libs/frontend/tasks-ui/src/lib/components/task-doctor-batch-dialog.component.html libs/frontend/tasks-ui/src/lib/components/task-doctor-batch-dialog.component.spec.ts libs/shared/src/lib/types/rpc/rpc-tasks-hygiene.types.ts libs/backend/task-specs/src/lib/task-writer.service.ts` | Passed with three max-lines warnings and zero errors |

The final focused runs passed 144 tests across six suites. All four type-checks passed. Electron and task-specs type-checks and the lint command each ran twice. Lint reported file-length warnings in the Electron adapter, batch service and task writer. The shared Jest configuration produced a module-loading warning and its suite passed. The dialog check exercised the rendered Angular component in Jest.

