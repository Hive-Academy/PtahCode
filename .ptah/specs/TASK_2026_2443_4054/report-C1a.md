# C1a · TASK_2026_2443_4054 · #1732

Implemented the six scoped changes. The zero-new-errors gate remains blocked on C1b. Coordinator notified.

## Changed files

- `libs/shared/src/lib/providers/native-connection-ids.ts`
- `libs/shared/src/lib/providers/native-connection-ids.spec.ts`
- `libs/shared/src/lib/providers/entries/codex-provider-entry.ts`
- `libs/shared/src/lib/providers/entries/codex-provider-entry.spec.ts`
- `libs/shared/src/lib/providers/provider-registry.ts`
- `libs/shared/src/lib/providers/provider-registry.spec.ts`

Both connections select App Server, share default tiers, use empty endpoints and require no proxy. Only `codex-api` owns the `codex` key slot and uses usage pricing. Its name is `Codex (API)` per D-65. Existing names and persisted selections are unchanged. The required authEnvVar field follows the existing descriptor and is unused by native dispatch. Tests cover both directions of slot mapping, exact IDs, sign-in isolation, registration, billing, runtime, generic CLI exclusion and sentinel leakage on custom collisions.

## Focused verification

- Before edits, `npx tsc --noEmit --project libs/shared/tsconfig.spec.json` exited 0 with 0 errors.
- Ptah diagnostics for the six files found 0 requested-file errors and 1 sibling error.
- `npx jest --config libs/shared/jest.config.ts --runInBand --coverage=false --runTestsByPath libs/shared/src/lib/providers/native-connection-ids.spec.ts libs/shared/src/lib/providers/entries/codex-provider-entry.spec.ts libs/shared/src/lib/providers/provider-registry.spec.ts` exited 0. All 3 suites and 79 tests passed, 0 snapshots. Node warned about loading the Jest config as an ES module.
- `npx tsc --noEmit --project libs/shared/tsconfig.lib.json` exited 2 with 1 error.
- After edits, `npx tsc --noEmit --project libs/shared/tsconfig.spec.json` exited 2 with 1 error, delta +1.
- `npx eslint libs/shared/src/lib/providers/native-connection-ids.ts libs/shared/src/lib/providers/native-connection-ids.spec.ts libs/shared/src/lib/providers/entries/codex-provider-entry.ts libs/shared/src/lib/providers/entries/codex-provider-entry.spec.ts libs/shared/src/lib/providers/provider-registry.ts libs/shared/src/lib/providers/provider-registry.spec.ts` exited 0 with no findings.

Both TypeScript checks report the same TS1360 at `libs/shared/src/lib/providers/background-role-matrix.ts:72:3`. Widening AnthropicProviderId makes the exhaustive SDK record require codex-api because NativeProviderId at line 58 still lists only openai-codex and provider sessions. C1b owns the native union and role cells. Add codex-api there as native and rerun both checks. No suppression or SDK entry added.

## Caller audit

Ran `git grep -n "isNativeApiProviderId\|'codex-api'" -- libs apps` before editing. Reviewed direct guard sites including short circuits. No apps hits. Line numbers below refer to the pre-edit tree.

| Caller | Effect for codex-api |
|---|---|
| `libs/backend/auth-providers/src/lib/auth/provider-auth-resolver.ts:46` | Generic auth now refuses before key/proxy access. It throws the provider-session error because the Codex-specific branch only matches openai-codex. Route both to the Codex refusal. |
| `libs/backend/auth-providers/src/lib/auth/provider-env-resolver.ts:122` | Returns empty env before proxy binding lookup. Preserve the legacy codex dispatch alias. |
| `libs/backend/auth-providers/src/lib/auth/strategies/api-key.strategy.ts:110` | Reports native-owned, unconfigured generic API auth. |
| `libs/backend/auth-providers/src/lib/auth/workspace-llm-resolver.ts:319` | Quota retry checks retain codex-api after catalogue sharing. |
| `libs/backend/auth-providers/src/lib/provider-models.service.ts:195` | Discovery now uses toCatalogueProviderId for persisted and live models, tiers and cache. C1b must map codex-api to openai-codex. fetchModels at 557 still uses isGeminiConnectionId, so Codex stays out of fetchGeminiCatalog. |
| `libs/backend/auth-providers/src/lib/quota/plan-credential.source.ts:105` | Rejects generic provider-key reads for the connection and its physical slot as unsupported auth. |
| `libs/backend/auth-providers/src/lib/quota/provider-owner.resolver.ts:245,636` | Keeps codex-api as owner slug. An unbound route gets an unknown owner instead of attributing spend to the current key. |
| `libs/backend/rpc-handlers/src/lib/bots/bot-catalog-adapter.ts:104` | Bot catalogue passes null without reading a generic provider secret. |
| `libs/backend/rpc-handlers/src/lib/handlers/auth-rpc.schema.ts:45,111` | Rejects codex-api as a writable key ID and rejects an inline providerApiKey for it. Physical codex remains a slot command. Correct stale proxy comment at 30–34 in the RPC batch. |
| `libs/backend/rpc-handlers/src/lib/handlers/auth/api-key-methods.ts:423` | Omits the connection from generic API key status enumeration. |
| `libs/backend/rpc-handlers/src/lib/handlers/auth/connection-settings-methods.ts:160` | Rejects generic key writes targeting the connection or physical slot. |
| `libs/backend/rpc-handlers/src/lib/handlers/llm-rpc-app.handlers.ts:187,365,445` | Uses native status for hasApiKey and refuses generic writes. At 187 the provider-session condition is false so includeNativeApi does not gate this new entry. Review host availability. |
| `libs/backend/rpc-handlers/src/lib/handlers/provider-rpc.handlers.ts:728` | Lists models without looking up a generic key. |
| `libs/backend/rpc-handlers/src/lib/services/lane-model-listing.adapter.ts:270` | Returns null before resolving a lane secret. |
| `libs/frontend/chat/src/lib/components/molecules/notifications/auth-required-banner.component.ts:136` | No effective change. The provider-session condition is false and the action remains Open Settings. |
| `libs/frontend/chat/src/lib/components/templates/chat-view.component.ts:360,484` | Skips provider-session hints and uses the banner message. The session retry condition remains false. Review the openai-codex-only action at 489. |
| `libs/frontend/chat/src/lib/settings/providers/connection-detail-drawer.component.ts:244,251` | Uses API auth and billing labels. Sibling link appears once C1b maps the catalogue. |
| `libs/frontend/chat/src/lib/settings/providers/connection-drawer/connection-kind.ts:65` | Forces api-key drawer tabs. |
| `libs/frontend/chat/src/lib/settings/providers/connection-drawer/models-tiers-tab.component.ts:121` | Computes the shared models note. It needs the C1b mapping to show a sibling. |
| `libs/frontend/core/src/lib/services/providers-connection-setup.service.ts:229` | Skips session profile lookup, which would already be undefined. Native activation at 654–661 explicitly retains codex-api as thirdParty without a key. |
| `libs/frontend/core/src/lib/services/providers-settings-state.service.ts:749,757,776,789,794` | Reads native status and codex slot, suppresses sign-in and checked-on-open inheritance, sets API auth and unavailable state. runtimeInstalled derives from sessionRow, absent for App Server, so verify Codex readiness separately. |
| `libs/shared/src/lib/providers/provider-registry.ts:668` | planOwnerProviderId now returns codex-api directly, preserving separate billing when catalogue sharing lands. |

### Related paths and follow-up

- Slot helpers also affect NativeApiKeyAccess revision/status/save/delete, provider-owner.resolver.ts:327–329, background-eligibility-facts.adapter.ts:75 and llm-rpc-app.handlers.ts:552–560 removal and invalidation. NativeApiKeyAccess.forLaunch at 83 remains Gemini-only. Preserve that boundary for Codex App Server activation.
- Explicit ID checks already pair the two Codex connections in sdk-internal-query.curator-llm.ts:56–57 and provider-consumer-rows.ts:402–403. The guard does not change those sibling rules. add-cli-instance-modal.component.ts:52 already excludes codex-api. agent-process-manager.service.ts and ptah-cli-registry.ts already handle the ID explicitly.
- providers-settings.component.ts:129,152,1261,1281 already selects the API usage section by literal ID. Registration and native status can now supply a configured row. Existing usage-ledger, plan snapshot/store and dashboard grouping and limit-card checks use literals independently. connection-credential-labels.ts:108–121 still says Codex API pending N1.
- Later batches must verify host capability, App Server credential isolation and SDK/proxy refusal across Electron and shared hosts. Only the requested shared checks ran. No other source files edited.
