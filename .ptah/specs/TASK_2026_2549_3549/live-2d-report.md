# Pi batch 2D follow-up

## Part A

Paths below are relative to `apps/ptah-electron/src/di/pi`. Each behavior change followed a failing test.

| Finding | Status | Implementation | Test evidence |
| --- | --- | --- | --- |
| M1 | Fixed | `pi-runtime.ts:830,1022,1054` retires an unconfirmed child after closing its writer. A waiting open rechecks ownership. Only the current owner can clear the slot. | `pi-runtime.spec.ts:1124` races reopen with timeout, rejects stale use and checks the replacement after late frames and exit. `pi-composition.spec.ts:547` covers revoked authority across re-enable. |
| m1 | Open | `pi-prompt.ts:173` checks a trusted workspace path separately from reading it. Protection against a swap and diagnostics for skipped reads require more than a one-line change. | No new test or fix under the brief's scope limit. |
| m2 | Fixed | `pi-prompt.ts:104,111,157` uses a tool-neutral marker and directs the model to obtain full restrictions before acting. `pi-composition.ts:525` logs PI_ROLE_TRUNCATED. | `pi-prompt.spec.ts:169` covers both profiles. `pi-composition.spec.ts:490` checks logging. |
| m3 | Fixed | `pi-prompt.ts:33,145,153,276` reserves 432 additional tokens for small coding and 560 for full coding before the separate 30% margin. | `pi-prompt.spec.ts:91-106` compares host estimates to installed SDK requests captured by fake fetch for both providers and profiles. |
| m4 | Fixed | `../provider-session-composition.ts:207,816-838` forwards the applied mode, preserves success and revokes on notification failure. The void adapter applies the requested mode directly. `pi-composition.ts:207,288-304` also revokes on bridge failure. | `../provider-session-composition.spec.ts:1112-1116` exercises explicit mode and notifier failure. `pi-composition.spec.ts:515` verifies the old lease and owner are invalidated after a bridge exception. |
| m5 | Fixed | `pi-connection.ts:134` logs a fixed PI_USER_DATA_UNRESOLVED warning without a path. | `pi-composition.spec.ts:482` checks the resolution failure. |
| m6 | Fixed | `pi-protocol.ts:129` extends the existing schema guard to reject $id, $anchor, $dynamicRef and $recursiveRef. | `pi-runtime.spec.ts:1351` checks the shared catalog validator. |

The initial m3 comparison showed a small OpenAI host estimate of 1,225 against 1,541 for the captured body. After matching the worker's search description, the captured estimates were 1,544 and 1,600 for small, and 1,708 and 1,764 for full, in OpenAI and Anthropic order. The regression tests bound the observed SDK overhead. Provider tokenizers and future SDK changes can still differ.

## Part B

Added `apps/ptah-electron-e2e/src/specs/chat/pi-live.spec.ts` and its main-process helper `pi-live.main.ts`. The test is opt-in. It checks isolated paths before launch, keeps the desktop session available for the keyring, and removes the temporary profile in teardown. Only the launched Electron main process reads the key file. It requires encrypted safeStorage and refuses basic_text. Trace, video and automatic screenshots are off.

Cancel and Allow are scripted test answers only. Neither represents user consent. Allow becomes available after the Cancel chat closes with zero requests and worker launches. Separate rows cover Cancel, simple response, README marker, approved bash effect, denied write, stop and follow-up, resume, mid-turn disable, process exit and leak checks. Each turn has a 180-second deadline. The aggregate file `.ptah/tmp/pi-live/results.json` distinguishes model failures, harness failures and unattempted scenarios. Main checks plaintext and base64 in worker environment and arguments, settings, history, logs and the aggregate file before exit. Exit timing and final counters are written after that scan.

### Coordinator commands

Run from the repository root on Linux with a desktop session, working keyring and a running loopback OpenAI-compatible server. Export PTAH_E2E_PI_BASE_URL with a literal loopback address and /v1 path (for example `http://127.0.0.1:8080/v1`), PTAH_E2E_PI_MODEL with the exact model identifier, PTAH_E2E_PI_CONTEXT with the positive integer context size and PTAH_E2E_PI_KEY_FILE with an absolute path only. Use a server port other than 8888.

```bash
set +x
set -euo pipefail
: "${PTAH_E2E_PI_BASE_URL:?}" "${PTAH_E2E_PI_MODEL:?}" "${PTAH_E2E_PI_CONTEXT:?}" "${PTAH_E2E_PI_KEY_FILE:?}"
npx nx build-dev ptah-electron
npx nx copy-renderer-dev ptah-electron
PTAH_E2E_PI_LIVE=1 npx playwright test --config apps/ptah-electron-e2e/playwright.config.ts src/specs/chat/pi-live.spec.ts --workers=1 --reporter=list
```

### Verification performed

```bash
npx jest --config apps/ptah-electron/jest.config.ts --runInBand --coverage=false --runTestsByPath apps/ptah-electron/src/di/{pi/pi-{runtime,prompt,composition},provider-session-composition}.spec.ts apps/ptah-electron/src/di/pi/pi-connection.spec.ts
npx tsc --noEmit --project apps/ptah-electron/tsconfig.app.json
npx tsc --noEmit --project apps/ptah-electron-e2e/tsconfig.spec.json
npx eslint apps/ptah-electron/src/di/{pi/pi-{runtime,runtime.spec,prompt,prompt.spec,composition,composition.spec,connection,protocol},provider-session-composition{,.spec}}.ts apps/ptah-electron-e2e/src/specs/chat/pi-live.{main,spec}.ts
```

- Jest passed 206 tests in five suites. The first four-suite regression run had nine failures. The additional bridge-failure case also failed in isolation before its fix.
- Both TypeScript projects passed. ESLint exited zero with existing max-lines warnings in pi-runtime, pi-connection, pi-composition and provider-session-composition. The final live-test type-check and two-file lint rerun passed.
- No build, Electron launch, Playwright execution or live request was performed. No key file was opened. Runtime selectors, native dialog interception, keyring integration, model behavior, leak detection and Linux process cleanup await coordinator verification. Process tracking samples descendants, so a short-lived detached process may escape observation.
