# L9b headless and chat

Partial. All four edited suites passed. API chat blocks launches with unresolved inherited MCP servers. Completing D43 and durable resume needs changes outside this write set. The parent received the runtime blocker.

## Files changed

- libs/backend/cli-engine/src/lib/codex-lane-runtime-composition.ts
- libs/backend/cli-engine/src/lib/codex-lane-runtime-composition.spec.ts
- libs/backend/agent-sdk/src/lib/codex-app-server/codex-chat-adapter.ts
- libs/backend/agent-sdk/src/lib/codex-app-server/codex-chat-adapter.spec.ts
- libs/backend/rpc-handlers/src/lib/chat/codex-host/codex-chat-host-ports.ts
- libs/backend/rpc-handlers/src/lib/chat/codex-host/codex-chat-host-ports.spec.ts
- libs/backend/rpc-handlers/src/lib/chat/codex-host/codex-chat-host-ports.resume-permission.spec.ts
- .ptah/specs/TASK_2026_2479_bef6/lane-reports/L9b-report.md

## Headless composition

The subscription factory uses create() for openai-codex and the API factory uses createApi() for codex-api. Each binds its own profile, launch and catalog before probes or credential resolution. Subscription refuses a legacy API-key login with ChatGPT guidance and does not fetch the Ptah key.

The API source requires registered host-local TOKENS.AUTH_SECRETS_SERVICE and resolves NativeApiKeyAccess lazily. Only locally issued credential handles can pass the launch guard. Primary and fallback paths forward CodexOpenOptions and check current credentials. Missing storage, unreadable or missing keys and forged launch credentials fail closed. There is no home, ambient environment or remote-request key fallback. API catalog checks MCP discovery and refuses an inherited ptah entry because the lane builder excludes that name from suppression.

## L9a integration contract

- Supply nativeKeys with revision, forCodexApiLaunch and isLaunchCredentialCurrent, and selectionSnapshot with selectForOpen. Both dependencies are required for API chat. Supply codexOwner with ownerForCodexApiHome and codexApiSpendOwnerKey for attribution.
- Keep apiLaunch with selection and apiCredential separate from the profile. Preserve the profile's admitChatDispatch callback and disabledUserMcpServers. The callback binds current key access to the selected home and provider. The adapter passes selection and options through runtime.open(profile, resume, secrets, selection, { apiCredential, preserveTurnSettings }). Keep handles local to the host.
- API billing requires the verified provider, matching home and env-key transport. Skip subscription account checks and subscription usage references on this path. The host uses the cli-agent-runtime export readCodexUserMcpServerNames for MCP discovery.
- Resume checks the stored provider and transport before spawn. Chat identity has no separate CLI field, so the host derives the original CLI from the stored provider for native-session-restore. Both the host and adapter refuse contradictory or legacy identities without replay and return “This thread was created under a different Codex provider or legacy login. Start a new thread to continue.”

## Remaining integration work

1. D43 requires a shared runtime change. In libs/backend/codex-runtime/src/lib/codex-mcp-config.ts, buildCodexThreadConfig rejects lane settings on chat and only serializes explicit MCP overrides. A fake-child wire check showed that a top-level disabledUserMcpServers list alone does not disable inherited servers. API chat therefore refuses incomplete discovery or any inherited name without a full HTTP override before key access. This blocks chat even for some inherited HTTP servers. Ptah's authenticated HTTP override remains available. Subscription chat is unchanged.
   Add buildCodexDisabledMcpServerEntries for chat as dotted mcp_servers.<name> overrides before explicit HTTP tables. Then allow nonempty lists in prepareApiChat, CodexChatAdapter.prepareProfile and the Electron codex-runtime-composition guard. Verify on serialized thread start and resume frames that inherited stdio is disabled and Ptah remains enabled.
2. The agent-sdk wiring codex-thread-identity-store.ts conversion and persistence and session-metadata-store.ts parseCodexThreadRecord need to preserve apiTransport. Otherwise valid API resumes may be rejected after restart. In-memory identities were tested.
3. The chat-session.service.ts codexFailure mapping currently generalizes identity-mismatch. Propagate the fixed refusal through this mapping to show it in the UI.
4. Update the out-of-scope codex-chat-native-contract.spec.ts fixture near lines 486 and 548. It replaces the host profile with an API provider ID and static billing mode without the new launch, admission and isolation contract. Include the verified launch selection, credential handle, admission callback, disabled list and env-key identity. Check the billing expectation against the verified context.

## Focused verification

Checks ran serially through the workspace verification lock. Jest used --runInBand --coverage=false --runTestsByPath and the project configs.

| Check | Result |
| --- | --- |
| cli-engine composition, jest.config.cjs | 18/18 passed |
| agent-sdk chat adapter, jest.config.ts | 151/151 passed |
| rpc-handlers, jest.config.ts | 141/142 passed across three suites. Both edited suites passed. |
| tsc --noEmit --project for each of the three tsconfig.spec.json files | All passed. No L9a or L10 errors. |
| ESLint on seven files | 0 errors, 2 max-lines warnings in adapter and host ports. Nx module-boundary rule skipped for missing cached project graph. |

310/311 tests passed. The brief named two RPC specs and requested three. I chose the neighboring codex-chat-native-contract.spec.ts as the third. Its Luna token pricing case at line 722 failed during API admission with the legacy fixture described above. Ptah diagnostics exceeded its memory limit. The focused TypeScript checks completed.

Coverage includes absent storage, missing and unreadable keys, saved-key admission, legacy login, concurrent provider catalogs, fallback options, rejected forged credentials, resume refusal in both directions, API-only MCP isolation and synthetic key checks on error, logging and RPC surfaces. No live key store, real Codex binary, running app, remote transport, Electron UI or durable restart was exercised.
