# Gemini phase review — TASK_2026_2443_4054 (GitHub #1732)

Reviewer: independent read of `f376e8796d..HEAD` (Gemini commits `9cbb21f1c4` through `6d30ceac6a`). Source inspection only. No tests, lint, or typecheck were run. No source file was edited.

Skills: `ui-ux-designer` and `angular-frontend-patterns` are both present under `.claude/skills/`. This pass used them only as review checks (loading and error states, signal-derived view state). No design or component skill was missing.

## Findings

### 1. major — `gemini-api` model listing uses the agy CLI catalog and sign-in, and drops the saved key

Files:

- `libs/shared/src/lib/providers/claude-connection-ids.ts:13` (`'gemini-api': 'antigravity-cli'`)
- `libs/backend/auth-providers/src/lib/provider-models.service.ts:191-195`, `341-348`, `551-558`, `569-576`
- `libs/backend/auth-providers/src/lib/provider-models.service.spec.ts:1318-1329`
- `libs/backend/rpc-handlers/src/lib/handlers/provider-rpc.handlers.ts:422-461`, `726-730`

Failure: a user with a saved Gemini API key and no agy sign-in asks for models on `gemini-api`. `fetchModels` maps that id onto the Antigravity CLI catalogue and calls `fetchSharedCatalog`, which always fetches with `apiKey: null`. If the CLI fetcher is already registered, a later `gemini-api` fetcher is ignored. The registered fetcher is `agy models` plus `ensureTokensFresh`. An empty CLI list with sign-in `false` becomes `not-signed-in`. `provider:listModels` also forces `apiKey` to `undefined` for every native API id. The spec asserts this: the `gemini-api` fetcher is not called, and the Antigravity one is called with no arguments.

The shared catalogue is intentional. Classifying that shared CLI probe as "not signed in" for the API card is not. The key never authenticates the list, so the key-only user cannot get a live model list.

Fix: keep one shared catalogue cache, but do not treat agy sign-in failure as the `gemini-api` result. When the CLI is signed out, list from a key-backed official source or return a key-specific reason (`no-live-source` / saved catalogue), and stop discarding a `gemini-api` fetcher that was registered for that case.

### 2. major — G2c SDK refusal is implemented and not asserted for `gemini-api`

Files:

- `libs/backend/agent-sdk/src/lib/errors/auth-required.error.ts:46-62` (`assertNotProviderSession`, `assertSdkAuthProvider`)
- `libs/backend/agent-sdk/src/lib/errors/auth-required.error.spec.ts:18-71`
- `libs/backend/agent-sdk/src/lib/helpers/sdk-query-options-builder.ts:1491-1493`
- `libs/backend/agent-sdk/src/lib/helpers/sdk-query-runner.service.ts:182`, `528`, `781`
- `libs/backend/agent-sdk/src/lib/sdk-agent-adapter.ts:173-177`

Failure: `assertSdkAuthProvider` refuses every provider-session id, including `gemini-api`, before a Claude SDK env is built. `auth-required.error.spec.ts` only asserts the Codex native-runtime detector. No spec under `sdk-query-options-builder`, `sdk-query-runner.service`, or `sdk-agent-adapter` mentions `gemini-api`. Removing `gemini-api` from `PROVIDER_SESSION_PROVIDER_IDS` would let an internal SDK query proceed, and CI would stay green.

Fix: add a refusal test that calls `assertSdkAuthProvider('gemini-api')` and one `build` / `runOneShot` path, and assert the provider-session message. Keep the existing Codex cases.

### 3. minor — `ApiKeyMethods` builds a second key access when the host binding is missing

Files:

- `libs/backend/rpc-handlers/src/lib/handlers/auth/api-key-methods.ts:77-80`
- `libs/backend/rpc-handlers/src/lib/handlers/auth-rpc.handlers.ts:177-178`, `247-260`
- `libs/backend/auth-providers/src/lib/auth/native-api-key-access.ts:34-37`, `115-136`

Failure: `nativeApiKeyAccess` is optional. If it is omitted, `ApiKeyMethods` constructs its own `NativeApiKeyAccess` on the same secret store. Revisions and `onRevisionChange` live on the instance. Electron registers one singleton and injects it, so the desktop host shares launch and RPC when boot order is intact. A host or harness that resolves `AuthRpcHandlers` without that token still saves and deletes the key, while warm-session retirement and `forLaunch` watch the other instance. The unit harness always passes an instance, so it does not catch the split.

Fix: require the injected singleton. Do not construct a fallback.

### 4. minor — Settings API usage hides a failed `planAccounts()` read

Files:

- `libs/frontend/core/src/lib/services/providers-settings-state.service.ts:339-341`
- `libs/frontend/core/src/lib/services/plan-limits.store.ts:468-472`
- `libs/frontend/chat/src/lib/settings/providers/providers-settings.component.ts:619`, `1246-1247`

Failure: `planAccounts()` is `accountsFor(activeProviderId())` with no status. A failed first load stores an empty owner list and sets `loadError`. The template renders the section only when `apiUsage().length` is non-zero, and it never reads `loadError`. The first failure looks like "this connection has no usage section". A later failure keeps the previous rows and shows no error.

Fix: bind the section to `loadError` (and the empty placeholder): show the section with the same unavailable copy and the existing Retry action when the read failed.

### 5. minor — Settings usage rules already diverge from dashboard `apiKeyUsageOnly`

Files:

- `libs/frontend/chat/src/lib/settings/providers/providers-settings.component.ts:159-207`
- `libs/frontend/dashboard/src/lib/components/plan-limits/provider-limit-card.view-model.ts:375-423`

Failure: both read the plan-limits snapshot, so this is not a second ledger. The predicates differ. The dashboard treats cumulative events as recorded and can anchor "no spend" to `cumulative.startAt`. Settings ignores cumulative, uses only `periods`, and says "No spend recorded yet." A snapshot with cumulative events and empty or null periods shows spend on the dashboard card and "unavailable" or "no spend" in Settings.

Fix: one shared mapper, called by both surfaces. Settings can keep its own title chrome.

## Specific checks

1. **G2c guard tests assert the refusal, not only the happy path.** No. The production guard refuses `gemini-api`. The specs do not. See finding 2. `keyOwnerMatches` correctly limits shared invalidation to the two Claude connection ids (`sdk-agent-adapter.ts:173-177`); that Gemini case is also untested.

2. **`ApiKeyMethods` harness fallback can mask a missing binding.** Yes, for any constructor that omits `nativeApiKeyAccess`. Electron's registered singleton is the real binding when injection runs. See finding 3.

3. **Listing guards and `gemini-api` models with a key and no agy sign-in.** The list does not use the key. It uses the agy CLI catalog and sign-in check, then reports `not-signed-in`. See finding 1. `provider:listModels` does refuse to read a generic key slot for native ids (`provider-rpc.handlers.ts:726-730`), which is the right guard and the wrong discovery source.

4. **`ptah.agent` help text documents `nativeConnectionId`.** Partially. The MCP tool schema does: `tool-description.builder.ts:837-839` ("cli antigravity only: antigravity-cli … or gemini-api"). `SpawnAgentRequest` documents the default in a comment (`agent-process.types.ts:600-601`). The `ptah.agent` execute_code namespace (`agent-namespace.builder.ts`) has no help string for the field; the only mention is an internal comment at line 392. A lane that sees only the namespace object is not told the field exists. Default when omitted is `antigravity-cli` (`agent-lane-resume.service.ts:49`), which is the CLI credential, not the key.

5. **Spawn limit gate uses the `gemini-api` owner, not the agy owner.** Yes. `ownerForLane` returns `geminiLaunchOwner` only when `nativeConnectionId === 'gemini-api'` (`lane-owner.resolver.ts:45-49`, `145-148`). A missing or non-credential launch owner becomes `no-owner`. `readLane` returns that owner and does not call `getOwnerSnapshot` (`lane-limit-lookup.service.ts:242-246`; spec at `lane-limit-lookup.service.spec.ts:103-115`). API keys have no plan window, which matches "usage only". The gate does not apply the agy quota.

6. **Wizard `connectedProviderIds` still uses route status for `gemini-api` (D-56).** Acceptable. `geminiStatus` is key state plus this id's own check (`effective-route-method.ts:29-39`, `227-235`). It does not copy `antigravity.authenticated`. Agy sign-in does not mark `gemini-api` connected. A saved key with no verified check stays `authentication-deferred`, and `connectedProviderIds` keeps only `connected` or `active` (`providers-settings.component.ts:1105-1123`), so the wizard still offers that card. That under-reports a configured key. It does not cross the credentials.

7. **Settings usage mapping duplicates `apiKeyUsageOnly` (D-59).** Yes, and the copies already disagree. See finding 5. Not a double charge.

8. **`planAccounts()` has no load/error state (D-59).** Yes, and it is user-visible. See finding 4.

## Areas with nothing to report

Credential cross-use on run, retry, restore, background, lane, and curator:

- Background `gemini-api` with no key throws `signed-out` and does not start the CLI session (`provider-session-background-runner.ts:361-371`, `458-461`). `antigravity-cli` uses `credentialKind: 'cli-sign-in'` and no key env.
- ACP `authenticate` for an API session accepts only advertised `gemini-api-key` and refuses a missing key (`acp-session-runtime.ts:1180-1183`). The profile selects `oauth-personal` only when `credentialKind` is not `api-key`, and a CLI spawn removes `GEMINI_API_KEY` (`antigravity-acp-profile.ts:310-328`, `352`).
- A pinned curator auth failure whose fallback is the native sibling rethrows the original pin (`sdk-internal-query.curator-llm.ts:278-279`). Unrelated fallbacks remain.
- Resume keeps the original `nativeConnectionId` and rejects a change (`agent-lane-resume.service.ts:40-49`).
- SDK env resolution returns an empty env for every provider-session id (`provider-env-resolver.ts:260-265`).
- Chat execution refuses `gemini-api` unless the key status is `saved` (`workspace-provider-profile-resolver.ts:399-407`).

Billing:

- `antigravity-cli` and `openai-codex` are forced to `subscription`. `gemini-api` is `billingBasis` or `unknown` (`provider-session-usage-ledger.ts:70-72`).
- A priced contribution stores `ownerKey` only for `gemini-api` plus a `gemini-api#credential:` owner (`provider-session-usage-capture.ts:82-83`).
- Settings and the dashboard both read the plan-limits snapshot. No second writer that adds the same turn to the CLI owner and the key owner showed up on these paths.

Key material:

- Launch logs and background stderr paths redact or omit the key (`acp-session-runtime.ts:473-487`; background runner drops the store error at `361-366`).
- Specs added for this phase use `SENTINEL` values and assert those strings stay out of logs and RPC results (for example `llm-rpc-app.handlers.spec.ts:797-823` and `provider-models.service.spec.ts:1344-1361`).
- `NativeApiKeyAccess.status` can return a 4-character suffix hint (`native-api-key-access.ts:72-74`). That is a masked suffix in an RPC result, not the raw key. No raw key or key prefix was found in the launch, error, or log paths above.

D-14: no settings rewrite of old CLI selections was found on this pass. The sibling hint is display-only (`providers-settings.component.ts:1286-1302`).
