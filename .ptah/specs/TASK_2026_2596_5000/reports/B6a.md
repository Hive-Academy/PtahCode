# B6a PR status reader option

Added the optional final `resolveGh` parameter to the reader and service constructors. The resolver type lives in vscode-core and uses the platform-core launch guard. Host wiring belongs to B5b.

## Changed files

- `libs/backend/vscode-core/src/services/git/github-pr-status.reader.ts`
- `libs/backend/vscode-core/src/services/git-info.service.ts`
- `libs/backend/vscode-core/src/services/git/github-pr-status.reader.spec.ts`
- `libs/backend/vscode-core/src/services/git-info.service.spec.ts`

## Acceptance evidence

- Reader spec, “runs gh pr list --head <branch> with expected fields and non-interactive env” checks the original argument array and complete inherited environment. The existing cross-spawn fallback test covers the inline route.
- “launches the guarded executable with a private child environment” checks the absolute command, guard, arguments, child-only environment, unchanged resolver environment and release. It feeds a synthetic private value through stderr and checks the status and diagnostics.
- “returns gh-missing without spawning for a null resolution” covers missing executables.
- “releases a synchronous non-start before retrying a guard refusal once” checks the release count before each resolution and after the second refusal.
- “releases on asynchronous proof of non-start even without close” checks that a later close cannot release twice. The exception contains a synthetic environment value.
- “keeps an update waiting after timeout until the late close” exercises a killed child whose read has timed out. An exit and a process error leave the simulated updater waiting. Actual close unlocks it once.
- Service spec, “passes resolveGh to PR status and excludes reader credentials from both git probes” exercises the public service method and inspects all three spawn requests.

## Checks

- `npx jest --config libs/backend/vscode-core/jest.config.ts --runInBand --coverage=false --runTestsByPath libs/backend/vscode-core/src/services/git/github-pr-status.reader.spec.ts libs/backend/vscode-core/src/services/git-info.service.spec.ts` passed, 2 suites and 244 tests.
- `npx tsc --noEmit --project libs/backend/vscode-core/tsconfig.lib.json` passed, 0 errors.
- `npx eslint libs/backend/vscode-core/src/services/git/github-pr-status.reader.ts libs/backend/vscode-core/src/services/git-info.service.ts libs/backend/vscode-core/src/services/git/github-pr-status.reader.spec.ts libs/backend/vscode-core/src/services/git-info.service.spec.ts` exited 0, with 0 errors and 2 warnings in git-info.service.ts (file length and an existing non-null assertion). The Nx module-boundary rule skipped because no project graph was cached.

No plan deviations. Update contention was tested with a waiting fake updater. The shared installer lock and Electron resolver integration belong to later batches.
