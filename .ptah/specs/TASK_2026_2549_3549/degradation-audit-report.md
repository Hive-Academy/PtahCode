# Pi harness degradation audit

The locations follow the original audit inventory. Six fixes add fixed diagnostic codes. Five of those fixes also need reported markers because the audit does not recognize warnings or the dialog reporting callback. The remaining 34 sites preserve deliberate fallbacks or existing reports.

| File and original line | Kind | Decision | Reason |
| --- | --- | --- | --- |
| `apps/ptah-electron/src/di/pi/pi-composition.ts:145` | catch-return-sentinel | suppress | An unresolved workspace entry cannot establish root membership. |
| `apps/ptah-electron/src/di/pi/pi-composition.ts:169` | catch-return-sentinel | fix | Log PI_AGENT_STATUS_FAILED and deny access when ownership cannot be verified. |
| `apps/ptah-electron/src/di/pi/pi-composition.ts:295` | catch-return-sentinel | fix | Log PI_CONNECTION_INIT_FAILED and leave the connection unavailable. |
| `apps/ptah-electron/src/di/pi/pi-composition.ts:308` | catch-return-sentinel | fix | Log PI_GENERATION_READ_FAILED and leave Pi disabled for this lookup. |
| `apps/ptah-electron/src/di/pi/pi-composition.ts:521` | catch-return-sentinel | fix | Log PI_HISTORY_ROOT_CHECK_FAILED when a workspace cannot be checked for history overlap. |
| `apps/ptah-electron/src/di/pi/pi-connection.ts:316` | catch-return-sentinel | suppress | commit logs PI_CONSENT_PERSIST_FAILED before shutting down. |
| `apps/ptah-electron/src/di/pi/pi-connection.ts:345` | catch-return-sentinel | suppress | warn() logs the secret protection lookup failure without reading the key. |
| `apps/ptah-electron/src/di/pi/pi-connection.ts:429` | catch-return-sentinel | suppress | warn() logs unavailable connection state before rejecting the grant. |
| `apps/ptah-electron/src/di/pi/pi-connection.ts:553` | catch-return-sentinel | suppress | warn() logs the failed choice lookup before returning no candidate. |
| `apps/ptah-electron/src/di/pi/pi-connection.ts:606` | catch-return-sentinel | suppress | warn() logs the consent prompt failure before denying approval. |
| `apps/ptah-electron/src/di/pi/pi-connection.ts:634` | catch-return-sentinel | suppress | warn() logs the failed child consent lookup before withholding the grant. |
| `apps/ptah-electron/src/di/pi/pi-connection.ts:721` | catch-return-sentinel | suppress | warn() logs the authorization failure before refusing the session. |
| `apps/ptah-electron/src/di/pi/pi-connection.ts:763` | catch-return-sentinel | suppress | warn() logs the failed chat binding update before returning false. |
| `apps/ptah-electron/src/di/pi/pi-connection.ts:883` | catch-return-sentinel | suppress | Only origins accepted by piSourceOrigin qualify as settings sources. |
| `apps/ptah-electron/src/di/pi/pi-connection.ts:946` | catch-return-sentinel | suppress | warn() logs the failed removal of the saved chat binding. |
| `apps/ptah-electron/src/di/pi/pi-isolation.ts:493` | promise-catch-sentinel | suppress | PiLiveSession.complete signals failure via admission, terminal event or compact(). |
| `apps/ptah-electron/src/di/pi/pi-operations.ts:54` | catch-return-sentinel | suppress | A missing or inaccessible executable fails the host support probe. |
| `apps/ptah-electron/src/di/pi/pi-operations.ts:69` | catch-return-sentinel | suppress | Unreadable procfs entries make process tracking unavailable. |
| `apps/ptah-electron/src/di/pi/pi-operations.ts:675` | catch-return-sentinel | suppress | Only PATH directories with verifiable mode and canonical path qualify. |
| `apps/ptah-electron/src/di/pi/pi-protocol.ts:382` | catch-return-sentinel | suppress | guard.refused receives the check error before any chunk is sent. |
| `apps/ptah-electron/src/di/pi/pi-runtime.ts:173` | promise-catch-sentinel | suppress | close() returns the original closed promise, including shutdown failures. |
| `apps/ptah-electron/src/di/pi/pi-runtime.ts:343` | catch-return-sentinel | suppress | stop() fails startup or the active turn and signals session closure. |
| `apps/ptah-electron/src/di/pi/pi-runtime.ts:652` | catch-return-sentinel | suppress | stop('journal-failed') reports the failure through turn completion. |
| `apps/ptah-electron/src/di/pi/pi-runtime.ts:673` | promise-catch-sentinel | suppress | The chunk sender awaits the original ack promise after sending. |
| `apps/ptah-electron/src/di/pi/pi-runtime.ts:913` | catch-return-sentinel | suppress | unconfirmed() rejects the session close promise on kill failure. |
| `apps/ptah-electron/src/di/pi/pi-runtime.ts:936` | promise-catch-sentinel | suppress | Exit waits for turn settlement solely to order journal cleanup. |
| `apps/ptah-electron/src/di/pi/pi-runtime.ts:1221` | promise-catch-sentinel | suppress | Reopening waits for prior shutdown to settle and checks session ownership again. |
| `apps/ptah-electron/src/di/pi/pi-settings.ts:95` | catch-return-sentinel | fix | Log PI_CATALOG_DIALOG_FAILED on unexpected dialog failure and keep consent denied. |
| `apps/ptah-electron/src/di/pi/pi-tools.ts:179` | catch-return-sentinel | suppress | buildPiCatalog returns skipped names for the warning in pi-composition describe(). |
| `apps/ptah-electron/src/di/pi/pi-worker.ts:308` | catch-return-sentinel | suppress | fail() errors the response stream and rejects the inference request. |
| `apps/ptah-electron/src/di/pi/pi-worker.ts:619` | promise-catch-sentinel | suppress | SDK abort is best effort once duplicate tool IDs have failed the turn. |
| `apps/ptah-electron/src/di/pi/pi-worker.ts:656` | promise-catch-sentinel | suppress | SDK abort is best effort after revoking the turn signal and pending calls. |
| `apps/ptah-electron/src/di/pi/pi-worker.ts:805` | promise-catch-sentinel | suppress | fault() sends a fault frame to the host and schedules worker exit. |
| `libs/backend/agent-sdk/src/lib/provider-session/provider-session-session-controls.ts:239` | promise-catch-sentinel | fix | Log PROVIDER_COMPACT_INTERRUPT_FAILED and PROVIDER_COMPACT_RELEASE_FAILED independently during pending compaction cancellation. |
| `libs/backend/auth-providers/src/lib/auth/stored-loopback-catalog.ts:11` | promise-catch-sentinel | suppress | Zod drops invalid optional context limits while retaining the model ID. |
| `libs/backend/cli-agent-runtime/src/lib/session-children/session-spawner.service.ts:1024` | catch-return-sentinel | suppress | cancelAdmission saves the refusal reason for runAcceptedStart to surface. |
| `libs/backend/rpc-handlers/src/lib/chat/session/live-turn-settings.ts:42` | catch-return-sentinel | suppress | Providers may omit effort support. Other failures reach logger.warn below. |
| `libs/backend/vscode-lm-tools/src/lib/code-execution/mcp-core/native-tool-bridge.ts:464` | catch-return-sentinel | suppress | A folder that cannot be resolved cannot prove workspace membership. |
| `libs/frontend/chat-ui/src/lib/molecules/permissions/permission-request-card.component.ts:165` | catch-return-sentinel | suppress | An invalid URL has no host to display in the permission card. |
| `libs/frontend/chat/src/lib/settings/providers/pi-settings.component.ts:340` | catch-return-sentinel | suppress | Older hosts may lack the settings RPC. Current request failures set the UI error. |

## Checks

The Electron runtime and worker specs exercise PiChannel. The provider session chat adapter spec covers session controls. Neither module has a dedicated spec. Silent commands have their exit status recorded. Paths are workspace-relative.

### Initial audit before marking warning callbacks

```text
$ npx ts-node --transpile-only tools/degradation-audit/check-degradation.ts
degradation-audit: scanned 5366 file(s)
  apps/ptah-electron/src/di/pi/pi-composition.ts:170 [catch-return-sentinel] catch swallows error and returns a literal
  apps/ptah-electron/src/di/pi/pi-composition.ts:298 [catch-return-sentinel] catch swallows error and returns a literal
  apps/ptah-electron/src/di/pi/pi-composition.ts:312 [catch-return-sentinel] catch swallows error and returns a literal
  apps/ptah-electron/src/di/pi/pi-composition.ts:526 [catch-return-sentinel] catch swallows error and returns a literal
  apps/ptah-electron/src/di/pi/pi-settings.ts:96 [catch-return-sentinel] catch swallows error and returns a literal

degradation-audit: per-directory totals
  apps/ptah-electron: 5 FAIL (baseline 0)

degradation-audit: TOTAL 5 unsuppressed site(s)
Exit status 1
```

### Focused verification

```text
$ npx ts-node --transpile-only tools/degradation-audit/check-degradation.ts
degradation-audit: scanned 5366 file(s)

degradation-audit: per-directory totals

degradation-audit: TOTAL 0 unsuppressed site(s)
Exit status 0
```

```text
$ npx eslint apps/ptah-electron/src/di/pi/pi-composition.ts apps/ptah-electron/src/di/pi/pi-connection.ts apps/ptah-electron/src/di/pi/pi-isolation.ts apps/ptah-electron/src/di/pi/pi-operations.ts apps/ptah-electron/src/di/pi/pi-protocol.ts apps/ptah-electron/src/di/pi/pi-runtime.ts apps/ptah-electron/src/di/pi/pi-settings.ts apps/ptah-electron/src/di/pi/pi-tools.ts apps/ptah-electron/src/di/pi/pi-worker.ts libs/backend/agent-sdk/src/lib/provider-session/provider-session-session-controls.ts libs/backend/auth-providers/src/lib/auth/stored-loopback-catalog.ts libs/backend/cli-agent-runtime/src/lib/session-children/session-spawner.service.ts libs/backend/rpc-handlers/src/lib/chat/session/live-turn-settings.ts libs/backend/vscode-lm-tools/src/lib/code-execution/mcp-core/native-tool-bridge.ts libs/frontend/chat-ui/src/lib/molecules/permissions/permission-request-card.component.ts libs/frontend/chat/src/lib/settings/providers/pi-settings.component.ts
apps/ptah-electron/src/di/pi/pi-composition.ts
  711:1  warning  File has too many lines (1124). Maximum allowed is 700  max-lines

apps/ptah-electron/src/di/pi/pi-connection.ts
  723:1  warning  File has too many lines (944). Maximum allowed is 700  max-lines

apps/ptah-electron/src/di/pi/pi-operations.ts
  747:1  warning  File has too many lines (748). Maximum allowed is 700  max-lines

apps/ptah-electron/src/di/pi/pi-runtime.ts
  712:1  warning  File has too many lines (1249). Maximum allowed is 700  max-lines

apps/ptah-electron/src/di/pi/pi-worker.ts
  721:1  warning  File has too many lines (792). Maximum allowed is 700  max-lines

libs/backend/cli-agent-runtime/src/lib/session-children/session-spawner.service.ts
   894:1   warning  File has too many lines (5242). Maximum allowed is 700  max-lines
  4577:15  warning  Forbidden non-null assertion                            @typescript-eslint/no-non-null-assertion

libs/backend/vscode-lm-tools/src/lib/code-execution/mcp-core/native-tool-bridge.ts
  722:1  warning  File has too many lines (762). Maximum allowed is 700  max-lines

✖ 8 problems (0 errors, 8 warnings)
Exit status 0
```

```text
$ npx tsc --noEmit --project apps/ptah-electron/tsconfig.app.json
Exit status 0
```

```text
$ npx tsc --noEmit --project libs/backend/agent-sdk/tsconfig.lib.json
Exit status 0
```

```text
$ npx tsc --noEmit --project libs/backend/auth-providers/tsconfig.lib.json
Exit status 0
```

```text
$ npx tsc --noEmit --project libs/backend/cli-agent-runtime/tsconfig.lib.json
Exit status 0
```

```text
$ npx tsc --noEmit --project libs/backend/rpc-handlers/tsconfig.lib.json
Exit status 0
```

```text
$ npx tsc --noEmit --project libs/backend/vscode-lm-tools/tsconfig.lib.json
Exit status 0
```

```text
$ npx tsc --noEmit --project libs/frontend/chat-ui/tsconfig.lib.json
Exit status 0
```

```text
$ npx tsc --noEmit --project libs/frontend/chat/tsconfig.lib.json
Exit status 0
```

```text
$ npx jest --config apps/ptah-electron/jest.config.ts --runInBand --coverage=false --runTestsByPath apps/ptah-electron/src/di/pi/pi-composition.spec.ts apps/ptah-electron/src/di/pi/pi-connection.spec.ts apps/ptah-electron/src/di/pi/pi-isolation.spec.ts apps/ptah-electron/src/di/pi/pi-operations.spec.ts apps/ptah-electron/src/di/pi/pi-runtime.spec.ts apps/ptah-electron/src/di/pi/pi-settings.spec.ts apps/ptah-electron/src/di/pi/pi-tools.spec.ts apps/ptah-electron/src/di/pi/pi-worker.spec.ts
Test Suites: 8 passed, 8 total
Tests:       309 passed, 309 total
Snapshots:   0 total
Time:        43.742 s, estimated 58 s
Ran all test suites within paths "apps/ptah-electron/src/di/pi/pi-composition.spec.ts", "apps/ptah-electron/src/di/pi/pi-connection.spec.ts", "apps/ptah-electron/src/di/pi/pi-isolation.spec.ts", "apps/ptah-electron/src/di/pi/pi-operations.spec.ts", "apps/ptah-electron/src/di/pi/pi-runtime.spec.ts", "apps/ptah-electron/src/di/pi/pi-settings.spec.ts", "apps/ptah-electron/src/di/pi/pi-tools.spec.ts", "apps/ptah-electron/src/di/pi/pi-worker.spec.ts".
Exit status 0
```

```text
$ npx jest --config libs/backend/agent-sdk/jest.config.ts --runInBand --coverage=false --runTestsByPath libs/backend/agent-sdk/src/lib/provider-session/provider-session-chat-adapter.spec.ts
Test Suites: 1 passed, 1 total
Tests:       83 passed, 83 total
Snapshots:   0 total
Time:        3.685 s
Ran all test suites within paths "libs/backend/agent-sdk/src/lib/provider-session/provider-session-chat-adapter.spec.ts".
Exit status 0
```

```text
$ npx jest --config libs/backend/auth-providers/jest.config.ts --runInBand --coverage=false --runTestsByPath libs/backend/auth-providers/src/lib/auth/stored-loopback-catalog.spec.ts
Test Suites: 1 passed, 1 total
Tests:       11 passed, 11 total
Snapshots:   0 total
Time:        1.961 s
Ran all test suites within paths "libs/backend/auth-providers/src/lib/auth/stored-loopback-catalog.spec.ts".
Exit status 0
```

```text
$ npx jest --config libs/backend/cli-agent-runtime/jest.config.ts --runInBand --coverage=false --runTestsByPath libs/backend/cli-agent-runtime/src/lib/session-children/session-spawner.service.spec.ts
Test Suites: 1 passed, 1 total
Tests:       221 passed, 221 total
Snapshots:   0 total
Time:        13.94 s
Ran all test suites within paths "libs/backend/cli-agent-runtime/src/lib/session-children/session-spawner.service.spec.ts".
Exit status 0
```

```text
$ npx jest --config libs/backend/rpc-handlers/jest.config.ts --runInBand --coverage=false --runTestsByPath libs/backend/rpc-handlers/src/lib/chat/session/live-turn-settings.spec.ts
Test Suites: 1 passed, 1 total
Tests:       7 passed, 7 total
Snapshots:   0 total
Time:        4.113 s
Ran all test suites within paths "libs/backend/rpc-handlers/src/lib/chat/session/live-turn-settings.spec.ts".
Exit status 0
```

```text
$ npx jest --config libs/backend/vscode-lm-tools/jest.config.ts --runInBand --coverage=false --runTestsByPath libs/backend/vscode-lm-tools/src/lib/code-execution/mcp-core/native-tool-bridge.spec.ts
Test Suites: 1 passed, 1 total
Tests:       30 passed, 30 total
Snapshots:   0 total
Time:        21.085 s
Ran all test suites within paths "libs/backend/vscode-lm-tools/src/lib/code-execution/mcp-core/native-tool-bridge.spec.ts".
Exit status 0
```

```text
$ npx jest --config libs/frontend/chat-ui/jest.config.ts --runInBand --coverage=false --runTestsByPath libs/frontend/chat-ui/src/lib/molecules/permissions/permission-request-card.component.spec.ts
Test Suites: 1 passed, 1 total
Tests:       31 passed, 31 total
Snapshots:   0 total
Time:        1.184 s
Ran all test suites within paths "libs/frontend/chat-ui/src/lib/molecules/permissions/permission-request-card.component.spec.ts".
Exit status 0
```

```text
$ npx jest --config libs/frontend/chat/jest.config.ts --runInBand --coverage=false --runTestsByPath libs/frontend/chat/src/lib/settings/providers/pi-settings.component.spec.ts
Test Suites: 1 passed, 1 total
Tests:       17 passed, 17 total
Snapshots:   0 total
Time:        1.199 s
Ran all test suites within paths "libs/frontend/chat/src/lib/settings/providers/pi-settings.component.spec.ts".
Exit status 0
```

### Final reruns after adding regression coverage and requiring the reporting callbacks

```text
$ npx ts-node --transpile-only tools/degradation-audit/check-degradation.ts
degradation-audit: scanned 5366 file(s)

degradation-audit: per-directory totals

degradation-audit: TOTAL 0 unsuppressed site(s)
Exit status 0
```

```text
$ npx eslint apps/ptah-electron/src/di/pi/pi-composition.ts apps/ptah-electron/src/di/pi/pi-connection.ts apps/ptah-electron/src/di/pi/pi-isolation.ts apps/ptah-electron/src/di/pi/pi-operations.ts apps/ptah-electron/src/di/pi/pi-protocol.ts apps/ptah-electron/src/di/pi/pi-runtime.ts apps/ptah-electron/src/di/pi/pi-settings.ts apps/ptah-electron/src/di/pi/pi-tools.ts apps/ptah-electron/src/di/pi/pi-worker.ts libs/backend/agent-sdk/src/lib/provider-session/provider-session-session-controls.ts libs/backend/auth-providers/src/lib/auth/stored-loopback-catalog.ts libs/backend/cli-agent-runtime/src/lib/session-children/session-spawner.service.ts libs/backend/rpc-handlers/src/lib/chat/session/live-turn-settings.ts libs/backend/vscode-lm-tools/src/lib/code-execution/mcp-core/native-tool-bridge.ts libs/frontend/chat-ui/src/lib/molecules/permissions/permission-request-card.component.ts libs/frontend/chat/src/lib/settings/providers/pi-settings.component.ts apps/ptah-electron/src/di/pi/pi-composition.spec.ts apps/ptah-electron/src/di/pi/pi-settings.spec.ts
apps/ptah-electron/src/di/pi/pi-composition.ts
  711:1  warning  File has too many lines (1125). Maximum allowed is 700  max-lines

apps/ptah-electron/src/di/pi/pi-connection.ts
  723:1  warning  File has too many lines (944). Maximum allowed is 700  max-lines

apps/ptah-electron/src/di/pi/pi-operations.ts
  747:1  warning  File has too many lines (748). Maximum allowed is 700  max-lines

apps/ptah-electron/src/di/pi/pi-runtime.ts
  712:1  warning  File has too many lines (1249). Maximum allowed is 700  max-lines

apps/ptah-electron/src/di/pi/pi-worker.ts
  721:1  warning  File has too many lines (792). Maximum allowed is 700  max-lines

libs/backend/cli-agent-runtime/src/lib/session-children/session-spawner.service.ts
   894:1   warning  File has too many lines (5242). Maximum allowed is 700  max-lines
  4577:15  warning  Forbidden non-null assertion                            @typescript-eslint/no-non-null-assertion

libs/backend/vscode-lm-tools/src/lib/code-execution/mcp-core/native-tool-bridge.ts
  722:1  warning  File has too many lines (762). Maximum allowed is 700  max-lines

✖ 8 problems (0 errors, 8 warnings)
Exit status 0
```

```text
$ npx tsc --noEmit --project apps/ptah-electron/tsconfig.app.json
Exit status 0
```

### Supplementary Ptah diagnostics

All three scoped requests returned the same timeout. The eight direct project type checks above exited successfully.

```text
## Diagnostics


**Source:** typescript-compiler — Unavailable (reason below).


**Coverage:** qualified — 18 files unchecked (pass `files` to check them).  

`{"clean":false,"reasons":["unchecked"],"unchecked":18}`

### Not checked

- 18 typescript files — TypeScript check unavailable: TypeScript check still running after 45s. It was not cancelled — retry shortly and the completed result is served from cache.
```
