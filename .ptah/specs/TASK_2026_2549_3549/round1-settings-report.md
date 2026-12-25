# Round 1 · Pi settings

The desktop provider settings can configure and disable Pi. The chat model picker uses the selected connection, and live usage distinguishes local inference from unpriced API calls. Workspace-wide totals preserve local Pi usage as reported zero. Restored-chat attribution comes from the Pi history join below.

## Changes by item

1. The desktop handler at `apps/ptah-electron/src/di/provider-session-composition.ts:1043` checks the caller before dispatch. `apps/ptah-electron/src/di/pi/pi-settings.ts:54` implements read, models, save, enable and withdraw. The shared runtime connection supplies approved stored origins and consent state through `apps/ptah-electron/src/di/pi/pi-connection.ts:727`. Local discovery calls the host-owned reader in `libs/backend/auth-providers/src/lib/auth/stored-loopback-catalog.ts:83`, exported by `libs/backend/auth-providers/src/index.ts`. It validates the literal loopback origin, resolves the stored connection key through the existing provider key service, rechecks identity immediately before the request and after discovery, disables proxy routing and redirect following, applies one eight-second deadline, and bounds the body to 1 MiB. Only model IDs and optional windows leave the reader. Anthropic uses the host's direct catalog. Save revalidates the model, connection revision and loaded window. `libs/backend/auth-providers/src/lib/auth/pi-model-source.ts` shares the origin and output-budget checks with inference.
2. `apps/ptah-electron/src/di/pi/pi-settings.ts:205` puts the selected model first when the live source returns it. Failed discovery produces an unavailable catalog and save requires a fresh successful response. `libs/backend/auth-providers/src/lib/provider-models.service.ts:648` reads the current catalog for Pi. `libs/backend/rpc-handlers/src/lib/handlers/provider-rpc.handlers.ts` leaves the Pi fetcher registered for both model-list consumers.
3. `libs/frontend/chat/src/lib/settings/providers/pi-settings.component.ts:34` shows the source and model, enable switch, catalog, token limits, derived profile, subscription guidance and errors. The editor appears on the provider page and within Pi setup and the Pi connection drawer. Integration files in the same directory are `providers-settings.component.ts`, `provider-setup-wizard.component.ts` and `connection-detail-drawer.component.ts`. The 4,096-token default floor applies from an 8,192-token window so at least half remains for input and tools. Larger windows use one quarter up to 16,384.
4. The editor shows the saved source's grant and can withdraw it through the existing main-process connection. First grant stays in the native chat flow.
5. `libs/backend/provider-session-contracts/src/lib/provider-session-events.ts` adds host-owned usage.billingBasis. `libs/backend/agent-sdk/src/lib/provider-session/provider-session-usage-ledger.ts:394` gives local Pi usage zero cost even for a recognized remote model ID. API-key usage uses the rate table and retains unknown prices. The live snapshot carries local, api-key or mixed provenance. `libs/frontend/chat-ui/src/lib/molecules/session/session-stats-summary.component.html` passes it to `libs/frontend/chat-ui/src/lib/atoms/cost-badge.component.ts` for “local, no fee” and “unknown”. Existing token counts remain visible.

## Contracts and approved registry edits

- `libs/shared/src/lib/types/rpc/rpc-providers.types.ts` defines the action, public result types and shared output-limit calculation. `libs/shared/src/lib/types/rpc.types.ts` registers the method. `libs/shared/src/lib/types/rpc/rpc-session.types.ts` carries the optional live billing basis.
- `libs/backend/remote-access/src/lib/policy/remote-capability-registry.ts` registers only `provider:piSettings` as HOST_ONLY. Its matching `remote-capability-registry.spec.ts` covers refusal for every action including read.

## Focused checks

Each row uses `npx jest --config <project>/jest.config.ts --runInBand --coverage=false --runTestsByPath <specs>` with the spec paths relative to the repository root. Spec paths below are relative to the project in column one.

| Project | Specs | Result |
| --- | --- | --- |
| apps/ptah-electron | src/di/pi/pi-settings.spec.ts, src/di/pi/pi-connection.spec.ts, src/di/provider-session-composition.spec.ts | 90 passed on final run |
| libs/backend/auth-providers | src/lib/auth/stored-loopback-catalog.spec.ts | 11 passed |
| libs/backend/persistence-sqlite | src/lib/session-store/session-stats-repository.spec.ts | 142 passed, including migrated in-memory storage of local and API-key Pi turns |
| libs/backend/remote-access | src/lib/policy/remote-capability-registry.spec.ts | 23 passed |
| libs/frontend/chat | src/lib/settings/providers/{pi-settings,providers-settings,connection-detail-drawer,provider-setup-wizard}.component.spec.ts | 352 passed |
| libs/backend/auth-providers | src/lib/auth/pi-model-source.spec.ts, src/lib/provider-models.service.spec.ts | 133 passed |
| libs/backend/agent-sdk | src/lib/provider-session/provider-session-usage-ledger.spec.ts | 95 passed |
| libs/frontend/chat-ui | src/lib/atoms/cost-badge.component.spec.ts | 19 passed |

The loopback suite exercised authenticated discovery, missing and refused keys, proxy environment variables, cross-origin redirects, connection replacement, the response-size cap and the shared deadline. The provider page spec now supplies the new wizard input and settings read fixture. The model-service spec checks that each Pi fetch reads the current source.

`npx tsc --noEmit --project apps/ptah-electron/tsconfig.app.json` and `npx tsc --noEmit --project libs/frontend/chat/tsconfig.lib.json` passed. Scoped Ptah diagnostics timed out before the direct compiler checks.

The following focused lint command returned 0 errors and 10 warnings. Seven warnings concern file length, two concern existing unused RPC imports and one concerns an existing non-null assertion in the model-service spec.

```sh
npx eslint apps/ptah-electron/src/di/pi/pi-{settings,settings.spec,connection}.ts apps/ptah-electron/src/di/provider-session-composition.ts libs/frontend/chat/src/lib/settings/providers/{pi-settings.component,pi-settings.component.spec,provider-setup-wizard.component,connection-detail-drawer.component,providers-settings.component,providers-settings.component.spec}.ts libs/backend/agent-sdk/src/lib/provider-session/provider-session-usage-ledger{,.spec}.ts libs/backend/auth-providers/src/lib/{auth/pi-model-source,provider-models.service}.ts libs/backend/provider-session-contracts/src/lib/provider-session-events.ts libs/backend/remote-access/src/lib/policy/remote-capability-registry{,.spec}.ts libs/backend/rpc-handlers/src/lib/handlers/provider-rpc.handlers.ts libs/shared/src/lib/types/{rpc.types,rpc/rpc-providers.types,rpc/rpc-session.types}.ts libs/frontend/chat-ui/src/lib/atoms/cost-badge.component{,.spec}.ts libs/frontend/chat-ui/src/lib/molecules/session/session-stats-summary.component.html libs/backend/auth-providers/src/lib/provider-models.service.spec.ts libs/backend/auth-providers/src/{index.ts,lib/auth/stored-loopback-catalog.ts,lib/auth/stored-loopback-catalog.spec.ts} libs/backend/persistence-sqlite/src/lib/session-store/session-stats-repository.spec.ts
```

## Joins and open points

- Chat owns the composition accessor `settingsConnection(): ReturnType<typeof createPiConnection> | undefined`. The host calls it on request. The chat join at `libs/backend/agent-sdk/src/lib/provider-session/provider-session-turn-stream.ts:490` calls `session.usage.record(model, usage, duration, contextCapacity)` with the host's optional billing field.
- Restored-history join (chat lane): populate `SessionStatsEntry.piBillingBasis?: 'local' | 'api-key' | 'mixed'` from observed per-turn `PiJournalReceipt.billingBasis` in Pi history. Leave the field absent if attribution is missing. An untagged stored zero receives the normal cost display. Workspace-wide usage reports show local Pi turns as reported 0. The existing SQLite schema accepts this value.
- Protected loopback catalogs use the stored connection key. Missing and refused credentials, unreachable endpoints and empty catalogs have distinct recovery guidance. Users can enter the window when the server omits it. Real loopback HTTP was exercised against disposable local servers. The user’s Studio service, live Anthropic, native confirmation and rendered screenshots remain coordinator checks. The chat lane owns journal-to-snapshot replay.

## Coordinator visual check

- Providers, setup and connection detail at narrow and desktop widths, in light and dark themes. Check keyboard focus, source and model names, switch, editable limits and derived profile.
- Exercise disabled, missing key, stale connection, offline and empty catalog states. Verify error announcements and the native first grant followed by Withdraw.
- Open the chat picker and usage summary for a local source and an unpriced API source. Verify selected model, tokens and cost text.
