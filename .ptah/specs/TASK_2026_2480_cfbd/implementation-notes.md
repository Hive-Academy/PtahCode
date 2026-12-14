# F7 implementation notes

Stored-provider refusals now carry `PROVIDER_MISMATCH`, the stored provider ID and display-name copy. Recovery opens Settings. The existing carry-over offer, outputs and runtime-refusal predicates are unchanged.

## Changes and regression coverage

Line numbers refer to the resulting files.

- `libs/backend/agent-sdk/src/lib/errors/auth-required.error.ts` 23–41 — Add the error kind and default to credential.
- `libs/backend/auth-providers/src/lib/auth/workspace-provider-profile-resolver.ts` 1, 968–977 — Resolve display names with ID fallbacks and set the mismatch kind, message and recovery hint.
- `libs/backend/rpc-handlers/src/lib/chat/session/chat-session.service.ts` 1124–1133 — Map the kind to the RPC code.
- `libs/backend/rpc-handlers/src/lib/chat/session/chat-slash-command-router.service.ts` 562–571 — Map slash-command failures the same way.
- `libs/frontend/core/src/lib/services/auth-state.service.ts` 124, 1153–1172 — Store the code and protect Codex stale state.
- `libs/frontend/chat/src/lib/services/message-sender.service.ts` 309–324 — Handle both codes with or without an origin.
- `libs/frontend/chat/src/lib/components/templates/chat-view.component.ts` 360, 483–487 — Preserve mismatch text ahead of CLI hints. Open Settings and clear mismatches before checking sign-in.
- `libs/frontend/chat/src/lib/components/molecules/notifications/auth-required-banner.component.ts` 44, 53–57, 75–79, 118, 143 — Add the signal input and conditional alert, header and action labels.
- `libs/shared/src/lib/types/rpc/rpc-error-codes.types.ts` 16–17 — Register the RPC code.
- `libs/frontend/chat/src/lib/components/templates/chat-view.component.html` 168 — Bind the mismatch input.
- `libs/backend/agent-sdk/src/lib/errors/auth-required.error.spec.ts` 21–31 — Add default and explicit kind tests.
- `libs/backend/auth-providers/src/lib/auth/workspace-provider-profile-resolver.spec.ts` 985–993 — Assert the stored ID, error name, kind, display names and recovery hint.
- `libs/backend/rpc-handlers/src/lib/chat/session/chat-session.native.spec.ts` 865–866, 894, 933–936 — Update auto-resume and exact chat:continue refusal tests.
- `libs/backend/rpc-handlers/src/lib/chat/session/chat-slash-command-router.native.spec.ts` 474–475, 490, 523–526 — Update /review and exact /compact refusal tests.
- `libs/backend/rpc-handlers/src/lib/chat/session/chat-session.connection-switch.spec.ts` 141–143 — Update global and workspace switch cases.
- `libs/frontend/core/src/lib/services/auth-state.service.spec.ts` 338, 347–357 — Assert the default code and add a Codex mismatch without stale state.
- `libs/frontend/chat/src/lib/services/message-sender.service.spec.ts` 1252–1253, 1815–1833, 1848, 1878–1880, 1896–1898 — Add mismatch forwarding with origin. Update credential start, continue, refused start and unknown-workspace /compact calls.
- `libs/frontend/chat/src/lib/components/templates/chat-view.component.spec.ts` 891–1214, 1229–1230, 1239–1255, 1257–1275, 4061 — Supply codes in sign-in and carry-over fixtures. Test Settings, dismissal and no CLI refresh for claude-cli and antigravity-cli. Add a non-empty Antigravity sign-in hint and verify the mismatch message wins.
- `libs/frontend/chat/src/lib/components/molecules/notifications/auth-required-banner.component.spec.ts` 7, 25–27, 57–69 — Render the mismatch input and assert alert, header and both buttons.

## Verification

Each block gives the exact commands in run order, exit codes and pass/fail summary lines. No shared spec changed. Node emitted nonfatal ES module loading warnings for TypeScript Jest configs.

The initial SDK run stopped at TS2339 and TS2353 for the missing kind. Matching the error object allowed runtime assertions. The first banner run stopped at NG0303 for the missing input. Adding only the input exposed the old alert label. The claude-cli case already opened Settings, so the second run also exercised antigravity-cli to reproduce the wrong recovery path.

### Before implementation

```text
$ ls libs/backend/agent-sdk/jest.config.ts
libs/backend/agent-sdk/jest.config.ts
exit 0
$ npx jest --config libs/backend/agent-sdk/jest.config.ts --runInBand --coverage=false --runTestsByPath libs/backend/agent-sdk/src/lib/errors/auth-required.error.spec.ts
FAIL agent-sdk libs/backend/agent-sdk/src/lib/errors/auth-required.error.spec.ts
Test Suites: 1 failed, 1 total
Tests:       0 total
Snapshots:   0 total
Time:        0.6 s
exit 1
$ ls libs/backend/auth-providers/jest.config.ts
libs/backend/auth-providers/jest.config.ts
exit 0
$ npx jest --config libs/backend/auth-providers/jest.config.ts --runInBand --coverage=false --runTestsByPath libs/backend/auth-providers/src/lib/auth/workspace-provider-profile-resolver.spec.ts
FAIL auth-providers libs/backend/auth-providers/src/lib/auth/workspace-provider-profile-resolver.spec.ts (13.95 s)
Test Suites: 1 failed, 1 total
Tests:       1 failed, 120 passed, 121 total
Snapshots:   0 total
Time:        13.988 s
exit 1
$ ls libs/backend/rpc-handlers/jest.config.ts
libs/backend/rpc-handlers/jest.config.ts
exit 0
$ npx jest --config libs/backend/rpc-handlers/jest.config.ts --runInBand --coverage=false --runTestsByPath libs/backend/rpc-handlers/src/lib/chat/session/chat-session.native.spec.ts libs/backend/rpc-handlers/src/lib/chat/session/chat-slash-command-router.native.spec.ts libs/backend/rpc-handlers/src/lib/chat/session/chat-session.connection-switch.spec.ts
FAIL rpc-handlers libs/backend/rpc-handlers/src/lib/chat/session/chat-session.native.spec.ts (22.169 s)
FAIL rpc-handlers libs/backend/rpc-handlers/src/lib/chat/session/chat-slash-command-router.native.spec.ts
FAIL rpc-handlers libs/backend/rpc-handlers/src/lib/chat/session/chat-session.connection-switch.spec.ts
Test Suites: 3 failed, 3 total
Tests:       6 failed, 81 passed, 87 total
Snapshots:   0 total
Time:        23.345 s
exit 1
$ ls libs/frontend/core/jest.config.ts
libs/frontend/core/jest.config.ts
exit 0
$ npx jest --config libs/frontend/core/jest.config.ts --runInBand --coverage=false --runTestsByPath libs/frontend/core/src/lib/services/auth-state.service.spec.ts
FAIL core libs/frontend/core/src/lib/services/auth-state.service.spec.ts
Test Suites: 1 failed, 1 total
Tests:       2 failed, 122 passed, 124 total
Snapshots:   0 total
Time:        2.032 s
exit 1
$ ls libs/frontend/chat/jest.config.ts
libs/frontend/chat/jest.config.ts
exit 0
$ npx jest --config libs/frontend/chat/jest.config.ts --runInBand --coverage=false --runTestsByPath libs/frontend/chat/src/lib/services/message-sender.service.spec.ts libs/frontend/chat/src/lib/components/templates/chat-view.component.spec.ts libs/frontend/chat/src/lib/components/molecules/notifications/auth-required-banner.component.spec.ts
FAIL chat libs/frontend/chat/src/lib/services/message-sender.service.spec.ts
FAIL chat libs/frontend/chat/src/lib/components/molecules/notifications/auth-required-banner.component.spec.ts
Test Suites: 2 failed, 1 passed, 3 total
Tests:       6 failed, 252 passed, 258 total
Snapshots:   0 total
Time:        9.568 s
exit 1
```

### Runtime failure confirmation

```text
$ ls libs/backend/agent-sdk/jest.config.ts
libs/backend/agent-sdk/jest.config.ts
exit 0
$ npx jest --config libs/backend/agent-sdk/jest.config.ts --runInBand --coverage=false --runTestsByPath libs/backend/agent-sdk/src/lib/errors/auth-required.error.spec.ts
FAIL agent-sdk libs/backend/agent-sdk/src/lib/errors/auth-required.error.spec.ts
Test Suites: 1 failed, 1 total
Tests:       2 failed, 9 passed, 11 total
Snapshots:   0 total
Time:        2.749 s
exit 1
$ ls libs/frontend/chat/jest.config.ts
libs/frontend/chat/jest.config.ts
exit 0
$ npx jest --config libs/frontend/chat/jest.config.ts --runInBand --coverage=false --runTestsByPath libs/frontend/chat/src/lib/services/message-sender.service.spec.ts libs/frontend/chat/src/lib/components/templates/chat-view.component.spec.ts libs/frontend/chat/src/lib/components/molecules/notifications/auth-required-banner.component.spec.ts
FAIL chat libs/frontend/chat/src/lib/services/message-sender.service.spec.ts
FAIL chat libs/frontend/chat/src/lib/components/molecules/notifications/auth-required-banner.component.spec.ts
FAIL chat libs/frontend/chat/src/lib/components/templates/chat-view.component.spec.ts
Test Suites: 3 failed, 3 total
Tests:       7 failed, 252 passed, 259 total
Snapshots:   0 total
Time:        4.447 s, estimated 10 s
exit 1
```

### After implementation

```text
$ ls libs/backend/agent-sdk/jest.config.ts
libs/backend/agent-sdk/jest.config.ts
exit 0
$ npx jest --config libs/backend/agent-sdk/jest.config.ts --runInBand --coverage=false --runTestsByPath libs/backend/agent-sdk/src/lib/errors/auth-required.error.spec.ts
Test Suites: 1 passed, 1 total
Tests:       11 passed, 11 total
Snapshots:   0 total
Time:        1.456 s, estimated 3 s
exit 0
$ ls libs/backend/auth-providers/jest.config.ts
libs/backend/auth-providers/jest.config.ts
exit 0
$ npx jest --config libs/backend/auth-providers/jest.config.ts --runInBand --coverage=false --runTestsByPath libs/backend/auth-providers/src/lib/auth/workspace-provider-profile-resolver.spec.ts
Test Suites: 1 passed, 1 total
Tests:       121 passed, 121 total
Snapshots:   0 total
Time:        7.837 s, estimated 14 s
exit 0
$ ls libs/backend/rpc-handlers/jest.config.ts
libs/backend/rpc-handlers/jest.config.ts
exit 0
$ npx jest --config libs/backend/rpc-handlers/jest.config.ts --runInBand --coverage=false --runTestsByPath libs/backend/rpc-handlers/src/lib/chat/session/chat-session.native.spec.ts libs/backend/rpc-handlers/src/lib/chat/session/chat-slash-command-router.native.spec.ts libs/backend/rpc-handlers/src/lib/chat/session/chat-session.connection-switch.spec.ts
Test Suites: 3 passed, 3 total
Tests:       87 passed, 87 total
Snapshots:   0 total
Time:        14.483 s, estimated 24 s
exit 0
$ ls libs/frontend/core/jest.config.ts
libs/frontend/core/jest.config.ts
exit 0
$ npx jest --config libs/frontend/core/jest.config.ts --runInBand --coverage=false --runTestsByPath libs/frontend/core/src/lib/services/auth-state.service.spec.ts
Test Suites: 1 passed, 1 total
Tests:       124 passed, 124 total
Snapshots:   0 total
Time:        0.821 s, estimated 2 s
exit 0
$ ls libs/frontend/chat/jest.config.ts
libs/frontend/chat/jest.config.ts
exit 0
$ npx jest --config libs/frontend/chat/jest.config.ts --runInBand --coverage=false --runTestsByPath libs/frontend/chat/src/lib/services/message-sender.service.spec.ts libs/frontend/chat/src/lib/components/templates/chat-view.component.spec.ts libs/frontend/chat/src/lib/components/molecules/notifications/auth-required-banner.component.spec.ts
Test Suites: 3 passed, 3 total
Tests:       259 passed, 259 total
Snapshots:   0 total
Time:        3.997 s, estimated 4 s
exit 0
```

### TypeScript and ESLint

```text
$ npx tsc --noEmit --project libs/backend/agent-sdk/tsconfig.lib.json
exit 0
$ npx tsc --noEmit --project libs/backend/auth-providers/tsconfig.lib.json
exit 0
$ npx tsc --noEmit --project libs/backend/rpc-handlers/tsconfig.lib.json
exit 0
$ npx tsc --noEmit --project libs/frontend/core/tsconfig.lib.json
exit 0
$ npx tsc --noEmit --project libs/frontend/chat/tsconfig.lib.json
exit 0
$ npx tsc --noEmit --project libs/shared/tsconfig.lib.json
exit 0
$ npx eslint libs/backend/agent-sdk/src/lib/errors/auth-required.error.spec.ts libs/backend/agent-sdk/src/lib/errors/auth-required.error.ts libs/backend/auth-providers/src/lib/auth/workspace-provider-profile-resolver.spec.ts libs/backend/auth-providers/src/lib/auth/workspace-provider-profile-resolver.ts libs/backend/rpc-handlers/src/lib/chat/session/chat-session.connection-switch.spec.ts libs/backend/rpc-handlers/src/lib/chat/session/chat-session.native.spec.ts libs/backend/rpc-handlers/src/lib/chat/session/chat-session.service.ts libs/backend/rpc-handlers/src/lib/chat/session/chat-slash-command-router.native.spec.ts libs/backend/rpc-handlers/src/lib/chat/session/chat-slash-command-router.service.ts libs/frontend/chat/src/lib/components/molecules/notifications/auth-required-banner.component.spec.ts libs/frontend/chat/src/lib/components/molecules/notifications/auth-required-banner.component.ts libs/frontend/chat/src/lib/components/templates/chat-view.component.html libs/frontend/chat/src/lib/components/templates/chat-view.component.spec.ts libs/frontend/chat/src/lib/components/templates/chat-view.component.ts libs/frontend/chat/src/lib/services/message-sender.service.spec.ts libs/frontend/chat/src/lib/services/message-sender.service.ts libs/frontend/core/src/lib/services/auth-state.service.spec.ts libs/frontend/core/src/lib/services/auth-state.service.ts libs/shared/src/lib/types/rpc/rpc-error-codes.types.ts
warning No cached ProjectGraph is available. The rule will be skipped.
          If you encounter this error as part of running standard `nx` commands then please open an issue on https://github.com/nrwl/nx
          @nx/enforce-module-boundaries
(repeated for 18 TypeScript files)

libs/backend/auth-providers/src/lib/auth/workspace-provider-profile-resolver.ts
  911:1  warning  File has too many lines (922). Maximum allowed is 700  max-lines

libs/backend/rpc-handlers/src/lib/chat/session/chat-session.connection-switch.spec.ts
  118:18  warning  Forbidden non-null assertion  @typescript-eslint/no-non-null-assertion

libs/backend/rpc-handlers/src/lib/chat/session/chat-session.service.ts
  962:1  warning  File has too many lines (3518). Maximum allowed is 700  max-lines

libs/frontend/chat/src/lib/components/templates/chat-view.component.spec.ts
  2800:5  warning  Forbidden non-null assertion  @typescript-eslint/no-non-null-assertion
  2847:5  warning  Forbidden non-null assertion  @typescript-eslint/no-non-null-assertion
  3895:5  warning  Forbidden non-null assertion  @typescript-eslint/no-non-null-assertion

libs/frontend/chat/src/lib/components/templates/chat-view.component.ts
  942:1  warning  File has too many lines (1682). Maximum allowed is 700  max-lines

libs/frontend/chat/src/lib/services/message-sender.service.ts
  1033:1  warning  File has too many lines (1001). Maximum allowed is 700  max-lines

libs/frontend/core/src/lib/services/auth-state.service.ts
  1238:1  warning  File has too many lines (819). Maximum allowed is 700  max-lines

✖ 9 problems (0 errors, 9 warnings)
exit 0
```

### CLI hint regression before the guard

```text
$ ls libs/frontend/chat/jest.config.ts
libs/frontend/chat/jest.config.ts
exit 0
$ npx jest --config libs/frontend/chat/jest.config.ts --runInBand --coverage=false --runTestsByPath libs/frontend/chat/src/lib/services/message-sender.service.spec.ts libs/frontend/chat/src/lib/components/templates/chat-view.component.spec.ts libs/frontend/chat/src/lib/components/molecules/notifications/auth-required-banner.component.spec.ts
FAIL chat libs/frontend/chat/src/lib/components/templates/chat-view.component.spec.ts
Test Suites: 1 failed, 2 passed, 3 total
Tests:       1 failed, 259 passed, 260 total
Snapshots:   0 total
Time:        4.259 s
exit 1
```

### Final chat checks and lint after the guard

```text
$ ls libs/frontend/chat/jest.config.ts
libs/frontend/chat/jest.config.ts
exit 0
$ npx jest --config libs/frontend/chat/jest.config.ts --runInBand --coverage=false --runTestsByPath libs/frontend/chat/src/lib/services/message-sender.service.spec.ts libs/frontend/chat/src/lib/components/templates/chat-view.component.spec.ts libs/frontend/chat/src/lib/components/molecules/notifications/auth-required-banner.component.spec.ts
Test Suites: 3 passed, 3 total
Tests:       260 passed, 260 total
Snapshots:   0 total
Time:        3.913 s, estimated 4 s
exit 0
$ npx tsc --noEmit --project libs/frontend/chat/tsconfig.lib.json
exit 0
$ npx eslint libs/backend/agent-sdk/src/lib/errors/auth-required.error.spec.ts libs/backend/agent-sdk/src/lib/errors/auth-required.error.ts libs/backend/auth-providers/src/lib/auth/workspace-provider-profile-resolver.spec.ts libs/backend/auth-providers/src/lib/auth/workspace-provider-profile-resolver.ts libs/backend/rpc-handlers/src/lib/chat/session/chat-session.connection-switch.spec.ts libs/backend/rpc-handlers/src/lib/chat/session/chat-session.native.spec.ts libs/backend/rpc-handlers/src/lib/chat/session/chat-session.service.ts libs/backend/rpc-handlers/src/lib/chat/session/chat-slash-command-router.native.spec.ts libs/backend/rpc-handlers/src/lib/chat/session/chat-slash-command-router.service.ts libs/frontend/chat/src/lib/components/molecules/notifications/auth-required-banner.component.spec.ts libs/frontend/chat/src/lib/components/molecules/notifications/auth-required-banner.component.ts libs/frontend/chat/src/lib/components/templates/chat-view.component.html libs/frontend/chat/src/lib/components/templates/chat-view.component.spec.ts libs/frontend/chat/src/lib/components/templates/chat-view.component.ts libs/frontend/chat/src/lib/services/message-sender.service.spec.ts libs/frontend/chat/src/lib/services/message-sender.service.ts libs/frontend/core/src/lib/services/auth-state.service.spec.ts libs/frontend/core/src/lib/services/auth-state.service.ts libs/shared/src/lib/types/rpc/rpc-error-codes.types.ts
warning No cached ProjectGraph is available. The rule will be skipped.
          If you encounter this error as part of running standard `nx` commands then please open an issue on https://github.com/nrwl/nx
          @nx/enforce-module-boundaries
(repeated for 18 TypeScript files)

libs/backend/auth-providers/src/lib/auth/workspace-provider-profile-resolver.ts
  911:1  warning  File has too many lines (922). Maximum allowed is 700  max-lines

libs/backend/rpc-handlers/src/lib/chat/session/chat-session.connection-switch.spec.ts
  118:18  warning  Forbidden non-null assertion  @typescript-eslint/no-non-null-assertion

libs/backend/rpc-handlers/src/lib/chat/session/chat-session.service.ts
  962:1  warning  File has too many lines (3518). Maximum allowed is 700  max-lines

libs/frontend/chat/src/lib/components/templates/chat-view.component.spec.ts
  2820:5  warning  Forbidden non-null assertion  @typescript-eslint/no-non-null-assertion
  2867:5  warning  Forbidden non-null assertion  @typescript-eslint/no-non-null-assertion
  3915:5  warning  Forbidden non-null assertion  @typescript-eslint/no-non-null-assertion

libs/frontend/chat/src/lib/components/templates/chat-view.component.ts
  942:1  warning  File has too many lines (1683). Maximum allowed is 700  max-lines

libs/frontend/chat/src/lib/services/message-sender.service.ts
  1033:1  warning  File has too many lines (1001). Maximum allowed is 700  max-lines

libs/frontend/core/src/lib/services/auth-state.service.ts
  1238:1  warning  File has too many lines (819). Maximum allowed is 700  max-lines

✖ 9 problems (0 errors, 9 warnings)
exit 0
```

## Final result

The additional Antigravity CLI test reproduced the sign-in hint replacing the provider mismatch sentence. The guard now returns the backend message first. The existing credential hint test still passes.

All 603 tests passed across nine suites. All six library type checks exited 0. ESLint exited 0 with five file-length warnings and four non-null assertion warnings. The module-boundary rule skipped because there was no cached project graph. Angular DOM tests cover the labels. Electron visual review belongs to the coordinator.
