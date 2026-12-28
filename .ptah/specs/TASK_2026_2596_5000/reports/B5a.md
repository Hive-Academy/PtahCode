# B5a — Facade

Implemented `GithubSetupService` and exported the `github-cli` barrel under `libs/backend/cli-agent-runtime/src/lib/github-cli/`.

## Files changed

- `libs/backend/cli-agent-runtime/src/lib/github-cli/github-setup.service.ts` — facade composing readiness, installer, sign-in, reads, destination grants, Git access, operation runner, window ownership, revisions, and `terminateAll()`.
- `libs/backend/cli-agent-runtime/src/lib/github-cli/github-setup.service.spec.ts` — 11 unit/integration tests covering all 18 facade actions and acceptance invariants.
- `libs/backend/cli-agent-runtime/src/lib/github-cli/index.ts` — barrel exports for `github-cli`.
- `.ptah/specs/TASK_2026_2596_5000/reports/B5a.md` — this report.

## Acceptance evidence (`github-setup.service.spec.ts`)

- **Revisions, retention A across B, dismissal, deduplication** — "starts code-free with no checks on getState, deduplicates readiness, and advances revisions" and "retains operation A across B when unsettled/unopened, enforces dismissal rules, and prunes opened settled A".
- **Generation invalidation (`A -> B -> A`)** — "invalidates stale generations across A -> B -> A transitions".
- **Mutual exclusion & `operationActive()`** — "mutually excludes install, sign-in, sign-out, and repository work with synchronous operationActive()".
- **Code-free reads & same-revision prompt in both orders** — "delivers code-free reads and same-revision prompt in both orders, and clears prompts on reload/cancel".
- **Per-owner projections, reload vs destruction, successor busy-only, preserved owner/name block** — "enforces per-owner isolation across reload and destruction, keeps successor on busy only, and preserves owner/name blocks".
- **W6 `not-dispatched`** — "treats W6 not-dispatched create cancellation as clean without owner/name block".
- **Final "Not now" & foreign helper** — "keeps 'Not now' final across Check again and refuses allow after decline; omits manual command for foreign helper".
- **`terminateAll()` & surviving writer block** — "starts every stop in the same turn on terminateAll(), refuses new stages, and blocks after late close with surviving writer".
- **No synthetic secrets** — "never leaks synthetic secrets in state, results, pushes, errors, or console logs".
- **Remaining facade actions** — "exercises remaining facade actions: cancelInstall, listRepositories, openPage, showFolder, checkCreated, allow git access, and dismissOperation".

## Focused checks

Ran serially via `node scripts/verify.mjs --exec`:

1. `node scripts/verify.mjs --exec --task B5a-jest -- npx jest --config libs/backend/cli-agent-runtime/jest.config.ts --runInBand --coverage=false --runTestsByPath libs/backend/cli-agent-runtime/src/lib/github-cli/github-setup.service.spec.ts` -> **1/1 suite passed, 11/11 tests passed**.
2. `node scripts/verify.mjs --exec --task B5a-tsc -- npx tsc --noEmit --project libs/backend/cli-agent-runtime/tsconfig.lib.json` -> **exit 0, 0 diagnostics**.
3. `node scripts/verify.mjs --exec --task B5a-eslint -- npx eslint libs/backend/cli-agent-runtime/src/lib/github-cli/github-setup.service.ts libs/backend/cli-agent-runtime/src/lib/github-cli/github-setup.service.spec.ts libs/backend/cli-agent-runtime/src/lib/github-cli/index.ts` -> **exit 0, 0 errors, 1 warning** (`max-lines` > 700 in `github-setup.service.ts` [1953]).

## Contract gap in sibling file (not edited per brief)

- `github-api.ts:486-521`: `GithubApi.owners` breaks when `user/memberships/orgs` fails (`if (result.kind !== 'ok') break;`) and returns `{ owners, login, accountGeneration }` without `organizationsFailed: boolean`, whereas `GithubOwnerList` (§6 / `rpc-github-setup.types.ts:217-223`) requires `organizationsFailed: boolean`. `GithubSetupService.listOwners` currently reads `organizationsFailed` defensively (`false` when omitted). Proposed exact change in `github-api.ts`: track `let organizationsFailed = false;` before the loop at line 486, set `organizationsFailed = true;` when `result.kind !== 'ok'` at line 494, and return `{ owners, login: me.value.login, accountGeneration: generation, organizationsFailed }` at line 521.

## Deviations and open risks

- No deviations from the B5a write set or plan contract. `GhInstaller` does not emit intermediate stage callbacks, so `installCli` reports `stage: 'download'` while running and maps final state/failure to `'download' | 'verify' | 'extract' | 'activate'`.
- All checks used synthetic process/HTTP/window doubles on Linux; real Electron `IpcBridge`, `net.request`, and native Windows/macOS behavior remain for B5b/B5c/CI.
