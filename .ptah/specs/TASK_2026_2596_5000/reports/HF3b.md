# HF3b Report

## Files changed
- `libs/backend/cli-agent-runtime/src/lib/github-cli/`: `github-ports.ts`, `gh-process.ts`, `github-readiness.ts`, `github-api.ts`, `git-access.ts`, `clone-workspace.ts`, `repository-operation-runner.ts`, `github-setup.service.ts`, and specs (`gh-process.spec.ts`, `gh-executable-resolver.spec.ts`, `git-executable.spec.ts`, `github-readiness.spec.ts`, `github-api.spec.ts`, `git-access.spec.ts`, `clone-workspace.spec.ts`, `repository-operation-runner.spec.ts`, `github-setup.service.spec.ts`).

## Findings

| # | Fix | Test (spec & test name) |
| --- | --- | --- |
| N1 | Added `retryFenced()`/`hasFenced()` on `GhProcessPort`/`GhProcess`, `hasUnconfirmed()` on `GithubCommands`, `bootRecoveryStopFailed` tracking, and shared facade `retryUnconfirmedStops()` before reads/starts. | `gh-process.spec.ts`: `retryFenced() returns confirmed when empty...`; `github-setup.service.spec.ts`: `recovers fenced reads and resolver probes via retryFenced() with real GhProcess (N1)` and `refuses foreign checkGitAccess in flight (N7)...` |
| N3 | Added `retryStopFailed()` on runner; facade retries ownerless `stop-failed` on destruction, entry, and before starts; post-await rechecks `shuttingDown`, destroyed window, and slot in one turn; no retries after shutdown. | `github-setup.service.spec.ts`: `retries ownerless stop-failed sign-in, install, and boot recovery on destruction and before starts, and prevents concurrent starts from both passing (N3, Y2)` |
| N2 | `GitAccess.answer('decline')` checks owner window & open question only; facade `allow` captures current generation at answer start while keeping fresh `identity()` & login checks. | `git-access.spec.ts`: `decline requires only the owner window and open question... (N2)`; `github-setup.service.spec.ts`: `allows or declines Git access after an offline generation bump for the same login (N2)` |
| N4 | `answerGitAccess` consumes open question in the receiving turn (`inFlightAnswer` + `activeAnswerTokens`), `checkGitAccess` awaits active answer, `applyAccessResult` maps `needs-setup` to `declined` when declined. | `github-setup.service.spec.ts`: `accepts one answer per open question in a turn and serializes concurrent checks (N4, Y3)` |
| M2 (rest) | `GithubApi.createRepository` checks `actor.kind !== 'ok'` before `stale()` (preserving `cancelled` -> `stale` on real drift). | `github-api.spec.ts`: `returns api-failed with the API failure when create preflight fails before dispatch (M2)` |
| N5 | `mapApiErrorCode` checks `http`/`timeout`/`network` before generation; `listRepositories`/`listOwners`/`checkCreated`/runner clear stale `readiness` to `null` and push on account loss. | `github-setup.service.spec.ts`: `never reports network/timeout/http failures as identity-changed, clears readiness and pushes on account loss, and still reports real account changes as identity-changed (N5, M2)` |
| Minor 2 (rest) | `RepositoryOperationRunner.checkCreated` refuses when `op.record.createCheck === 'created'`. | `repository-operation-runner.spec.ts`: `refuses a second checkCreated once createCheck is created (minor 2 rest) and does not wait past unconfirmed terminateAll (N9)` |
| N7 | Keyed `inFlightAccess` and `inFlightAnswer` by `${ownerWindowId}:${operationId}`. | `github-setup.service.spec.ts`: `refuses foreign checkGitAccess in flight (N7)...` |
| N9 | `RepositoryOperationRunner.terminateAll()` races `active.pendingPromise`/`stopRetryPromise` with `processes.terminateAll()` returning `'unconfirmed'`, keeping create record `'unconfirmed'`. | `repository-operation-runner.spec.ts`: `refuses a second checkCreated... and does not wait past unconfirmed terminateAll (N9)` |
| N10 | `preparePrivateStage` and `publishStage` return proved `staging` identity alongside `retainedPath` and omit it when unproved. | `clone-workspace.spec.ts`: `attaches staging identity to retainedPath when proved and omits it when unproved (N10, Y5)`; `github-setup.service.spec.ts`: `...opens retainedPath with proved identity in showFolder (N10)` |
| N11 | Cleared `inFlightReadiness` in `handleWindowReload` and `handleWindowDestroyed` when owned by that window. | `github-setup.service.spec.ts`: `...clears inFlightReadiness on reload (N11)...` |
| N13 | Added contract comments on `GithubCliInstallState['stage']` and `GithubSignInState['state']` (`'verifying'`). | Comment-only (Y6). |

## Checks
- `node scripts/verify.mjs --exec --task HF3b-jest -- npx jest --config libs/backend/cli-agent-runtime/jest.config.ts --runInBand --coverage=false --runTestsByPath <14 write-set specs>`: exit 0, 14/14 suites, 187/187 tests passed.
- `node scripts/verify.mjs --exec --task HF3b-tsc-lib -- npx tsc --noEmit --project libs/backend/cli-agent-runtime/tsconfig.lib.json`: exit 0 (0 errors).
- `node scripts/verify.mjs --exec --task HF3b-tsc-spec -- npx tsc --noEmit --project libs/backend/cli-agent-runtime/tsconfig.spec.json`: exit 0 (0 errors).
- `node scripts/verify.mjs --exec --task HF3b-eslint -- npx eslint <17 changed files>`: exit 0 (0 errors, 3 pre-existing `max-lines` warnings).

## Deviations / Open points
- None. Note: `gh-installer.ts`, `gh-installer.spec.ts`, and `install-log-filter.*` were left untouched (owned by HF3a).
