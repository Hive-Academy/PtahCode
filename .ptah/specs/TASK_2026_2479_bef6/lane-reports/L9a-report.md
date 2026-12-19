# L9a Electron composition and background runner

## Changes

Used the workspace ddd-architecture skill. Changes are confined to these files and this report.

- `apps/ptah-electron/src/di/codex-lane-composition.ts`
- `apps/ptah-electron/src/di/codex-lane-composition.spec.ts`
- `apps/ptah-electron/src/di/codex-runtime-composition.ts`
- `apps/ptah-electron/src/di/codex-runtime-composition.spec.ts`
- `libs/backend/cli-agent-runtime/src/lib/background-run/codex-background-runner.ts`
- `libs/backend/cli-agent-runtime/src/lib/background-run/codex-background-runner.spec.ts`

Electron registers create() for openai-codex and createApi() for codex-api. Profiles bind the provider before any probe. Only ChatGPT passes subscription admission. API detection and execution use the registered NativeApiKeyAccess singleton lazily, with a WeakMap for issued handles. Unknown handles, absent stores, unreadable keys and rotation fail closed. Catalog opens obtain separate gated handles. Normal and fallback opens forward the selection, secrets and options separately. The fallback rechecks the selected executable before credential revalidation.

Background jobs use optional CodexBackgroundRunnerPorts.prepareApi(home, selection, signal), which returns a handle and admitChatDispatch or undefined. API jobs skip readAccount, revalidate before spawn, require env-key transport, and rely on the live runtime for dispatch checks. Subscription jobs still probe the home and use the existing payer check.

## L9b interfaces

- Electron supplies CodexChatHostPortsDeps.nativeKeys as Pick<NativeApiKeyAccess, 'revision' | 'forCodexApiLaunch' | 'isLaunchCredentialCurrent'> and selectionSnapshot as Pick<CodexSelectionSnapshotPort, 'selectForOpen'>. billingAuth.admit is subscription only.
- Chat preparation must return apiLaunch with selection and apiCredential, and a profile containing disabledUserMcpServers and admitChatDispatch(home, providerId). Forward the original profile, resume, MCP secrets, selection and options containing apiCredential to CodexRuntime.open. Electron refuses an unissued handle. API billing requires a live readBillingMode of api-key and identity.apiTransport of env-key.
- The background runner re-exports readCodexUserMcpServerNames through the existing background-run and cli-agent-runtime barrels. Both hosts can import it from @ptah-extension/cli-agent-runtime and pass (cwd, { codexHome, includePtah: true }). An incomplete result must fail closed.

## Isolation and limitations

- API factory construction, profile resolution and auth do not read home login data. API catalog isolation uses the existing L7 MCP discovery helper, which inspects configured home and trusted project config.toml at runtime for server names. The catalog disables discovered servers and refuses a user server named ptah because the lane builder reserves that name. No real user home content or credentials were used for testing.
- D43 applies even with the startup guards. The current chat and default background config builders cannot serialize per-server disables. Electron refuses API chat and default background opens with inherited user MCP servers, including HTTP servers, since discovery provides names only. Explicit stdio chat entries are refused. No-tools background jobs use the existing disable list. A narrower policy requires runtime builder support outside this write set.
- No live key, real binary, full Electron session, cross-process rotation, network call or Windows launch tested here. Tests use fake keys, mock executable gates and runtime doubles. Existing L3 evidence covers the real-binary hazard.

## Verification

- Focused Electron Jest including container.smoke.spec.ts passed 162 tests in 3 suites.
- Focused cli-agent-runtime Jest passed 46 tests in 1 suite.
- ptah_get_diagnostics exceeded its 1024 MB limit. Focused compiler and lint checks recorded below.
- npx tsc --noEmit --project passed for both apps/ptah-electron/tsconfig.spec.json and libs/backend/cli-agent-runtime/tsconfig.spec.json. No external errors observed.
- npx eslint on the six files exited 0. Existing preserve-caught-error and max-lines warnings in codex-runtime-composition.ts remain. The Nx module boundary rule skipped because the project graph was uncached.
