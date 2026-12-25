# Batch 1A · Admission

The provider-session admission path recognizes `ptah-pi` / `pi` and displays Pi. Electron omits Pi without a supplied, enabled runtime. A direct open in that state fails closed. Existing ACP profiles still use their transport and credential paths.

## Outstanding integration blocker

The normal RPC entry point in `libs/backend/rpc-handlers/src/lib/chat/session/chat-session.service.ts` checks the MCP listener and calls registration during `startSession` before provider-session launch. It also forwards caller MCP overrides. Admission bypasses MCP inside the provider-session host, but cannot guarantee a listener-independent open through that upstream entry point. Changing that control flow is nonmechanical and outside the authorized write set. Reported to the parent for ownership. The stopped-listener tests cover host admission, not this upstream service.

## Interface for batches 1B–1E

Import `PiChatRuntimePort`, `PiProviderSessionOpenRequest`, `PiSourceSelection`, `AcpProviderSessionOpenRequest` and the discriminated `ProviderSessionOpenRequest` from `@ptah-extension/provider-session-contracts`. Supply `piRuntime?: PiChatRuntimePort` to `bindElectronProviderSessionChat`.

```ts
interface PiChatRuntimePort {
  generation(): number | undefined;
  selection(input: {
    runId: string;
    workspacePath: string;
    model?: string;
    nativeSessionId?: string;
  }): { model: string; source: PiSourceSelection } | undefined;
  open(request: PiProviderSessionOpenRequest, signal?: AbortSignal): Promise<ProviderSession>;
  dispose(): Promise<void>;
}
```

A disabled runtime returns undefined from generation. Each enable supplies a fresh generation. Selection resolves the validated host binding for the session, including its saved source on resume. The snapshot contains sourceId (unsloth-local or anthropic), connectionId, keyRevision and consentRevision. It contains no secret. The request supplies model, source, coding/apps/disabled toolProfile, chat consumer, runId, policy and approval sink, with optional instructions, attach and promptTimeoutMs. The pool checks the generation and selection before reuse. Shared exports include `EXTERNAL_PROVIDER_SESSION_PROFILE_IDS`, `ExternalProviderSessionProfileId`, `PROVIDER_SESSION_PROFILE_IDS`, `ProviderSessionProfileId` and `hasConsistentPiSessionPair`.

## Changed files

- `apps/ptah-electron/src/di/native-chat-core-composition.ts` — Expose current chat capabilities through native composition.
- `apps/ptah-electron/src/di/provider-session-composition.spec.ts` — Verify optional Pi composition and forbidden dependency calls.
- `apps/ptah-electron/src/di/provider-session-composition.ts` — Inject the optional runtime and gate chat capability by generation.
- `apps/ptah-electron/src/di/provider-session-orphan-sweep.spec.ts` — Exercise external-only orphan matching.
- `apps/ptah-electron/src/di/provider-session-orphan-sweep.ts` — Restrict orphan cleanup to identified external agents.
- `apps/ptah-electron/src/di/provider-session-pid-ledger-store.ts` — Read and write external provider PID entries.
- `libs/backend/acp-runtime/src/lib/acp-provider-session-runtime.ts` — Guard ACP command construction against Pi requests.
- `libs/backend/auth-providers/src/lib/auth/provider-session-execution.spec.ts` — Verify Pi identity and execution resolution.
- `libs/backend/auth-providers/src/lib/auth/provider-session-execution.ts` — Resolve Pi without a CLI model catalog.
- `libs/backend/cli-agent-runtime/src/lib/cli-agents/limits/plan-limit-owner-discovery.service.ts` — Resolve limits using the Pi source binding.
- `libs/backend/provider-session-contracts/src/index.ts` — Export the request variants and Pi port.
- `libs/backend/provider-session-contracts/src/lib/provider-session.types.ts` — Define the discriminated union and nonsecret runtime boundary.
- `libs/backend/rpc-handlers/src/lib/chat/provider-session-host/provider-session-chat-host-ports.spec.ts` — Test Pi routing across chat host ports.
- `libs/backend/rpc-handlers/src/lib/chat/provider-session-host/provider-session-chat-host-ports.ts` — Forward chat host admission data.
- `libs/backend/rpc-handlers/src/lib/chat/provider-session-host/provider-session-chat-options.ts` — Classify option keys without evaluating unrelated getters.
- `libs/backend/rpc-handlers/src/lib/chat/provider-session-host/provider-session-open-request.spec.ts` — Exercise request construction and reuse keys.
- `libs/backend/rpc-handlers/src/lib/chat/provider-session-host/provider-session-open-request.ts` — Build Pi opens from checked source, policy and session data.
- `libs/backend/rpc-handlers/src/lib/chat/provider-session-host/provider-session-pid-ledger.ts` — Exclude Pi from external process ownership.
- `libs/backend/rpc-handlers/src/lib/chat/provider-session-host/provider-session-pool.spec.ts` — Verify isolated opens, parallel acquisition, resume and disable.
- `libs/backend/rpc-handlers/src/lib/chat/provider-session-host/provider-session-pool.ts` — Dispatch by profile before ACP setup and enforce generation on completion.
- `libs/backend/rpc-handlers/src/lib/chat/provider-session-host/provider-session-start-options.spec.ts` — Exercise Pi policy and MCP-independent preparation.
- `libs/backend/rpc-handlers/src/lib/chat/provider-session-host/provider-session-start-options.ts` — Resolve Pi tool policy and instructions before MCP preparation.
- `libs/backend/rpc-handlers/src/lib/services/plan-limits-snapshot.service.ts` — Represent source-bound limits or unsupported state.
- `libs/shared/src/lib/providers/provider-registry.ts` — Register ptah-pi with display name Pi.
- `libs/shared/src/lib/types/provider-session-profile.types.ts` — Separate external profile membership from all profiles.
- `libs/shared/src/lib/types/session-runtime.schemas.ts` — Validate persisted Pi provider/profile pairs.
- `libs/shared/src/lib/types/session-runtime.types.ts` — Expose the shared pair predicate and runtime identity.
- `libs/backend/provider-session-contracts/src/lib/pi-open-request.spec.ts` — Check prohibited Pi fields and valid ACP literals at compile time.
- `libs/backend/acp-runtime/src/lib/acp-provider-session-runtime.spec.ts` — Narrow the existing ACP-only request fixture.

## Scope and deviations

Three mechanical dependencies extended the listed files. The shared provider registry owns membership and display names. The chat option classifier had to avoid invoking MCP getters during option discrimination. The existing ACP runtime spec had to use the ACP request variant in its spread helper after the union changed. The optional port leaves real model-source, credential storage, consent, worker lifetime and runtime implementation to later batches. No live runtime or credential was used. OS-level behavior, end-to-end acceptance criteria 5–7 and 10, and the upstream RPC bypass remain unverified.

## Focused checks

- `npx jest --config libs/backend/provider-session-contracts/jest.config.ts --runInBand --coverage=false --runTestsByPath libs/backend/provider-session-contracts/src/lib/pi-open-request.spec.ts` — Passed, 1 suite.
- `npx jest --config libs/backend/rpc-handlers/jest.config.ts --runInBand --coverage=false --runTestsByPath libs/backend/rpc-handlers/src/lib/chat/provider-session-host/provider-session-pool.spec.ts libs/backend/rpc-handlers/src/lib/chat/provider-session-host/provider-session-pool.fake-acp.spec.ts libs/backend/rpc-handlers/src/lib/chat/provider-session-host/provider-session-open-request.spec.ts libs/backend/rpc-handlers/src/lib/chat/provider-session-host/provider-session-chat-host-ports.spec.ts libs/backend/rpc-handlers/src/lib/chat/provider-session-host/provider-session-start-options.spec.ts` — Passed, 113 tests in 5 suites. Initial attempt failed during TypeScript compilation.
- `npx jest --config libs/backend/auth-providers/jest.config.ts --runInBand --coverage=false --runTestsByPath libs/backend/auth-providers/src/lib/auth/provider-session-execution.spec.ts` — Passed, 12 tests. Earlier attempts found schema narrowing and a schema import error.
- `npx jest --config apps/ptah-electron/jest.config.ts --runInBand --coverage=false --runTestsByPath apps/ptah-electron/src/di/provider-session-composition.spec.ts apps/ptah-electron/src/di/provider-session-orphan-sweep.spec.ts` — Passed, 62 tests in 2 suites. Initial runs failed during schema compilation and on an incorrectly typed spawner mock. Both were corrected.
- `npx tsc --noEmit --project libs/backend/rpc-handlers/tsconfig.spec.json` — Passed after correcting request narrowing and a resolver test double.
- `npx tsc --noEmit --project apps/ptah-electron/tsconfig.spec.json` — Passed, including the final Electron binding test.
- `npx tsc --noEmit --project libs/backend/cli-engine/tsconfig.lib.json` — Passed.
- `npx tsc --noEmit --project libs/backend/platform-cli/tsconfig.lib.json` — Passed.
- `npx tsc --noEmit --project libs/backend/provider-session-contracts/tsconfig.spec.json` — Passed with the negative compile fixtures enabled.
- `npx eslint apps/ptah-electron/src/di/native-chat-core-composition.ts apps/ptah-electron/src/di/provider-session-composition.spec.ts apps/ptah-electron/src/di/provider-session-composition.ts apps/ptah-electron/src/di/provider-session-orphan-sweep.spec.ts apps/ptah-electron/src/di/provider-session-orphan-sweep.ts apps/ptah-electron/src/di/provider-session-pid-ledger-store.ts libs/backend/acp-runtime/src/lib/acp-provider-session-runtime.ts libs/backend/auth-providers/src/lib/auth/provider-session-execution.spec.ts libs/backend/auth-providers/src/lib/auth/provider-session-execution.ts libs/backend/cli-agent-runtime/src/lib/cli-agents/limits/plan-limit-owner-discovery.service.ts libs/backend/provider-session-contracts/src/index.ts libs/backend/provider-session-contracts/src/lib/provider-session.types.ts libs/backend/rpc-handlers/src/lib/chat/provider-session-host/provider-session-chat-host-ports.spec.ts libs/backend/rpc-handlers/src/lib/chat/provider-session-host/provider-session-chat-host-ports.ts libs/backend/rpc-handlers/src/lib/chat/provider-session-host/provider-session-chat-options.ts libs/backend/rpc-handlers/src/lib/chat/provider-session-host/provider-session-open-request.spec.ts libs/backend/rpc-handlers/src/lib/chat/provider-session-host/provider-session-open-request.ts libs/backend/rpc-handlers/src/lib/chat/provider-session-host/provider-session-pid-ledger.ts libs/backend/rpc-handlers/src/lib/chat/provider-session-host/provider-session-pool.spec.ts libs/backend/rpc-handlers/src/lib/chat/provider-session-host/provider-session-pool.ts libs/backend/rpc-handlers/src/lib/chat/provider-session-host/provider-session-start-options.spec.ts libs/backend/rpc-handlers/src/lib/chat/provider-session-host/provider-session-start-options.ts libs/backend/rpc-handlers/src/lib/services/plan-limits-snapshot.service.ts libs/shared/src/lib/providers/provider-registry.ts libs/shared/src/lib/types/provider-session-profile.types.ts libs/shared/src/lib/types/session-runtime.schemas.ts libs/shared/src/lib/types/session-runtime.types.ts libs/backend/provider-session-contracts/src/lib/pi-open-request.spec.ts libs/backend/acp-runtime/src/lib/acp-provider-session-runtime.spec.ts` — Exit 0 with two file-size warnings. Nx module-boundary checks skipped because the cached project graph was absent. Earlier run without the ACP runtime spec also exited 0.
- `npx tsc --noEmit --project libs/backend/acp-runtime/tsconfig.spec.json` — Passed after narrowing the ACP-only override fixture.
- `npx tsc --noEmit --project libs/backend/auth-providers/tsconfig.spec.json` — Passed.
- `npx jest --config libs/backend/acp-runtime/jest.config.ts --runInBand --coverage=false --runTestsByPath libs/backend/acp-runtime/src/lib/acp-provider-session-runtime.spec.ts` — Passed, 58 tests.
- `npx tsc --noEmit --project apps/ptah-electron/tsconfig.app.json` — Passed.
