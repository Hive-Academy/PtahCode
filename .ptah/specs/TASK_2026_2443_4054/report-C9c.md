# C9c degradation audit for #1732

The initial scan found 27 unsuppressed sites in 5,110 files. The table uses the original line numbers. Decision (a) documents existing handling at 26 sites. Decision (b) adds one fixed warning through Electron’s existing logger. Return values are unchanged.

| Site | Decision | Reason |
| --- | --- | --- |
| `apps/ptah-electron/src/di/codex-lane-composition.ts:323` | a (reported) | Lane admission rejects with a fixed account error to keep home paths private. |
| `apps/ptah-electron/src/di/codex-runtime-composition.ts:853` | a (reported) | Chat open refuses the selected connection without exposing the home probe error. |
| `apps/ptah-electron/src/di/provider-session-composition.ts:449` | b | An event stream or recorder failure could silently stop Gemini rejection tracking. Log a fixed warning. |
| `libs/backend/acp-runtime/src/lib/acp-session-runtime.ts:486` | a (reported) | The RPC error retains its code and redacted message. Unsafe nested data may contain the key. |
| `libs/backend/auth-providers/src/lib/auth/native-api-key-access.ts:119` | a (reported) | A null read yields unreadable status and withholds launch and activation credentials. |
| `libs/backend/auth-providers/src/lib/auth/native-api-key-access.ts:133` | a (reported) | A failed key write returns false without advancing the revision or exposing store errors. |
| `libs/backend/auth-providers/src/lib/auth/native-api-key-access.ts:143` | a (optional-capability) | Revision listeners are advisory. The write has committed and listener errors may contain secrets. |
| `libs/backend/auth-providers/src/lib/providers/codex/codex-home-auth.service.ts:167` | a (reported) | A failed command returns false after home reconciliation without exposing credentials. |
| `libs/backend/auth-providers/src/lib/providers/codex/codex-home-auth.service.ts:191` | a (reported) | Failed activation or logout returns false after reconciliation and cannot confirm ownership. |
| `libs/backend/cli-agent-runtime/src/lib/background-run/provider-session-background-runner.ts:365` | a (reported) | An unreadable Gemini key stops launch with signed-out status without leaking the key. |
| `libs/backend/cli-engine/src/lib/codex-lane-runtime-composition.ts:342` | a (reported) | Lane admission rejects with a fixed account error to keep home paths private. |
| `libs/backend/rpc-handlers/src/lib/handlers/auth/api-key-methods.ts:266` | a (reported) | The failed Gemini delete remains a failure even if the follow-up status probe fails. |
| `libs/backend/rpc-handlers/src/lib/handlers/auth/api-key-methods.ts:310` | a (reported) | A failed home probe yields a stale snapshot with unknown account and no confirmed owner. |
| `libs/backend/rpc-handlers/src/lib/handlers/auth/api-key-methods.ts:382` | a (reported) | The command reports storage and follow-up outcomes separately without exposing transition errors. |
| `libs/backend/rpc-handlers/src/lib/handlers/auth/auth-status-cache.ts:284` | a (optional-capability) | Auth status omits an unavailable home snapshot so clients cannot act on unverified home details. |
| `libs/backend/rpc-handlers/src/lib/handlers/auth/effective-route-method.ts:76` | a (optional-capability) | Zod drops an invalid masked hint while preserving the saved key status. |
| `libs/backend/rpc-handlers/src/lib/handlers/auth/interactive-login-methods.ts:68` | a (reported) | Missing home evidence refuses login with confirmation-required. |
| `libs/backend/rpc-handlers/src/lib/handlers/auth/interactive-login-methods.ts:157` | a (reported) | Sentry gets a fixed sign-in error and the transition receives false. |
| `libs/backend/rpc-handlers/src/lib/handlers/auth/interactive-login-methods.ts:170` | a (reported) | The settled login result reports failure without forwarding the home transition error. |
| `libs/backend/rpc-handlers/src/lib/handlers/auth/interactive-login-methods.ts:176` | a (optional-capability) | The login outcome stands without a post-login home snapshot. No home details are inferred. |
| `libs/frontend/chat/src/lib/settings/providers/connection-drawer/codex-api-key-block.component.ts:210` | a (reported) | A failed refresh shows the key read alert and retry action. |
| `libs/frontend/chat/src/lib/settings/providers/connection-drawer/codex-api-key-block.component.ts:283` | a (reported) | A missing reply produces a fixed failure notice for the requested key action. |
| `libs/frontend/core/src/lib/services/codex-sign-in.service.ts:80` | a (reported) | Invalid switch consent still shows confirmation-required if the refresh fails. |
| `libs/frontend/core/src/lib/services/codex-sign-in.service.ts:92` | a (reported) | A failed home recheck sets the unavailable refusal for the current attempt. |
| `libs/frontend/core/src/lib/services/codex-sign-in.service.ts:103` | a (reported) | A failed preflight refresh blocks sign-in with the unavailable refusal. |
| `libs/frontend/core/src/lib/services/codex-sign-in.service.ts:115` | a (reported) | A changed account or revision still requires confirmation if the refresh fails. |
| `libs/frontend/core/src/lib/services/codex-sign-in.service.ts:138` | a (reported) | The host refusal stays visible even if refreshing the home fails. |

## Focused checks

The 14 source files above and `apps/ptah-electron/src/di/provider-session-composition.spec.ts` comprise the change set. The new test makes the recorder throw a sentinel and checks that the warning appears without the sentinel. Electron uses `tsconfig.app.json` because it has no `tsconfig.lib.json`.

- `npx ts-node --transpile-only tools/degradation-audit/check-degradation.ts` exited 0.

```text
degradation-audit: scanned 5110 file(s)

degradation-audit: per-directory totals

degradation-audit: TOTAL 0 unsuppressed site(s)
```

- `npx jest --config apps/ptah-electron/jest.config.ts --runInBand --coverage=false --runTestsByPath apps/ptah-electron/src/di/provider-session-composition.spec.ts` exited 0.

```text
Test Suites: 1 passed, 1 total
Tests:       41 passed, 41 total
Snapshots:   0 total
Time:        12.427 s
Ran all test suites within paths "apps/ptah-electron/src/di/provider-session-composition.spec.ts".
```

- `npx eslint apps/ptah-electron/src/di/codex-lane-composition.ts apps/ptah-electron/src/di/codex-runtime-composition.ts apps/ptah-electron/src/di/provider-session-composition.ts libs/backend/acp-runtime/src/lib/acp-session-runtime.ts libs/backend/auth-providers/src/lib/auth/native-api-key-access.ts libs/backend/auth-providers/src/lib/providers/codex/codex-home-auth.service.ts libs/backend/cli-agent-runtime/src/lib/background-run/provider-session-background-runner.ts libs/backend/cli-engine/src/lib/codex-lane-runtime-composition.ts libs/backend/rpc-handlers/src/lib/handlers/auth/api-key-methods.ts libs/backend/rpc-handlers/src/lib/handlers/auth/auth-status-cache.ts libs/backend/rpc-handlers/src/lib/handlers/auth/effective-route-method.ts libs/backend/rpc-handlers/src/lib/handlers/auth/interactive-login-methods.ts libs/frontend/chat/src/lib/settings/providers/connection-drawer/codex-api-key-block.component.ts libs/frontend/core/src/lib/services/codex-sign-in.service.ts apps/ptah-electron/src/di/provider-session-composition.spec.ts` exited 0.

```text
apps/ptah-electron/src/di/codex-runtime-composition.ts
  435:7  warning  There is no `cause` attached to the symptom error being thrown  preserve-caught-error
  757:1  warning  File has too many lines (1266). Maximum allowed is 700          max-lines

apps/ptah-electron/src/di/provider-session-composition.ts
  799:1  warning  File has too many lines (883). Maximum allowed is 700  max-lines

libs/backend/acp-runtime/src/lib/acp-session-runtime.ts
  1009:1  warning  File has too many lines (1928). Maximum allowed is 700  max-lines

✖ 4 problems (0 errors, 4 warnings)
```

- `npx tsc --noEmit --project apps/ptah-electron/tsconfig.app.json` exited 0.
- `npx tsc --noEmit --project libs/backend/acp-runtime/tsconfig.lib.json` exited 0.
- `npx tsc --noEmit --project libs/backend/auth-providers/tsconfig.lib.json` exited 0.
- `npx tsc --noEmit --project libs/backend/cli-agent-runtime/tsconfig.lib.json` exited 0.
- `npx tsc --noEmit --project libs/backend/cli-engine/tsconfig.lib.json` exited 0.
- `npx tsc --noEmit --project libs/backend/rpc-handlers/tsconfig.lib.json` exited 0.
- `npx tsc --noEmit --project libs/frontend/chat/tsconfig.lib.json` exited 0.
- `npx tsc --noEmit --project libs/frontend/core/tsconfig.lib.json` exited 0.

No open decisions. ESLint warnings are listed above. No raw exception was added to logging or error causes.
