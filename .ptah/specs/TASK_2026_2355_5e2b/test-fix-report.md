# Related-test failure triage

Base commit `97be5a4b1`. Class A means a source defect introduced by the task, B means a fixture or test configuration needs to follow the change, and C means unrelated or environmental evidence.

| Failure | Class | Root cause and fix | Files | Check |
| --- | --- | --- | --- | --- |
| vscode-core worktree default and explicit paths | B | The one-command Git stub returned an empty common directory. The fixture now models Git discovery, registrations and checkout creation with isolated temporary paths. | `git-info.service.spec.ts` | 196 passed |
| vscode-core minimum Git version | A + B | The managed add path stopped translating Git's unsupported `--end-of-options` error. Restored the compatibility message and made the fixture return the error on checkout after discovery. | `agent-worktree-admin.ts`, `git-info.service.spec.ts` | Same 196-test run |
| task-specs create write-settle signal | A | Write tracking started in a microtask, leaving a valid create invisible to immediate observers. Count the write synchronously while deferring execution until the request is registered. | `task-writer.service.ts` | 18 passed |
| cli-agent-runtime account refusal rollback, four cases | B | Failed starts now remain in the registry. Assert the terminal failed record alongside the existing typed refusal, rollback and parent-isolation assertions. | `session-spawner.accounts.spec.ts` | 5 passed |
| vscode-lm-tools MCP worktree capture | B | The partial core mock omitted managed worktree add and ref validation. Stub the new boundary, preserve the add-failure case and assert the dependency link status. | `ptah-api-builder.service.spec.ts` | 43 passed |
| vscode-lm-tools canonical-path navigation | C | Windows refused to create the directory symlink with EPERM. The navigation spec and implementation have no diff from the base commit. | `code-namespace.nav.spec.ts`, `code-namespace.builder.ts` | Original related log |
| rpc-handlers worker startup, nine suites | C | Workers reached Jest's retry limit in 1.17 seconds with zero tests. An initial grouped in-band run stalled. Three smaller in-band runs passed all nine suites without RPC edits. | Nine suites listed below | 532 passed |
| platform-electron runner exit | C | Original log records only a nonzero Jest exit. The changed Electron cleanup adapter suite passed in band. The original exit reason is unresolved. | `platform-electron/src/git/task-cleanup.adapter.spec.ts` | 9 passed |
| platform-cli runner exit and focused TS2322 | B | The new runtime import exercises a Zod discriminated union through the core barrel. The CLI spec compiler inferred optional `identity`. Enabling only strict null checks subsequently inferred an empty queue array as `never[]`. Match the production CLI compiler's full `strict` setting. The original log records only a nonzero Jest exit. | `platform-cli/tsconfig.spec.json` | 9 passed |
| task-end-hook runner exit | C | Original log records only a nonzero Jest exit. Both directly affected suites passed in band. The original exit reason is unresolved. | `task-close-out.service.spec.ts`, `ignored-files.walker.spec.ts` | 19 passed |

## Decisions

- Keep the navigation failure outside the fixes because the base files match and the failure is a Windows filesystem privilege error.
- Match the production CLI's `strict` setting in its spec config to preserve validation and diagnostics. The spec setting is reversible.
- Skill discovery was unavailable through a host skill loader in this lane. Ptah file search returned zero task files and native `rg --files` located the existing task folder.

## Focused Jest commands and results

- Pass, 9 tests. `npx.cmd jest --config libs/backend/platform-electron/jest.config.ts --runInBand --coverage=false --runTestsByPath libs/backend/platform-electron/src/git/task-cleanup.adapter.spec.ts`
- Initial CLI run failed before executing tests with TS2322 in `provider-account.schemas.ts:119`. `npx.cmd jest --config libs/backend/platform-cli/jest.config.ts --runInBand --coverage=false --runTestsByPath libs/backend/platform-cli/src/git/task-cleanup.adapter.spec.ts`
- The same CLI command initially exposed TS2345 and TS2365 with strict null checks alone, then passed all 9 tests with full strict mode.
- Pass, 19 tests. `npx.cmd jest --config libs/backend/task-end-hook/jest.config.ts --runInBand --coverage=false --runTestsByPath libs/backend/task-end-hook/src/lib/close-out/task-close-out.service.spec.ts libs/backend/task-end-hook/src/lib/dispose/ignored-files.walker.spec.ts`
- Initial pass, 196 tests. `npx.cmd jest --config libs/backend/vscode-core/jest.config.ts --runInBand --coverage=false --runTestsByPath libs/backend/vscode-core/src/services/git-info.service.spec.ts`
- Two nonrecursive-teardown iterations of the same Git command passed 195 tests and failed explicit-path fixture cleanup with ENOENT. The final fixture creates and records each directory once. The final rerun passed all 196 tests.
- Pass, 18 tests. `npx.cmd jest --config libs/backend/task-specs/jest.config.ts --runInBand --coverage=false --runTestsByPath libs/backend/task-specs/src/lib/task-writer.settle.spec.ts libs/backend/task-specs/src/lib/task-writer.create-race.spec.ts`
- Pass, 5 tests. `npx.cmd jest --config libs/backend/cli-agent-runtime/jest.config.ts --runInBand --coverage=false --runTestsByPath libs/backend/cli-agent-runtime/src/lib/session-children/session-spawner.accounts.spec.ts`
- Pass, 43 tests. `npx.cmd jest --config libs/backend/vscode-lm-tools/jest.config.ts --runInBand --coverage=false --runTestsByPath libs/backend/vscode-lm-tools/src/lib/code-execution/ptah-api-builder.service.spec.ts`
- Stopped after seven minutes without a suite result. CPU and write activity had flattened near the end. `npx.cmd jest --config libs/backend/rpc-handlers/jest.config.ts --runInBand --coverage=false --runTestsByPath libs/backend/rpc-handlers/src/lib/handlers/output-style-rpc.handlers.spec.ts libs/backend/rpc-handlers/src/lib/register-shared-rpc-handlers.activation.spec.ts libs/backend/rpc-handlers/src/lib/chat/session/chat-session-history-page.spec.ts libs/backend/rpc-handlers/src/lib/rpc-allowlist.spec.ts libs/backend/rpc-handlers/src/lib/host-profile/resolve-handler-plan.spec.ts libs/backend/rpc-handlers/src/lib/register-shared-rpc-handlers.spec.ts libs/backend/rpc-handlers/src/lib/host-profile/manifest.spec.ts libs/backend/rpc-handlers/src/lib/handlers/tasks-rpc.handlers.spec.ts libs/backend/rpc-handlers/src/lib/handlers/chat-rpc.handlers.spec.ts`
- Pass, 281 tests. `npx.cmd jest --config libs/backend/rpc-handlers/jest.config.ts --runInBand --coverage=false --runTestsByPath libs/backend/rpc-handlers/src/lib/handlers/tasks-rpc.handlers.spec.ts`
- Pass, 96 tests. `npx.cmd jest --config libs/backend/rpc-handlers/jest.config.ts --runInBand --coverage=false --runTestsByPath libs/backend/rpc-handlers/src/lib/handlers/chat-rpc.handlers.spec.ts`
- Pass, 7 suites and 155 tests. `npx.cmd jest --config libs/backend/rpc-handlers/jest.config.ts --runInBand --coverage=false --runTestsByPath libs/backend/rpc-handlers/src/lib/handlers/output-style-rpc.handlers.spec.ts libs/backend/rpc-handlers/src/lib/register-shared-rpc-handlers.activation.spec.ts libs/backend/rpc-handlers/src/lib/chat/session/chat-session-history-page.spec.ts libs/backend/rpc-handlers/src/lib/rpc-allowlist.spec.ts libs/backend/rpc-handlers/src/lib/host-profile/resolve-handler-plan.spec.ts libs/backend/rpc-handlers/src/lib/register-shared-rpc-handlers.spec.ts libs/backend/rpc-handlers/src/lib/host-profile/manifest.spec.ts`

Final focused Jest results total 831 passing tests across 18 suites. The Windows symlink privilege failure is recorded from the original run. Three original project-level exits had no underlying exception in their logs. The focused checks cover their directly affected adapter and close-out files.

Scoped `ptah_get_diagnostics` did not return a TypeScript result for the five changed TypeScript files after two 45-second waits. The focused Jest runs completed with each project's configured transformer diagnostics. The base-relative `git diff --check` passed for all six changed implementation, fixture, and configuration files.
