# Smithery retirement: backend inventory (libs/backend/**)

Read-only inventory. Paths are relative to the worktree. `CAR` = `libs/backend/cli-agent-runtime/src/lib`,
`MD` = `CAR/mcp-directory`, `RH` = `libs/backend/rpc-handlers/src/lib`, `VLT` = `libs/backend/vscode-lm-tools/src/lib/code-execution`.
`ptah_get_dependents` was still building the graph throughout ("status: building"), so the dependents below come from a
grep for import paths and symbol names across `libs/` and `apps/`.

## Summary
- 7 Smithery source modules (+6 specs, about 2,980 lines) in `MD/` are Smithery-only. The only importers are `MD/index.ts`, `CAR/di/register.ts`,
  `RH/handlers/mcp-directory-rpc.handlers.ts` and `VLT/ptah-api-builder.service.ts` (via the `@ptah-extension/cli-agent-runtime` barrel).
- `platform-cli` and `cli-engine` have **no** Smithery references. They are affected only through `register.ts` (the MCP gateway DI factory). No app outside
  `apps/ptah-electron` imports a backend Smithery symbol. There is no VS Code extension app in `apps/` (ls: ptah-docs, ptah-electron, -e2e, webview, landing).
- Ten `mcpDirectory:*Smithery*` RPCs, plus Smithery branches in `search`/`getDetails`/`getPopular`/`listInstalled`.
- Sessions never write Smithery into CLI config files. Connectors reach sessions only through the MCP gateway behind the single `ptah` entry
  (`RH/chat/session/chat-session.service.ts:928-932`). Persisted state: `~/.ptah/smithery-installed.json`, encrypted provider-key slots
  `smithery.apiKey` and `smithery.config.<serverKey>`, and remote connections in the user's Smithery namespace that carry `metadata.managedBy='ptah'`.
- No generic "delete secrets by prefix" API exists: `IAuthSecretsService` has get/set/delete/hasProviderKey only
  (`libs/backend/vscode-core/src/services/auth-secrets.service.ts:82-109`), and `ISecretStorage` has no key enumeration.
- The shared types (`McpServerOrigin`, `McpRemovalKind`, `McpRegistrySourceKind`, `SmitheryInstalled*`) are outside this slice, but they must change in the
  same PR as the backend (see Order).

## Table A: files to DELETE
| Path | Purpose / exports | Dependents (all) |
|---|---|---|
| `MD/smithery-registry.source.ts` (+spec) | `SmitheryRegistrySource` (registry search/details/popular, `requiresApiKey=true` :93), `SmitheryLogger`, `SmitheryRegistrySourceOptions` | index.ts:13-17, register.ts:87, connection-resolver.ts, handlers.ts:86, `VLT/ptah-api-builder.service.ts:145,1067` |
| `MD/smithery-connection-resolver.ts` (+spec) | `SmitheryConnectionResolver` (builds the secret-bearing URL; `resolveNamespace` :61, `resolve` :72) | index.ts:18-22, register.ts:88, override-resolver.ts:32, handlers.ts:87 |
| `MD/smithery-connections.client.ts` (+spec) | `SmitheryConnectionsClient` (namespaces/connections CRUD :226-316), `buildPtahConnectionMetadata`, `isPtahManagedConnection`, `toSmitheryConnectionStatus`, `SMITHERY_PTAH_METADATA_MARKER='ptah'` :105 | index.ts:28-41, handlers.ts:91-93 |
| `MD/smithery-errors.ts` | `SmitheryKeyMissingError`, `SmitheryConfigInvalidError`, `SmitheryApiError` | index.ts:23-27, the Smithery modules, handlers.ts:88,92 |
| `MD/smithery-installed-manifest.ts` (+spec) | `SmitheryInstalledManifestStore` (manifest `~/.ptah/smithery-installed.json` :33-37), `createSmitheryConfigSecretStore` :80, `SMITHERY_CONFIG_SECRET_PREFIX` :43 | index.ts:54-62, register.ts:80-83,548,618, override-resolver.ts:33, handlers.ts:89-90 |
| `MD/smithery-override-resolver.ts` (+spec) | `SmitheryOverrideResolver` (session overrides for the gateway), `SMITHERY_NAMESPACE_OVERRIDE_KEY='smithery'` :47 | index.ts:63-70, register.ts:89,617 |
| `MD/smithery-wire.constants.ts` | `buildSmitheryUrl`, `buildSmitheryNamespaceUrl`, the `SMITHERY_*` hosts (`registry.smithery.ai`, `api.smithery.ai`, `mcp.smithery.run`, `server.smithery.ai`) | index.ts:42-53, connections.client, registry.source, connection-resolver, `MD/mcp-install.service.ts:95-98` |
| `libs/backend/settings-core/src/schema/smithery-schema.ts` | `SMITHERY_API_KEY_DEF` (settings key `smithery.apiKey`, safe key `mcpRegistry.providerB.apiKey`). Dead metadata: nothing reads it except the schema array | `settings-core/src/index.ts:41`, `schema/index.ts:14,35` |

## Table B: files to EDIT
| Path:lines | Change | Why |
|---|---|---|
| `MD/index.ts:13-70,127` | Drop every Smithery export block and the `SmitheryInstalledReader` type export | barrel for the deleted files |
| `MD/mcp-registry-source.interface.ts:5-6,19` | `McpRegistrySourceId = 'official'` (or keep the union open), fix the doc | the only other id was smithery |
| `MD/mcp-install.service.ts:50,88,95-98,115,120-132,143-144,487,746-774,1046-1062` | Remove `SmitheryInstalledReader`, the `options.smithery` field, `smitheryRows()`, `smitheryDisplayConfig`, the wire-constants import and `ORIGIN_LABELS.smithery` (needs the shared `McpServerOrigin` edit) | `listInstalled` origin `smithery` / `removal:'smithery'` rows |
| `MD/mcp-install.service.spec.ts:15,53-55,232,292-365` | Remove the Smithery fixtures and the "includes Smithery and OAuth records" case; keep the OAuth half | follows the service |
| `MD/gateway/server-sources.ts:6-7,108-111,159-161,169-170,306,334-353` | Remove the `smithery` dep, the origin `'smithery'` and the loop in `connectorCandidates`. `ConnectorOverrideSource` (:159) is used **only** by `smithery` (OAuth uses `manifest`+`service`, :165-168), so delete it as well | Smithery-only branch |
| `MD/gateway/server-sources.spec.ts` (9 matches) | Delete the Smithery-source cases | follows the source |
| `CAR/di/register.ts:77-89,539-560,564,594-597,617-626` | `createDeclarationInventory`: drop the `smithery` store (the OAuth store only). `registerMcpGateway`: drop `getSmitheryKey` and the `smithery:` dep; fix the doc at :564 | DI wiring. **Path used by Electron and CLI (platform-cli/cli-engine) hosts** |
| `RH/handlers/mcp-directory-rpc.handlers.ts` | Header :12-15; imports :86-93 and Smithery param/result types (~:117-147) and schema imports :161-164,176-177,182-183; `NAMESPACE_CACHE_TTL_MS` :186-187; fields :230-233,234-239; ctor :266-302 (source/resolver/connections/manifest) and `smithery:` in the install options; method list :211-220,381-390,408-417; delete :918-1372 (10 handlers) and helpers :1546-1650 (`getActiveSmitheryNamespace`, `createSmitheryConnection`, `requireConnectionsApiRecord`); in `search` :451-454,469-475, `getDetails` :501-504,520-526, `getPopular` :879-880,886-889,905-911 drop the Smithery branches (always return the coded `MCP_REGISTRY_UNAVAILABLE` error) | RPC surface |
| `RH/handlers/mcp-directory-rpc.schema.ts:4,13-51,202-252,302-311` | Delete `SetSmitheryApiKeySchema`, `ResolveSmitherySchema`, `InstallSmitherySchema`, `UninstallSmitherySchema`, `deriveSmitheryServerKey`, `SmitheryServerKeySchema`, `deriveSmitheryConnectionId` and `SMITHERY_API_KEY_SECRET_ID` (the only importer is handlers.ts) | Smithery-only |
| `RH/handlers/mcp-directory-rpc.handlers.spec.ts:14,127-589,590-~1242,698` | Delete the "Smithery source routing" and "Smithery Connections API" suites; check the shared mocks in the later suites | 134 matches |
| `libs/backend/settings-core/src/index.ts:41`, `schema/index.ts:14,35` | Remove the export and the array entry | follows Table A |
| `libs/backend/platform-core/src/provider-key-slots.ts:8-9,36-37,44-45` | Remove `smitheryConfig` and `smitheryApiKey`. Safe: both ids are dotted, so `authProviderIdOfSecretKey` (:72-79) still classifies them as non-auth. **Keep this if option (b) below needs the prefix**; better, move the literals into the cleanup migration | the only consumers are register.ts:596, schema.ts:311, `VLT/ptah-api-builder.service.ts:392`, smithery-installed-manifest.ts:44 |
| `VLT/ptah-api-builder.service.ts:145,390-392,1066-1079` | Drop the `SmitheryRegistrySource` construction and the `smitheryRegistry` dep | harness search |
| `VLT/ptah-api-builder.service.spec.ts:211` | Drop the stub | |
| `VLT/namespace-builders/harness-namespace.builder.ts:178,338,437,576,901-985` | `source: 'official'` only. Remove the `smitheryRegistry` dep and the second `consult`. Note: today with no key it still emits a `smithery: unavailable` source report (spec :1706), so the result shape changes (`sources` has 1 entry) | `ptah_harness_search_mcp_registry` / `searchMcpRegistry` |
| `VLT/namespace-builders/harness-namespace.builder.spec.ts:96-199,1581-1760` | Delete the Smithery merge/degrade cases (45 matches) | |
| `VLT/mcp-core/tool-description.builder.ts:1890-1894`, `VLT/namespace-builders/system-namespace.builders.ts:286-289`, `RH/harness/ai/harness-workflow-prompt.service.ts:51` | Rewrite the tool/agent prompt text to say "official MCP Registry" only | agent-facing copy (the MCP tool description) |

## Table C: generic code to KEEP (comment or fixture edits only)
| Path:lines | Verdict |
|---|---|
| `libs/backend/agent-sdk/src/lib/helpers/redact-mcp-url.ts:4-6,22` (+spec :10-67) | KEEP. Generic redaction of URL query secrets (`api_key`, `config`, …) for any hosted MCP. Change the comment to "hosted MCP"; the spec fixtures may keep the `server.smithery.ai` URL as a realistic example or use `example.invalid` |
| `MD/gateway/gateway-tool-naming.ts:30,110-111` (+spec :54-55) | Drop `'smithery-'` from `CONNECTOR_KEY_PREFIXES` and its test. It is already dead: Smithery keys are `smithery` or `smithery_<slug>` (underscore, `schema.ts:213-219`, `override-resolver.ts:47`), never `smithery-`. Keep `oauth-` |
| `MD/gateway/upstream-client.ts:27,57`, `mcp-gateway.service.ts:80,352` (+spec :38 `SECRET_URL_KEY`) | KEEP. The comments say "a URL can carry a key"; reword to a generic "hosted-MCP key" |
| `MD/oauth/mcp-oauth-metadata.ts:13,429` (+spec, 45 matches) | KEEP. Path-aware RFC 9728/8414 discovery is generic. The spec's 45 matches are recorded **Smithery auth-server shapes** (`server.smithery.ai/.well-known/...`, `auth.smithery.ai/hubspot`, spec :79-136) used as real-world path-insert fixtures. Keep them, or rename to a neutral host |
| `MD/oauth/ptah-connectors-catalog.live.spec.ts:202-226` | Opt-in live probe of the 5 "Gmail/Calendar/Drive/Docs/Sheets via Smithery" OAuth-DCR catalog entries (`libs/shared/.../ptah-connectors.catalog.ts:527-583`). These use Smithery's **OAuth server, not the API key**, so it is a user decision whether they go too (see Risks) |
| `MD/oauth/mcp-oauth-installed-manifest.ts:4,53`, `oauth/mcp-oauth-token-store.ts:4` | KEEP. The comments say "Mirrors `SmitheryInstalledManifestStore`/`createSmitheryConfigSecretStore`"; reword them |
| `libs/backend/agent-sdk/src/lib/helpers/config-watcher.ts:70` (+spec :57-58) | KEEP the logic. **Keep the spec's `smithery.*` keys** as a regression: a cleanup that deletes orphaned slots fires secret-change events, and they must stay non-auth (no session disposal) |
| `libs/backend/platform-core/src/provider-key-slots.spec.ts:26-27` | KEEP these two cases for the same reason, even if the constants go |
| `libs/backend/agent-sdk/src/lib/helpers/stream-transformer.ts:793` (+spec :2475-2681) | KEEP. Comment only; `'smithery'` is just a server name in the MCP status fixtures |
| `RH/chat/session/{chat-session-mcp-status,session-mcp-status.registry,chat-runtime-profile.service,chat-session.native}.spec.ts`, `RH/handlers/session-rpc.handlers.spec.ts:4429`, `RH/chat/codex-host/{codex-chat-host-ports,codex-chat-profile-options}.spec.ts`, `libs/backend/codex-runtime/src/lib/{codex-execution-profile,codex-mcp-config}.spec.ts` | KEEP. Generic override/secret-reference tests that use `smithery` as a server name or a legacy query-secret URL. Renaming to a neutral name is optional |
| `RH/chat/session/{chat-session-auth,chat-session-resume-activate}.spec.ts:20-21` | Comment explains a `jest.mock` of the barrel; reword it, and the mock may stay |
| `RH/chat/session/chat-session.service.ts:930`, `RH/chat/codex-host/codex-chat-host-ports.ts:137`, `RH/chat/provider-session-host/provider-session-start-options.ts:182` | Comment only ("Smithery, OAuth"); change to "OAuth" |
| `libs/backend/codex-runtime/tools/evidence-harness.ts:2528` | Label text `'remote MCP/OAuth/Smithery'`; reword |

## Stored data & upgrade handling
| Data | Where (evidence) | If the code is only deleted | Proposal |
|---|---|---|---|
| Manifest `~/.ptah/smithery-installed.json` (non-secret: qualifiedName, serverKey, profile, namespace, connectionId) | **home**, not workspace: `MD/smithery-installed-manifest.ts:33-37` | Orphaned plaintext file, harmless, never read | (b) Delete it in a one-time migration **after** reading its serverKeys to clear the config slots |
| Secret `ptah.auth.provider.smithery.apiKey` | `platform-core/src/provider-key-slots.ts:23,45`; set at `RH/handlers/mcp-directory-rpc.handlers.ts:935-943`. Electron backing file `<storageDir>/secrets.json` (`libs/backend/platform-electron/src/implementations/electron-secret-storage.ts:93`) | Orphaned encrypted secret (a live user credential) stays at rest indefinitely | (b) `deleteProviderKey('smithery.apiKey')` once |
| Secrets `ptah.auth.provider.smithery.config.<serverKey>` (per-server config, may hold credentials) | `MD/smithery-installed-manifest.ts:43-44,80-96` | Orphaned; **cannot be enumerated** (no list API, see Summary), so they are found only via the manifest's serverKeys | (b) For each manifest serverKey call `deleteProviderKey('smithery.config.'+key)`, then delete the manifest |
| Override key `smithery` (namespace endpoint) | in memory only (`MD/smithery-override-resolver.ts:47,161`), served by the gateway (`MD/gateway/server-sources.ts:334-353`) | Nothing persisted. The `smithery` server disappears from the gateway's tool list; agents that saved tool names lose them | (a) Document |
| CLI/harness configs (`~/.claude.json`, codex `config.toml`, `.mcp.json`) | Not written: Smithery installs only touch the manifest and the slot (handlers.ts:1076-1083), and sessions reach connectors through the gateway (`chat-session.service.ts:928-932`). No Smithery match in `libs/backend/harness-sync`. Codex receives overrides only as per-launch secret references (`codex-chat-host-ports.spec.ts:815-831`), not persisted | No stale CLI entries expected | (a) |
| Capability toggles keyed by a Smithery serverKey | Possible explicit entries in the capability store (`CAR/capabilities/capability-toggle-store.ts:67-68,134`), because Smithery rows feed the declaration inventory (`register.ts:544-559`) | Orphaned toggle entries, inert | (a) Document |
| Remote: connections in the user's Smithery namespace with `metadata.managedBy='ptah'`, `server=<qualifiedName>` | `MD/smithery-connections.client.ts:105-110,185-193`; created by `installSmithery`/`openSmitherySetup` | They stay in the user's Smithery account (and may hold upstream OAuth grants) and are invisible to Ptah | (a) Release note: "remove Ptah-created connections in your Smithery dashboard". Optional (c): one final best-effort `deleteConnection` pass in the migration, while the key still exists |

**Migration mechanism.** `MigrationRunner` (`libs/backend/settings-core/src/migrations/runner.ts:20-49`) runs versioned `MigrationFn(ptahDir)` with sentinel files.
It is wired in Electron (`libs/backend/platform-electron/src/settings/electron-settings-registration.ts:141-150`) and CLI (`libs/backend/platform-cli/src/settings/cli-settings-registration.ts:144-147`).
Its signature takes only `ptahDir`, so the secrets service is not available to it. `runV3Migration` receives a bound `masterKeyProvider`, which is a precedent for binding dependencies (`electron-settings-registration.ts:141`).
A Smithery cleanup needs the `IAuthSecretsService` (or `ISecretStorage`). Options: a bound `runV5Migration(dir, secrets)` added to both registrations (it must run after the secret storage is ready), or a
small idempotent startup task in `register.ts` gated on the manifest file existing. There is no generic prefix-delete; the manifest is the only index of `smithery.config.*` slots.

## RPC methods (handler `RH/handlers/mcp-directory-rpc.handlers.ts`, schema `.../mcp-directory-rpc.schema.ts`)
| Method | Handler | Schema |
|---|---|---|
| setSmitheryApiKey | :925-965 | `SetSmitheryApiKeySchema` :18 |
| getSmitheryKeyStatus | :973-995 | none |
| resolveSmithery | :1004-1046 | `ResolveSmitherySchema` :30 |
| installSmithery | :1048-1105 | `InstallSmitherySchema` :44, `deriveSmitheryServerKey` :213, `deriveSmitheryConnectionId` :245 |
| uninstallSmithery | :1110-1151 (also deletes the remote connection, best effort) | `UninstallSmitherySchema` :203 |
| listSmitheryInstalled | :1158-1178 | none |
| smitheryAccount | :1186-1220 | none |
| listSmitheryConnections | :1226-1273 | none |
| smitheryConnectionStatus | :1282-1317 | `SmitheryServerKeySchema` :227 |
| openSmitherySetup | :1328-1372 | `SmitheryServerKeySchema` :227 |

Registration lists: :211-220, :381-390, :408-417. Also listed in `libs/shared/src/lib/types/rpc/host-source-registry.baseline.ts:205-218`, in `rpc.types.ts` (shared), and in
`apps/ptah-electron/src/replay/scenario-sanitizer.ts:206-209` (Electron consumer outside this slice).
**Non-Smithery RPCs that branch on Smithery:** `mcpDirectory:search` (:451-454, :469), `getDetails` (:501-504, :520), `getPopular` (:879-880, :886-889, :905),
`listInstalled`/`uninstall` via `McpInstallService` (`smithery` origin rows, `MD/mcp-install.service.ts:487,747-774`). The renderer routes `removal:'smithery'` to `uninstallSmithery`.
The generic `uninstall` handler (:773-812) has no Smithery branch.

## Order constraints (keep typecheck green in one PR)
1. The shared types (`McpServerOrigin` `mcp-directory.types.ts:583`, `McpRemovalKind` :601, `McpRegistrySourceKind` :448, `SmitheryInstalled*`, the Smithery RPC param types in `rpc.types.ts`)
   change in the same commit as `mcp-install.service.ts` `ORIGIN_LABELS` (a `Record<McpServerOrigin,…>` is exhaustive) and as the frontend marketplace (large: `libs/frontend/marketplace/**`, `chat-ui setup-plugins`, `frontend/core` routes).
2. Deleting the modules requires editing index.ts, register.ts, server-sources.ts, mcp-install.service.ts, handlers.ts, schema.ts and ptah-api-builder.service.ts together.
3. `provider-key-slots.ts` constants go last (or move into the migration) because the cleanup needs the slot ids.
4. platform-cli and cli-engine: no source edits. They pick up the gateway and inventory changes through `register.ts`. Run their scoped checks.

## Telemetry
No analytics or usage-analytics events name Smithery (no match under `libs/backend/usage-analytics`). Sentry `errorSource` strings name
`McpDirectoryRpcHandlers.register{SetSmitheryApiKey,GetSmitheryKeyStatus,InstallSmithery,UninstallSmithery,OpenSmitherySetup,...}` (handlers.ts:955,986,1099,1144,1366 and the others in that range).
The Smithery logger messages are in the handlers, the override resolver (:143-180) and server-sources `skipped(...,'smithery',…)` :341. All of them go away with the code.

## Risks / open questions for the user
1. **The 5 "via Smithery" OAuth-DCR catalog connectors** (shared catalog :527-583) and the 2 `kind:'smithery'` catalog entries (hubspot :925, exa :935) depend on the Smithery host but not on the API key. Should the first group be retired too, or kept as plain OAuth connectors?
2. Cleanup option: (a) leave orphans and document, or (b) migration deleting `smithery.apiKey`, `smithery.config.*` and the manifest. (b) is recommended because the API key is a live credential at rest. Should it also delete the remote Ptah-tagged connections (needs the key, network, best effort)?
3. `searchMcpRegistry` result shape: `sources` drops from 2 entries to 1. Agents or prompts that expect `smithery` in `sources` will change behavior.
4. Users with Smithery servers lose those tools in all sessions on upgrade with no in-app notice. Consider a one-time notice when the migration finds a manifest.
5. `ptah_get_dependents` never finished building, so dependents rely on grep. The grep covered `libs/` and `apps/` for module paths and symbols.
