# TASK_2026_2434_eb52 round-2 review fixes

All paths and commands are relative to the `fix/task-sibling-followups` worktree.

| Finding | Fix | Changed files | Regression and checks |
| --- | --- | --- | --- |
| R2-1 · Windows native resume | The live runtime could fold directory case while the organization writer retained the persisted spelling. The guard now resolves the canonical session ID, reads its persisted metadata, verifies the live and persisted roots with the builder’s existing canonical path helper, and queries the writer’s normalized **persisted** key. For an identified caller with a bound store, failed attribution, an unverifiable partition, or a rejected lookup requires an explicit worktree path. Sessionless calls retain their existing behavior. | In `libs/backend/vscode-lm-tools/src/lib/code-execution/`, `ptah-api-builder.service.ts`, `namespace-builders/tasks-namespace.builder.ts`, and both adjacent specs. | The provider-resume matrix uses `d:/work/project` and `D:\Work\Project` for sibling-linked, unlinked, and default-root-linked callers. The builder tests include missing, blank and mismatched persisted roots. Namespace tests exercise create/update and an asynchronous lookup rejection. **D15 Jest, D15 TS, Electron TS, ESLint.** |
| R2-2 · Board refresh spanning the deadline | The scheduler treated an old request’s late completion as a fresh scan. It now compares the start and completion times against the armed deadline, releases the latest request’s in-flight slot, rechecks visibility and eligibility, and starts one background fetch if due. The next interval runs from the qualifying fetch’s completion. | In `libs/frontend/tasks-ui/src/lib/services/`, `tasks-store.service.ts` and `tasks-store.service.spec.ts`. | The fake clock starts a focus fetch at 59,999 ms and returns cached sibling rows at 60,001 ms. The test sees a single immediate follow-up, the removal of the stale row, and a full minute before the following fetch. **UI Jest, UI TS, Renderer TS, ESLint.** |
| R2-3 · Mixed-filesystem sibling rows | One sensitive exact copy could veto a verified alias, while grouping all folded names could hide distinct tasks. Grouping now keeps each spelling’s exact copies together and evaluates mutual alias evidence between spellings. Exact-only copies on one side can join a verified pair. When both sides have holders distinguishing the spellings, the reader preserves both IDs. Git order still determines carrier fallback. | In `libs/backend/task-specs/src/lib/`, `sibling-task-reader.ts` and `sibling-task-reader.spec.ts`. | Sibling-only fixtures verify one row with two copies when a sensitive checkout shares one spelling, and exactly two rows with their respective copies when the sensitive checkout contains both spellings. **Task specs Jest, Task specs TS, Electron TS, ESLint.** |
| R2-4 · Indexed-write fan-out | Indexed status and metadata writes now return after the writer finishes and discover affected boards independently. The Git visibility service reuses a cached registration match or coalesces concurrent Git-only lookups. Discovery reads no specs directories on the cold fallback. Only matching non-hygiene boards receive a forced refresh and subsequent notification. Invalidation errors are logged independently of the committed write. | `libs/backend/rpc-handlers/src/lib/handlers/tasks-rpc.handlers.ts` and its spec. In `libs/backend/task-specs/src/lib/`, `task-folder-visibility.port.ts`, `git-task-folder-visibility.service.ts` and the latter’s spec. | Both indexed-write regressions keep an unrelated lookup pending while the write returns and two matching boards are notified. The visibility-service regression checks a coalesced cold lookup, zero specs-directory reads, and reuse of a warm match. The existing hygiene refusal tests remain in the RPC suite. **RPC Jest, Task specs Jest, RPC TS, Task specs TS, Electron TS, ESLint.** |

## Focused verification

Commands ran serially in PowerShell with `$env:NODE_OPTIONS='--max-old-space-size=6144'` and `$env:npm_config_offline='true'`.

- **UI Jest** · PASS · 361 tests across four suites.

  `npx jest --config libs/frontend/tasks-ui/jest.config.ts --runInBand --coverage=false --runTestsByPath libs/frontend/tasks-ui/src/lib/services/tasks-store.service.spec.ts libs/frontend/tasks-ui/src/lib/components/tasks-view.component.spec.ts libs/frontend/tasks-ui/src/lib/components/board/task-list.component.spec.ts libs/frontend/tasks-ui/src/lib/components/detail/task-detail-header.component.spec.ts`

- **UI TS** · PASS · exit 0.

  `npx tsc --noEmit --project libs/frontend/tasks-ui/tsconfig.lib.json`

- **Renderer TS** · PASS · exit 0.

  `npx tsc --noEmit --project apps/ptah-extension-webview/tsconfig.app.json`

- **Task specs Jest** · First run failed to compile with TS2551 because the folder holder lacked the folder list used by the carrier parser. Restored the field. Both subsequent runs passed all 76 tests across the two suites, including the final run after replacing a non-null assertion in the visibility fixture.

  `npx jest --config libs/backend/task-specs/jest.config.ts --runInBand --coverage=false --runTestsByPath libs/backend/task-specs/src/lib/sibling-task-reader.spec.ts libs/backend/task-specs/src/lib/git-task-folder-visibility.service.spec.ts`

- **D15 Jest** · PASS · 211 tests across two suites.

  `npx jest --config libs/backend/vscode-lm-tools/jest.config.ts --runInBand --coverage=false --runTestsByPath libs/backend/vscode-lm-tools/src/lib/code-execution/ptah-api-builder.service.spec.ts libs/backend/vscode-lm-tools/src/lib/code-execution/namespace-builders/tasks-namespace.builder.spec.ts`

- **RPC Jest** · PASS · 335 tests.

  `npx jest --config libs/backend/rpc-handlers/jest.config.ts --runInBand --coverage=false --runTestsByPath libs/backend/rpc-handlers/src/lib/handlers/tasks-rpc.handlers.spec.ts`

- **Task specs TS** · PASS · exit 0.

  `npx tsc --noEmit --project libs/backend/task-specs/tsconfig.lib.json`

- **D15 TS** · PASS · exit 0.

  `npx tsc --noEmit --project libs/backend/vscode-lm-tools/tsconfig.lib.json`

- **RPC TS** · PASS · exit 0.

  `npx tsc --noEmit --project libs/backend/rpc-handlers/tsconfig.lib.json`

- **Electron TS** · PASS · exit 0.

  `npx tsc --noEmit --project apps/ptah-electron/tsconfig.app.json`

- **ESLint** · PASS · zero errors and seven warnings across 23 changed files. Six are file-length warnings. The seventh flags an unused assignment to `moved` in `task-list.component.ts`.

  `npx eslint libs/backend/rpc-handlers/src/lib/handlers/tasks-rpc.handlers.spec.ts libs/backend/rpc-handlers/src/lib/handlers/tasks-rpc.handlers.ts libs/backend/task-specs/src/lib/git-task-folder-visibility.service.spec.ts libs/backend/task-specs/src/lib/git-task-folder-visibility.service.ts libs/backend/task-specs/src/lib/sibling-task-reader.spec.ts libs/backend/task-specs/src/lib/sibling-task-reader.ts libs/backend/task-specs/src/lib/task-folder-visibility.port.ts libs/backend/vscode-lm-tools/src/lib/code-execution/namespace-builders/tasks-namespace.builder.spec.ts libs/backend/vscode-lm-tools/src/lib/code-execution/namespace-builders/tasks-namespace.builder.ts libs/backend/vscode-lm-tools/src/lib/code-execution/ptah-api-builder.service.spec.ts libs/backend/vscode-lm-tools/src/lib/code-execution/ptah-api-builder.service.ts libs/frontend/tasks-ui/src/lib/components/board/task-card.component.ts libs/frontend/tasks-ui/src/lib/components/board/task-list.component.spec.ts libs/frontend/tasks-ui/src/lib/components/board/task-list.component.ts libs/frontend/tasks-ui/src/lib/components/detail/task-detail-header.component.spec.ts libs/frontend/tasks-ui/src/lib/components/detail/task-detail-header.component.ts libs/frontend/tasks-ui/src/lib/components/detail/task-detail.component.ts libs/frontend/tasks-ui/src/lib/components/tasks-view.component.spec.ts libs/frontend/tasks-ui/src/lib/components/tasks-view.component.ts libs/frontend/tasks-ui/src/lib/services/tasks-store.service.spec.ts libs/frontend/tasks-ui/src/lib/services/tasks-store.service.ts libs/frontend/tasks-ui/src/lib/components/board/task-worktree-badges.component.ts libs/frontend/tasks-ui/src/lib/task-worktree-presentation.ts`

All four review findings have regression coverage. The final focused runs passed 983 tests across nine suites and six TypeScript projects, including Electron and the webview renderer.
