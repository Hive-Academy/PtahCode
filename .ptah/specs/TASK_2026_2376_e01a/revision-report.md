# Episode 1 Setup auth isolation revision

Revised the two confirmed findings from `code-review.md` on `fix/e01-setup-auth-isolation` at `025c06972`.

- Serious finding. Adapter initialization now resolves the configured Claude CLI or the bundled `extensionPath/cli.js` before returning from failed main-chat auth. The failure still records the auth error, emits one failed initialization event, and returns `false`. If CLI discovery itself throws after auth fails, the existing initialization catch reports the discovery exception and retains the main-chat auth error in health.
- Minor finding. One-shot health admission runs before either CLI path lookup. The implicit Codex failure and the unrelated health error with explicit auth both reject without touching either CLI path lookup or loading the SDK query function. The existing explicit Setup credentials, credential isolation, and provider submission tests still pass.

## Files changed

- `libs/backend/agent-sdk/src/lib/sdk-agent-adapter.ts`
- `libs/backend/agent-sdk/src/lib/sdk-agent-adapter.spec.ts`
- `libs/backend/agent-sdk/src/lib/helpers/sdk-query-runner.service.ts`
- `libs/backend/agent-sdk/src/lib/helpers/sdk-query-runner.service.spec.ts`
- `.ptah/specs/TASK_2026_2376_e01a/revision-report.md`

The reviewer report and pre-existing unrelated changes were preserved. The Marketing-bound `ptah_inspect` could not open the source worktree, so source reads used explicit native paths.

## Focused verification

Both runs used Node 24.15.0 from `<worktree>` and wrote to `.ptah/tmp/setup-auth-fix/revision-jest.log`. The green run was appended to retain the red evidence.

```sh
cd '<worktree>'
export PATH='<node24>/bin':$PATH
# Red, with the regression assertions and the original production code
node node_modules/.bin/jest --config libs/backend/agent-sdk/jest.config.ts --runInBand --coverage=false --runTestsByPath libs/backend/agent-sdk/src/lib/sdk-agent-adapter.spec.ts libs/backend/agent-sdk/src/lib/helpers/sdk-query-runner.service.spec.ts > .ptah/tmp/setup-auth-fix/revision-jest.log 2>&1
# Green, with the regression assertions and the corrected production code
printf '\n--- GREEN RUN ---\n' >> .ptah/tmp/setup-auth-fix/revision-jest.log
node node_modules/.bin/jest --config libs/backend/agent-sdk/jest.config.ts --runInBand --coverage=false --runTestsByPath libs/backend/agent-sdk/src/lib/sdk-agent-adapter.spec.ts libs/backend/agent-sdk/src/lib/helpers/sdk-query-runner.service.spec.ts >> .ptah/tmp/setup-auth-fix/revision-jest.log 2>&1
```

- Red exited 1. Both configured and bundled cases expected a CLI path and received `null`. Both health-rejection cases observed a CLI path lookup. Four tests failed and 236 passed.
- Green exited 0. Both suites passed, with all 240 tests passing. The changed source and spec files also passed `git diff --check`.
- Both runs emitted a Node warning while loading the TypeScript Jest configuration. Both reached the test suites.

The CLI tests simulate a host without a global Claude CLI at the filesystem and detector boundaries. Packaged Electron CLI launch remains unverified. Coordinator-owned scoped Electron and renderer verification, Git, packaging, and the independent recheck remain pending.

## Legacy auth spec recheck

The coordinator’s related run reported one failing test and 573 passing tests across 15 suites. In `libs/backend/agent-sdk/src/lib/legacy-runtime-auth.spec.ts:84`, `preserves auth-failure behavior without a context` expected zero calls to `findExecutable` and received one call with no arguments. The original output is in `<nx-cache>/terminalOutputs/3176134235620204437`.

Changed that one assertion to expect one CLI detection call, consistent with CLI discovery running independently of auth. The existing assertions still require a false return, the no-argument auth call, and the failed initialization event. The adapter regression above covers failed auth health. This recheck changed only the legacy auth spec and this report.

```sh
cd '<worktree>'
export PATH='<node24>/bin':$PATH
printf '\n--- LEGACY AUTH SPEC RECHECK ---\n' >> .ptah/tmp/setup-auth-fix/revision-jest.log
node node_modules/.bin/jest --config libs/backend/agent-sdk/jest.config.ts --runInBand --coverage=false --runTestsByPath libs/backend/agent-sdk/src/lib/legacy-runtime-auth.spec.ts >> .ptah/tmp/setup-auth-fix/revision-jest.log 2>&1
```

The focused Jest run exited 0. The legacy auth suite passed all 3 tests. The coordinator’s related tests, lint, typecheck, and independent recheck are pending.
