# Batch B1 report: shared types, settings key, store

State: B1 is done inside its write set. **The tree does not compile yet in `rpc-handlers`, `cli-engine` (through `rpc-handlers`) and `ptah-electron`.** The new profile id `custom-acp` causes 4 type errors in files of other batches. They are listed under "Work for other batches".

## Files

CREATED
- `libs/shared/src/lib/providers/custom-acp-agent.ts`, `custom-acp-agent.spec.ts`
- `libs/shared/src/lib/providers/custom-provider-id.ts`: `CUSTOM_PROVIDER_ID_PATTERN` moved here to prevent an import cycle. `provider-registry.ts` still exports it.
- `libs/backend/settings-core/src/repositories/custom-acp-agent-store.ts`, `custom-acp-agent-store.spec.ts`

MODIFIED
- `libs/shared/src/lib/providers/provider-registry.ts`, `providers/index.ts`
- `libs/shared/src/lib/types/provider-session-profile.types.ts`, `types/agent-process.types.ts`
- `libs/backend/platform-core/src/file-settings-keys.ts`, `file-settings-keys.spec.ts`
- `libs/backend/settings-core/src/index.ts`
- `libs/backend/cli-agent-runtime/src/lib/cli-agents/limits/plan-limit-owner-discovery.service.ts`

## Exports

From `@ptah-extension/shared`:

```ts
CUSTOM_ACP_ENTRIES_SETTING_KEY = 'provider.customAcp.entries'
CUSTOM_ACP_MAX_ARGS = 64; CUSTOM_ACP_MAX_ARG_LENGTH = 1024; CUSTOM_ACP_MAX_NAME_LENGTH = 64
CustomAcpAgentEntrySchema
type CustomAcpAgentEntry        // parsed, defaults filled
type CustomAcpAgentEntryInput   // defaults optional
type CustomAcpProviderId = `acp-${string}`
customAcpProviderId(id: string): CustomAcpProviderId
isCustomAcpProviderId(providerId: string): providerId is CustomAcpProviderId   // shape only
parseCustomAcpProviderId(providerId: string): string | undefined
customAcpSecretKey(id: string, name: string): string      // ptah.acpAgents.env.<id>.<NAME>
customAcpSecretKeyPrefix(id: string): string
isDeniedCustomAcpEnvName(name: string): boolean           // ignores case
isAllowedCustomAcpEnvName(name: string): boolean          // identifier and not denied
setCustomAcpAgentEntries(entries: readonly Pick<CustomAcpAgentEntry, 'id' | 'name'>[]): void  // only the store and specs call it
type AcpVendorId = CliType | 'custom-acp'
// 'custom-acp' is now in EXTERNAL_PROVIDER_SESSION_PROFILE_IDS and PROVIDER_SESSION_PROFILE_IDS
// ProviderSessionProviderId now includes CustomAcpProviderId
```

From `@ptah-extension/settings-core`:

```ts
class CustomAcpAgentStore {
  constructor(store: ISettingsStore, secrets: ISecretStorage, logger?: CustomAcpAgentStoreLogger)
  load(): readonly CustomAcpAgentEntry[]            // call once at app start; publishes to the registry
  list(): readonly CustomAcpAgentEntry[]
  get(id: string): CustomAcpAgentEntry | undefined  // agent id, not provider id
  save(input: CustomAcpAgentEntryInput): Promise<CustomAcpAgentEntry>   // create or replace
  remove(id: string): Promise<boolean>              // also deletes the secrets
  onChange(listener: (entries: readonly CustomAcpAgentEntry[]) => void): IDisposable
  setSecretEnv(id: string, name: string, value: string): Promise<void>  // save the entry first
  getSecretEnv(id: string): Promise<Record<string, string>>             // launch only
  secretEnvState(id: string): Record<string, CustomAcpSecretState>      // synchronous
  removeSecrets(id: string): Promise<void>
}
class CustomAcpAgentStoreError extends Error { readonly reason: CustomAcpAgentStoreErrorReason }
type CustomAcpAgentStoreErrorReason = 'invalid-entry' | 'id-in-use' | 'not-found' | 'invalid-secret' | 'no-secure-storage' | 'secret-storage-failed'
type CustomAcpSecretState = 'set' | 'missing'
interface CustomAcpAgentStoreLogger { warn(message: string, ...args: unknown[]): void }
```

Behaviour that callers need to know:
- `getSecretEnv` leaves out a missing or unprotected value. Before a launch, check `secretEnvState` and refuse with `unavailable` when a name is `missing`.
- `onChange` fires for writes through the store and for secret changes made through the store. It does not fire for an edit of the settings file by hand. The custom provider store has no change event for that either.
- `remove` and `removeSecrets` delete by key prefix when the storage supports it.
- `save` deletes the stored value of a name that is no longer in `secretEnvNames`.

## Registry (item 4)

Done:
- `getAnthropicProvider('acp-<id>')` resolves to a row with the same shape as the Antigravity and Kimi rows: empty `baseUrl`, no proxy, no key, `authType: 'oauth'`, `providerSession: 'custom-acp'`. The cache holds only the id and name.
- `getProviderSessionProfile` answers `custom-acp`, so `providerRuntimeFor` answers `provider-session`, and the Claude SDK lane lookup refuses the agent.
- An `acp-<id>` that is not in the cache (a deleted agent, or the renderer) also answers `custom-acp`. Its chat can thus never fall back to the Claude SDK.
- Each agent is its own plan-limit owner. No CLI sign-in is offered. The background role matrix has no cell for it.

Not done, on purpose:
- `isCustom` is not set, because it means "a custom Anthropic provider with edit and delete through `provider.custom.entries`".
- Agents are not in `getAllAnthropicProviders()`. Its callers scan API keys, base URLs and SDK lanes. P2 must list the agents from the store.
- `PROVIDER_SESSION_PROVIDER_IDS` stays built-in only. Code that tests this tuple directly does not know custom agents.

Id conflict: a user can already have a custom provider with an id such as `acp-foo`.
- That provider keeps working in the host, and `save` refuses an agent `foo` (`id-in-use`).
- If a custom provider with that id is added after the agent, the agent wins.
- A process that does not load the custom providers, such as the renderer, reads such a provider as a custom agent.

## Assumptions

- **A1: `CliType` was not changed.** A `custom-acp` member would break `Record<CliType, ...>` tables in `lane-mcp-token-rule.ts` and in three renderer files (`cli-permission-notes.ts`, `task-agent-discovery.service.ts`, `agent-marks.ts`). The renderer files are outside this batch. I added `AcpVendorId` instead. `vendor: 'custom-acp'` is valid only after the acp-runtime batch changes one line (see below).
- **Profile id tuple: changed.** `RuntimeHostCapabilities.providerSessions` is `readonly ProviderSessionProfileId[]`, so the member is necessary. It is in the external tuple, because the agent is a spawned process and the pid ledger uses that type.
- **Exhaustive switches.** One switch in `cli-agent-runtime` was affected (`providerSessionOwner`). A custom agent now takes the existing `provider-unsupported` path with its own owner.
- **A2: already covered.** The real keys are `provider.thirdParty.acp-<id>.selectedModel` and `.reasoningEffort`, and `PROVIDER_AUTH_MODEL_PATTERN` routes them to the file store. I added two spec rows. The form `provider.acp-<id>.selectedModel` from the plan is not routed. I found no code that writes it, so I added no pattern.

## Work for other batches

1. `libs/backend/acp-runtime/src/lib/acp-vendor-profile.ts:222`: change `vendor: CliType` to `vendor: AcpVendorId`. From reading the uses, the other code only compares or logs `vendor`, or passes it to a `string` parameter. I did not compile this change.
2. `libs/backend/rpc-handlers/src/lib/chat/provider-session-host/provider-session-open-request.ts:420` (TS2345): `getDetection(profile)` must not run for `custom-acp`. The path comes from the entry.
3. `libs/backend/rpc-handlers/src/lib/handlers/provider-rpc.handlers.ts:442` (TS2345): add `|| profile === 'custom-acp'` to the `continue` on line 440. The loop has built-in ids only, so behaviour does not change. **This file is not in the plan's P1 list.**
4. `apps/ptah-electron/src/di/provider-session-composition.ts:394` (TS2345): `authLane` needs a path for `custom-acp` without `getAdapter`.
5. `apps/ptah-electron/src/di/provider-session-orphan-sweep.ts:63` (TS2741): `PROFILE_BINARIES` needs a decision. The image name is different for each agent, so one constant is wrong. `ProviderSessionPidEntry` has no image field. **This file is not in the plan's P1 list.**
6. `libs/backend/agent-sdk/src/lib/provider-session/provider-session-error-mapping.ts`: `isReservedProviderSessionId` tests the built-in tuple, so a sign-in error of a custom agent does not name its provider. This gives no type error.
7. Registration: no DI token exists for the store. It needs a `SETTINGS_TOKENS` entry, a registration in `platform-electron`, and a `load()` at start next to `loadCustomProviders` (`bootstrap.ts`).

## Verification

Focused commands through `scripts/verify.mjs --exec --light`. Logs: `.ptah/tmp/p1-b1-*.log`.

| Check | Result |
| --- | --- |
| tsc lib and spec: shared, platform-core, settings-core, cli-agent-runtime | 8 of 8 pass |
| jest shared (6 files) | 167 passed |
| jest platform-core, `file-settings-keys.spec.ts` | 167 passed |
| jest settings-core (3 files) | 108 passed |
| jest cli-agent-runtime, `plan-limit-owner-discovery` | 73 passed |
| eslint on 13 changed files | pass, but Nx skipped the module-boundary rule (no cached project graph) |
| degradation audit | 0 unsuppressed sites |
| tsc downstream: acp-runtime, agent-sdk, auth-providers, platform-cli, frontend core, frontend chat | pass |
| tsc downstream: rpc-handlers, cli-engine, ptah-electron | **fail**, only with the 4 errors above |

Other batches edited `agent-sdk` and `rpc-handlers` during the downstream checks, so run those again at the end.

New tests cover the schema limits, the denylist, ids and keys, registry lookups with a deleted agent and id conflicts, kept malformed entries, logs and errors without values, concurrent saves, `onChange`, and the refusal of unprotected storage.

## Decisions

All are reversible before release.

- `AcpVendorId` instead of a wider `CliType` (see A1).
- Lookup fails closed for an unknown `acp-<id>` (see Registry).
- `command` refuses a relative path with a separator, and `command`, `args` and `env` values refuse a null character.
- The denylist ignores case, because Windows does.
- Log lines and errors name only the top-level field, because a user can type a secret as a variable name.
- `remove` deletes the secrets first, then the entry, so a failed step can be tried again.
