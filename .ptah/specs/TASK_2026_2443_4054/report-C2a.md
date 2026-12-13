# C2a · TASK_2026_2443_4054 · #1732

## Outcome

Parity row 86 is covered by focused tests. Fresh verified account/read distinguishes chatgpt, apiKey, signedOut and unknown. Missing or unsupported Codex executable selection is distinguished from account-read failure. Only ChatGPT requests quota. The legacy auth-free null-account result has no payer. The default reader and token status require ChatGPT while billing still describes the actual account.

## Changed files

- `libs/backend/codex-runtime/src/lib/codex-account-probe.ts`
- `libs/backend/codex-runtime/src/lib/codex-account-probe.spec.ts`
- `libs/backend/auth-providers/src/lib/providers/codex/codex-home-auth.service.ts`
- `libs/backend/auth-providers/src/lib/providers/codex/codex-home-auth.service.spec.ts`
- `libs/backend/auth-providers/src/lib/providers/codex/codex-activation-state.ts`
- `libs/backend/auth-providers/src/lib/providers/codex/codex-activation-state.spec.ts`
- `libs/backend/auth-providers/src/lib/providers/register-providers.ts`
- `libs/backend/auth-providers/src/lib/providers/register-providers.spec.ts`
- `libs/backend/auth-providers/src/lib/providers/codex/codex-auth.service.spec.ts`

The coordinator approved the registration pair and the default service fixture in addition to the six brief files. No CLI skill was required.

## Host integration

- SDK_CODEX_HOME_AUTH now uses CodexHomeAuthService.forHost(c). The global PLATFORM_TOKENS.STATE_STORAGE holds codex.connectionActivation.v1, a slot generation and mutually exclusive flags indexed by SHA-256 of normalized home. There is no credential, key hint or path in this state.
- Use snapshot(home) for fresh shared evidence and admit(home, providerId) immediately before dispatch. Only API admission checks native slot status. The one-argument constructor cannot grant API ownership.
- Use transition(home, revision, action, perform) for confirmed host commands. Actions are confirm, stop, save, delete, activate, logout and chatgpt. Confirm and stop need no callback. Other callbacks must return terminal success, including interactive login. Activation requires the host's own saved-key login. Use a fresh snapshot between successive commands. The shared queue blocks admission while a command is pending. Save and delete invalidate ownership across homes before the slot change, including conservative invalidation if a subsequent write fails.
- Fresh non-API reads including unknown clear both flags. Activation and owned logout require a successful durable preflight. Invalid or failed storage is distrusted for that storage instance. No secret read or login fallback is added to the ChatGPT route.

## Focused verification after restart

All final commands exited 0, run sequentially.

- PASS · 1 suite, 29 tests, 0 snapshots — `npx jest --config libs/backend/codex-runtime/jest.config.ts --runInBand --coverage=false --runTestsByPath libs/backend/codex-runtime/src/lib/codex-account-probe.spec.ts`
- PASS · 0 diagnostics — `npx tsc --noEmit --project libs/backend/codex-runtime/tsconfig.lib.json`
- PASS · 0 diagnostics — `npx tsc --noEmit --project libs/backend/codex-runtime/tsconfig.spec.json`
- PASS · 4 suites, 43 tests, 0 snapshots — `npx jest --config libs/backend/auth-providers/jest.config.ts --runInBand --coverage=false --runTestsByPath libs/backend/auth-providers/src/lib/providers/codex/codex-home-auth.service.spec.ts libs/backend/auth-providers/src/lib/providers/codex/codex-activation-state.spec.ts libs/backend/auth-providers/src/lib/providers/register-providers.spec.ts libs/backend/auth-providers/src/lib/providers/codex/codex-auth.service.spec.ts`
- PASS · 0 diagnostics — `npx tsc --noEmit --project libs/backend/auth-providers/tsconfig.lib.json`
- PASS · 0 diagnostics — `npx tsc --noEmit --project libs/backend/auth-providers/tsconfig.spec.json`
- PASS · 0 errors, 0 warnings — `npx eslint libs/backend/codex-runtime/src/lib/codex-account-probe.ts libs/backend/codex-runtime/src/lib/codex-account-probe.spec.ts libs/backend/auth-providers/src/lib/providers/codex/codex-home-auth.service.ts libs/backend/auth-providers/src/lib/providers/codex/codex-home-auth.service.spec.ts libs/backend/auth-providers/src/lib/providers/codex/codex-activation-state.ts libs/backend/auth-providers/src/lib/providers/codex/codex-activation-state.spec.ts libs/backend/auth-providers/src/lib/providers/register-providers.ts libs/backend/auth-providers/src/lib/providers/register-providers.spec.ts libs/backend/auth-providers/src/lib/providers/codex/codex-auth.service.spec.ts`

Both Jest invocations emitted the Node ES module loading warning for jest.config.ts, then ran successfully. An earlier run caught a fixture changing payer before the login callback. The fixture now changes payer inside the callback and a separate test verifies refusal before it. The strict index-signature issue raised by the coordinator and two test lint warnings were corrected before the final checks.

## Other constructors and follow-up

- Outside auth-providers and codex-runtime, the only direct constructors found in libs and apps are test fixtures in `libs/backend/rpc-handlers/src/lib/chat/codex-host/codex-chat-native-contract.spec.ts:109` and `:145`. Both observe billing. No app constructor was found.
- Within auth-providers, one-argument fixtures remain in codex-auth.service.spec.ts:40,72 and codex-home-auth.service.spec.ts:11. Production registration uses the host factory.
- The two restarts use serialized state fixtures. Multi-window coverage uses two owners with the same global storage instance. Live Electron and separate CLI processes were not run. IStateStorage offers no cross-process transaction or reload guarantee. Hosts must supply current global state to enable owned actions. A same-kind external API account swap is not detectable from account/read.
- Later action and dispatch batches must use the above boundaries. No external handler, session, UI or CLI composition changes were made here. No open C2a decision.
