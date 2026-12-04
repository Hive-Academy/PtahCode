# P7 review fixes

All edits are uncommitted on `fix/provider-official-followups`.

| Finding | Disposition | Evidence |
| --- | --- | --- |
| 1. Listener isolation | Fixed | `CodexAccountProbe.accountUpdated` catches each listener failure, logs a fixed warning without error details, and continues dispatch. The throwing-watcher spec checks both the exact warning arguments and the next listener. |
| 2. Probe notification loop | Fixed | The short-lived probe child ignores notifications and uses its `account/read` result. An explicit out-of-band `accountUpdated(home)` still advances the sequence, invalidates cache, and notifies only that home's watchers. The regression sends a notification during a read and verifies zero watcher refreshes and one cached flight. |
| 3. Missing lane home | Fixed | The lane uses the existing home resolution rule when its resolver returns undefined. The resolver moved to `codex-runtime` so Electron, auth providers, and CLI lanes can share it. Specs cover a configured relative path and the OS-profile default. |
| 4. Custom model provider | Fixed | Compared the condition with `main` and restored the distinction between a null account that requires OpenAI authentication and an auth-free provider. The auth-free result carries no account details. It skips OpenAI quota reads and is cached even when the caller requests quota, so unrelated OpenAI limits cannot block the lane. Lane and readiness already accept that result. Home auth reports authenticated with unknown billing, covered by the billing spec. |
| 5. Persisted usage reasons | Fixed | The existing own-property guard returned null for retired strings. It now returns the generic provider-usage label for unrecognized reasons, while an absent reason still returns null. The existing label helper is the lookup consumer. Added coverage for both retired reasons. |
| 6. Unused destructure | Fixed | Removed `verifyBinary` only from the adapter-ports destructure. History reads still call the verifier through their own dependency. |
| 7. Probe token | Fixed | A generic probe resolved before Electron registration could be retained while Electron callers received a separate cached probe. Both paths now honor an existing local binding and the Electron helper resolves that same token. Production installs the Electron factory before the generic fallback, keeping Electron's executable selection. The order spec resolves between registrations and verifies one instance in both orders. |

## Files changed by this lane

- `apps/ptah-electron/src/di/codex-account-probe-composition.ts`
- `apps/ptah-electron/src/di/codex-login-composition.ts`
- `apps/ptah-electron/src/di/codex-login-composition.spec.ts`
- `apps/ptah-electron/src/di/codex-runtime-composition.ts`
- `apps/ptah-electron/src/di/phase-2-libraries.ts`
- `libs/backend/auth-providers/src/lib/providers/codex/codex-home-auth.service.ts`
- `libs/backend/auth-providers/src/lib/providers/codex/codex-home-auth.service.spec.ts`
- `libs/backend/auth-providers/src/lib/providers/register-providers.ts`
- `libs/backend/cli-agent-runtime/src/lib/cli-agents/cli-adapters/codex/codex-app-server-lane.adapter.ts`
- `libs/backend/cli-agent-runtime/src/lib/cli-agents/cli-adapters/codex/codex-app-server-lane.adapter.spec.ts`
- `libs/backend/codex-runtime/src/index.ts`
- `libs/backend/codex-runtime/src/lib/codex-account-probe.ts`
- `libs/backend/codex-runtime/src/lib/codex-account-probe.spec.ts`
- `libs/backend/codex-runtime/src/lib/codex-home-path.ts`
- `libs/frontend/dashboard/src/lib/components/provider-account-card/plan-tile-details.model.spec.ts`
- `libs/shared/src/lib/utils/plan-limits/plan-limit-reason-labels.ts`
- `.ptah/specs/TASK_2026_2370_7f3c/lane-report-review-fixes.md`

The protected paths and benchmark token freshness utility were outside this lane's edits. Ptah symbol reads and searches were supplemented by native PowerShell and `rg` for Git baselines, working-tree results the Ptah index missed, and repository skill files. The CLI skill catalog was unavailable, so I read the repository's local orchestration and agent-lane instructions and followed the assigned implementation phase.

## Checks

- `npx.cmd jest --config apps/ptah-electron/jest.config.ts --runInBand --coverage=false --runTestsByPath apps/ptah-electron/src/di/codex-login-composition.spec.ts` — passed (exit 0). Test Suites: 1 passed, 1 total Tests:       5 passed, 5 total

- `npx.cmd jest --config libs/backend/codex-runtime/jest.config.ts --runInBand --coverage=false --runTestsByPath libs/backend/codex-runtime/src/lib/codex-account-probe.spec.ts libs/backend/codex-runtime/src/lib/codex-account-usage-client.spec.ts` — exit 1.

  ```text
  FAIL codex-runtime libs/backend/codex-runtime/src/lib/codex-account-probe.spec.ts
      TypeError: Cannot read properties of undefined (reading 'onNotification')
  Test Suites: 1 failed, 1 passed, 2 total
  Tests:       1 failed, 76 passed, 77 total
  ```

- `npx.cmd jest --config libs/backend/cli-agent-runtime/jest.config.ts --runInBand --coverage=false --runTestsByPath libs/backend/cli-agent-runtime/src/lib/cli-agents/cli-adapters/codex/codex-app-server-lane.adapter.spec.ts` — passed (exit 0). Test Suites: 1 passed, 1 total Tests:       100 passed, 100 total

  ```text
  (Use `node --trace-warnings ...` to show where the warning was created)
  ```

- `npx.cmd jest --config libs/backend/auth-providers/jest.config.ts --runInBand --coverage=false --runTestsByPath libs/backend/auth-providers/src/lib/providers/codex/codex-home-auth.service.spec.ts libs/backend/auth-providers/src/lib/providers/codex/codex-readiness.reader.spec.ts libs/backend/auth-providers/src/lib/providers/register-providers.spec.ts` — exit 1.

  ```text
  FAIL auth-providers libs/backend/auth-providers/src/lib/providers/codex/codex-home-auth.service.spec.ts
  Test Suites: 1 failed, 2 passed, 3 total
  Tests:       19 passed, 19 total
  ```

- `npx.cmd jest --config libs/frontend/dashboard/jest.config.ts --runInBand --coverage=false --runTestsByPath libs/frontend/dashboard/src/lib/components/provider-account-card/plan-tile-details.model.spec.ts` — passed (exit 0). Test Suites: 1 passed, 1 total Tests:       30 passed, 30 total

- `npx.cmd ts-node --transpile-only tools/degradation-audit/check-degradation.ts` — passed (exit 0). degradation-audit: scanned 4784 file(s) degradation-audit: TOTAL 0 unsuppressed site(s)

- `npx.cmd jest --config libs/backend/codex-runtime/jest.config.ts --runInBand --coverage=false --runTestsByPath libs/backend/codex-runtime/src/lib/codex-account-probe.spec.ts libs/backend/codex-runtime/src/lib/codex-account-usage-client.spec.ts` — passed (exit 0). Test Suites: 2 passed, 2 total Tests:       77 passed, 77 total

  ```text
  (Use `node --trace-warnings ...` to show where the warning was created)
  ```

- `npx.cmd jest --config libs/backend/cli-agent-runtime/jest.config.ts --runInBand --coverage=false --runTestsByPath libs/backend/cli-agent-runtime/src/lib/cli-agents/cli-adapters/codex/codex-app-server-lane.adapter.spec.ts` — passed (exit 0). Test Suites: 1 passed, 1 total Tests:       101 passed, 101 total

  ```text
  (Use `node --trace-warnings ...` to show where the warning was created)
  ```

- `npx.cmd jest --config libs/backend/auth-providers/jest.config.ts --runInBand --coverage=false --runTestsByPath libs/backend/auth-providers/src/lib/providers/codex/codex-home-auth.service.spec.ts libs/backend/auth-providers/src/lib/providers/codex/codex-readiness.reader.spec.ts libs/backend/auth-providers/src/lib/providers/register-providers.spec.ts` — passed (exit 0). Test Suites: 3 passed, 3 total Tests:       27 passed, 27 total

  ```text
  (Use `node --trace-warnings ...` to show where the warning was created)
  ```

- `npx.cmd tsc --noEmit --project apps/ptah-electron/tsconfig.app.json` — passed (exit 0).

- `npx.cmd tsc --noEmit --project apps/ptah-extension-webview/tsconfig.app.json` — passed (exit 0).

- `npx.cmd tsc --noEmit --project libs/backend/cli-engine/tsconfig.lib.json` — passed (exit 0).

- `npx.cmd tsc --noEmit --project libs/backend/platform-cli/tsconfig.lib.json` — passed (exit 0).

- `npx.cmd eslint apps/ptah-electron/src/di/codex-account-probe-composition.ts apps/ptah-electron/src/di/codex-login-composition.ts apps/ptah-electron/src/di/codex-login-composition.spec.ts apps/ptah-electron/src/di/codex-runtime-composition.ts apps/ptah-electron/src/di/phase-2-libraries.ts libs/backend/auth-providers/src/lib/providers/codex/codex-home-auth.service.ts libs/backend/auth-providers/src/lib/providers/codex/codex-home-auth.service.spec.ts libs/backend/auth-providers/src/lib/providers/register-providers.ts libs/backend/cli-agent-runtime/src/lib/cli-agents/cli-adapters/codex/codex-app-server-lane.adapter.ts libs/backend/cli-agent-runtime/src/lib/cli-agents/cli-adapters/codex/codex-app-server-lane.adapter.spec.ts libs/backend/codex-runtime/src/index.ts libs/backend/codex-runtime/src/lib/codex-account-probe.ts libs/backend/codex-runtime/src/lib/codex-account-probe.spec.ts libs/backend/codex-runtime/src/lib/codex-home-path.ts libs/frontend/dashboard/src/lib/components/provider-account-card/plan-tile-details.model.spec.ts libs/shared/src/lib/utils/plan-limits/plan-limit-reason-labels.ts` — passed (exit 0).

  ```text
    415:7  warning  There is no `cause` attached to the symptom error being thrown  preserve-caught-error
    755:1  warning  File has too many lines (1025). Maximum allowed is 700          max-lines
    865:1  warning  File has too many lines (869). Maximum allowed is 700  max-lines
    764:1  warning  File has too many lines (1335). Maximum allowed is 700  max-lines
  ✖ 4 problems (0 errors, 4 warnings)
  ```

- `npx.cmd jest --config tools/mcp-bench/jest.config.ts --runInBand --coverage=false --runTestsByPath tools/mcp-bench/src/memory-skills/host/recording-bootstrap.spec.ts` — exit 1.

  ```text
  FATAL ERROR: Ineffective mark-compacts near heap limit Allocation failed - JavaScript heap out of memory
   2: 00007FF733F194D2 node::OnFatalError+978
  ```

- `$env:NODE_OPTIONS = '--max-old-space-size=3072'; npx.cmd jest --config tools/mcp-bench/jest.config.ts --runInBand --coverage=false --runTestsByPath tools/mcp-bench/src/memory-skills/host/recording-bootstrap.spec.ts` — passed (exit 0). Test Suites: 1 passed, 1 total Tests:       7 passed, 7 total

The initial probe check exposed a fixture timing issue, resolved by emitting the notification inside the fake account read. The initial auth-provider check exposed missing `reflect-metadata` setup in the home auth spec. Both reruns passed. The benchmark rerun raised only the child process's heap limit to 3 GB and passed.

The four ESLint warnings apply to file length in `codex-runtime-composition.ts`, `phase-2-libraries.ts`, and `codex-app-server-lane.adapter.ts`, plus an existing error-cause warning in `codex-runtime-composition.ts`.

`git -c core.safecrlf=false diff --check` passed. Final focused Jest results total 247 passing tests across 9 suites.

