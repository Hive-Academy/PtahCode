# Smithery retirement — inventory: libs/shared + libs/frontend

Read-only inventory. No source file was edited. Line numbers are from the worktree at `979b493b10`.

## Summary

- The Smithery surface in the renderer is one route (`/marketplace/servers/smithery`), one nav item, one
  1592-line component (`smithery-surface.component.ts`), a Smithery half in `ConnectorLinksStore`
  (connections read, install/setup/poll/uninstall), and Smithery branches in the
  attention, provider-row, card-state and removal code.
- The shared contract holds 10 RPC methods (`rpc.types.ts:563-582,2199-2237,4060-4069`,
  `host-source-registry.baseline.ts:205-221`) and 3 union members: `McpServerOrigin 'smithery'`
  (`mcp-directory.types.ts:587`), `McpRemovalKind 'smithery'` (`:602`) and
  `McpRegistrySourceKind 'smithery'` (`:448`). The catalog also has `PtahConnectorKind 'smithery'`
  (`ptah-connectors.catalog.ts:41`).
- Two catalog apps install only through the Smithery Connections API: `hubspot-smithery`
  (`catalog.ts:918-928`) and `exa-smithery` (`:929-938`). Both have a direct twin (`hubspot`
  oauth-app `:604`, `exa` oauth-dcr `:384`), so no brand loses its card.
- Five more catalog entries are `oauth-dcr` rows hosted on `server.smithery.ai` (`:531-585`). They use
  no Smithery API key. Whether to retire them is a question for the user (see Risks).
- Renderer persisted state: only the webview route record (`ptahRoute`) can hold
  `/marketplace/servers/smithery`. The marketplace "remembered page" is an in-memory signal. No
  `localStorage` key is involved. A redirect route is needed (see Persisted state).
- Polling, "awaiting setup", the 5-minute timeout, "Managed outside Ptah" and the
  `needs-input` status exist only for Smithery. They can be removed together or kept as dead generic
  code (decision below).

## Table A — files to DELETE

| File | Why |
|---|---|
| libs/frontend/marketplace/src/lib/smithery-surface.component.ts | `ptah-smithery-surface` (`:155`, class `:693`). Backs `/marketplace/servers/smithery`: API-key gate, browse/search (`source:'smithery'` `:1194,:1536-1538`), config form, install/uninstall, account/connections. Calls 9 Smithery RPCs (`:860-1391`). Only importer: `server-source-host.component.ts:21,92,122-127`. |
| libs/frontend/marketplace/src/lib/smithery-surface.component.spec.ts | Spec of the above (115 matches). |

There is no `smithery` brand SVG and no Smithery-named file in `libs/shared` (`git ls-files | grep -i smithery`).
`source-band.component.ts:53` names `brandSlug="smithery"` only in a doc example.

## Table B — files to EDIT

### Shared (must land in the same commit as the backend handler/runtime removal)

| path:lines | Change |
|---|---|
| libs/shared/src/lib/types/mcp-directory.types.ts:719-935 | Delete `SmitheryInstalledRecord`, `SmitheryConnectionStatus`, `SmitheryInstalledManifest`, `McpDirectory{Install,Uninstall,ListSmitheryInstalled,SmitheryAccount,ListSmitheryConnections,SmitheryConnectionStatus,OpenSmitherySetup}{Params,Result}`, `SmitheryConnectionSummary`. |
| mcp-directory.types.ts:1274-1328 | Delete `McpDirectory{SetSmitheryApiKey,GetSmitheryKeyStatus,ResolveSmithery}{Params,Result}`. |
| mcp-directory.types.ts:583-602 | Remove `'smithery'` from `McpServerOrigin` (`:587`) and `McpRemovalKind` (`:602`). Fix the doc comments at `:570,611,648`. |
| mcp-directory.types.ts:383-448 | `McpRegistrySourceKind = 'official'` (or drop the type and the `source?` fields at `:438,1108,1126,1262`). Remove the Smithery-only entry fields `displayName`, `useCount`, `bySmithery`, `homepage`, `verified`, `scanPassed`, `connections` and `McpRegistryConnection` (`:389-398`). Only `smithery-registry.source.ts` and `smithery-surface.component.ts` read them. Check `brand-slugs.ts` first, because a grep hit for `scanPassed` there was not verified. |
| libs/shared/src/lib/types/rpc.types.ts:563-582, 2199-2237, 4060-4069 | Drop the 20 imports, the 10 `RpcMethodRegistry` entries and the 10 entries in the method-name map. |
| libs/shared/src/lib/types/rpc/host-source-registry.baseline.ts:205,207,210,211,213,215,217-219,221 | Drop the 10 method names. |
| libs/shared/src/lib/connectors/ptah-connectors.catalog.ts:41,86-87,917-938,1018-1019 | `PtahConnectorKind = 'oauth-dcr' \| 'oauth-app'`. Drop `smitheryQualifiedName`, the `hubspot-smithery`/`exa-smithery` rows and the `'smithery'` case of `ptahConnectorKindHint`. Fix the doc at `:6,21-22,76`. Rows at `:527-585` depend on the user's decision. |
| ptah-connectors.catalog.spec.ts:18-26,74-109,167,232-238,258,344 | Drop the smithery kind and its tests. Update `sameBrandFamilies`: exa and hubspot become single-member, so remove them. Remove the 5 `*-smithery` members if those rows go. |
| capability-toggle.types.ts:324,513 + spec:268 | Comment edits. Drop the spec case `origin:'smithery'` (it no longer compiles). |
| webview-route-state.ts:73 + spec:35 | Doc example only. Change it to `/marketplace/servers/registry`. The spec case is an arbitrary valid route, so changing it is optional. |
| messages/session-mcp-status.ts:8 + spec:20 | Comment and fixture name only (`name:'smithery'` is a free string). Keep, or rename. |

### Frontend

| path:lines | Change |
|---|---|
| libs/frontend/core/src/lib/marketplace/marketplace-route.ts:7,24,48-52,64 | `MarketplaceServerSource = 'registry' \| 'custom-url'`, drop `'smithery'` from `SERVER_SOURCES`. Then `marketplaceRouteFromSegments(['servers','smithery'])` returns `{page:'servers'}` (`:119-122`). |
| core/routing/surface-router.service.ts:127-128 | Doc example only. |
| marketplace/routes/marketplace.routes.ts:13,35,140 | Remove `serverSourceRoute('smithery')`. ADD `{ path: 'smithery', redirectTo: '' }` (or `'registry'`) in the `servers` children before the `''` entry (see Persisted state). |
| marketplace/shell/marketplace-nav.component.ts:91-96,196 | Remove the "Smithery" Sources nav item (`id:'smithery'`, icon `Package`; remove the import if it is unused). |
| marketplace/shell/marketplace-motion-key.ts:15 | `SERVER_SOURCES = ['registry','custom-url']`. Motion indexes shift; update `marketplace-motion-key.spec.ts`. |
| marketplace/pages/servers/server-source-host.component.ts:21,28,46-52,71,92,122-127 | Drop the import, the `'smithery'` surface member, the `SERVER_SOURCE_PAGES.smithery` entry, the `@case('smithery')` block and the `Blocks` icon if it becomes unused. Inline template, so run typecheck-templates. |
| marketplace/data/connector-links.store.ts | Remove `_smitheryConnections/_smitheryNamespace/_smitheryUnavailable` (`:189-193`), public signals `:226-237`, `smitheryByKey` `:255-261`, the smithery branch of `links` `:277-293`, `statusFor` `:360-365`, `datesFor.createdAt` `:372`, `connect/authorize/reconnect/disconnect` branches `:407,422-432,468-478,497-502`, methods `installSmithery` `:559-596`, `openSmitherySetup` `:599-627`, poll `:638-698` (`startSetupPoll`, `readSetupStatus`, `schedulePollTick`, `stopPolling`, `stopAllPolling`), `readSmithery` `:780-800`, `serverActionId` branch `:821-823`, `catalogueSmitheryConnector` `:840-847`, `smitheryLinkOf` `:886-904`, `SmitheryRead`/`SmitheryTarget` `:104-128`, `POLL_*` `:88-91`. Types: `ConnectionDecoration` drops its smithery arm (`:62`), `ConnectionDates.createdAt` (`:68-69`), `ConnectorLink.managedElsewhere` (`:44-49`), outcome `awaiting-setup` (`:78,83`), `pollingIds` (`:244-246`), `isPolling`/`isManagedElsewhere` (`:336-343`). `load()` `:707-743` becomes OAuth-only. |
| marketplace/data/connector-links.store.spec.ts | Delete about 131 Smithery cases. Keep the OAuth cases. |
| marketplace/data/attention.ts:9,23,42,61-62,67-84,97,197-236 | Drop `smitheryConnections` input, `SMITHERY_PROBLEMS`, `smitheryItems`, target kind `'smithery'`. |
| marketplace/ui/needs-attention.component.ts:35,46-47 | Drop `case 'smithery'` from `needsAttentionLink`. |
| marketplace/pages/overview/overview-page.component.ts:84,256 | Stop passing `smitheryConnections` to `needsAttention`. |
| marketplace/data/provider-row.ts:22,61,86,105,172,298,317,365,380,418-424,426,437-438,483 | Drop `'smithery'` from `ProviderStatusSource`, the `kindOf`/`sessionScopeOf`/`removalOf` cases, `SMITHERY_STATUSES` and its branch in `statusOf`. Optional: drop `ProviderStatus 'needs-input'` (`:77`). Its only producer is `SMITHERY_STATUSES`, and it is also listed in `provider-filtering.ts:67` and `ui/status-pill.component.ts:48`. |
| marketplace/data/provider-filtering.ts:55 | Remove `smithery: 3` from `ORIGIN_RANK` (renumber, or leave a gap). |
| marketplace/data/server-ref.ts:9,35 | Remove `smithery: true` from `KNOWN_ORIGINS`. A stale `smithery:<key>` ref then decodes to `null` and shows "Not found". |
| marketplace/ui/connector-card-state.ts:67-75,89-93,108-156 | Drop `smitheryUnavailable`, `needsSmitheryKey`. If polling goes: drop `polling`, `timedOut`, `managedElsewhere`, `activity:'polling'`. |
| marketplace/ui/connector-card-status.component.ts:27,46-59,68-126,166-167 | Drop the "Add a Smithery key" link and the `smitheryKeyLink` input. If polling goes: drop the polling text, the timeout/Retry block and "Managed outside Ptah". Inline template. |
| marketplace/ui/featured-connectors.component.ts:40-53 | Drop `polling`/`managedElsewhere` item fields (if polling goes). Check its template. |
| marketplace/pages/connectors/connectors-page.component.ts:214-217,285-286,330-344 | Drop `smitheryKeyLink`, `smitheryUnavailable`, `polling`, `managedElsewhere` and `timedOut` inputs. |
| **connectors-page.component.html:130-152, 298** (template) | Remove the "Connectors managed by Smithery need a Smithery API key" banner (`data-testid=connectors-smithery-key`) and `[smitheryKeyLink]`. Run typecheck-templates. |
| connector-detail.component.ts:62,117-120,152-156,179-184 | Drop `smitheryKeyLink` and the "Smithery server" detail field. |
| **connector-detail.component.html:47** (template) | Drop `[smitheryKeyLink]`. |
| connector-actions.ts:44-55,81-133,156,163,202 | The `awaiting-setup` case and the `pollingIds`/timeout tracker are Smithery-only. Delete the tracker, or keep `case 'awaiting-setup'` off the union. |
| pages/servers/server-detail.component.ts:86,134,197-198,325,421,488,495-497 | Drop `smithery` from the status-source labels and from `origin === 'smithery'` in the reconnect check. Drop `actionInfo` (only `awaiting-setup` sets it). |
| **server-detail.component.html:578** (template) | Drop the `actionInfo()` block if `actionInfo` goes. |
| pages/servers/provider-list-view.testing.ts:66,89-92,101 | Re-point the Smithery fixture row to `origin:'oauth'`, `removal:'oauth'`, ref `oauth:exa`. Several specs use it. |
| chat-ui/.../setup-plugins/installed-mcp-removal.ts:30-45 | Remove `case 'smithery'` (it calls `mcpDirectory:uninstallSmithery`). |
| chat-ui/.../setup-plugins/mcp-directory-browser.component.ts:719,735,881 | Drop the `source !== 'smithery'` guards: the official registry is the only source. |
| chat-ui/.../setup-plugins/marketplace-rpc-timeouts.ts:3,16-20,36 | `MCP_TWO_REQUEST_MS` is used only by Smithery calls (`connector-links.store.ts:572,611,669,786`, surface `:931,971,1273`). Remove it and fix the comments. |
| chat-ui/.../setup-plugins/installed-mcp-groups.ts:38 | Comment only. |
| chat/.../molecules/mcp-server-status.service.ts:78-95,141-144 | Remove the `isSmithery` label/hint (it uses `ptahConnectorKindHint('smithery')`, which no longer compiles) and the authorize branch that opens `servers/smithery`. A stale `smithery*` key then falls through to Connectors (`:156`). |

## Table C — generic code to KEEP (fixture or comment edits only)

| File | Edit |
|---|---|
| marketplace/src/harness.ts:7; data/coverage.ts:7; installed-provider-rows.ts:21; marketplace-inventory.store.ts:288,427; mcp-connector-rows.ts:39; installed-servers-page.component.ts:280 | Comment wording only. |
| ui/source-band.component.ts:31,50-53,126 | Doc example: use "MCP Registry". |
| ui/src/lib/native/catalog-card/{catalog-card:4, catalog-grid:33, storefront-panel:5-7}.ts | Doc comments only. |
| ui/src/lib/native/brand-mark/brand-slugs.ts:135,147 + spec:75,108,127,157,220 | Comment edits. The spec cases are generic URL/key parsing; keep them, or change `server.smithery.ai` hosts to neutral ones. |
| core/services/app-state.service.spec.ts:1437-1582; chat/services/workspace-coordinator.service.spec.ts:536,548 | Use `source:'registry'` in the fixtures (`'smithery'` no longer type-checks). |
| core/marketplace/marketplace-route.spec.ts; core/routing/surface-router.service.spec.ts; routes/marketplace.routes.spec.ts; shell/{marketplace-shell,marketplace-nav,marketplace-route-url,marketplace-motion-key}.spec.ts; server-source-host spec | Move cases to `registry`. Add one case: `servers/smithery` parses to `{page:'servers'}` and redirects. |
| attention/provider-row/provider-filtering/server-ref/coverage/marketplace-inventory.store/installed-servers-page/provider-card-list/provider-filters/provider-list-view/server-detail/overview-page/needs-attention/featured-connectors/connector-card-state/connector-card-status/connector-cards/connector-actions/connector-detail/connectors-page specs | Delete the Smithery cases. Change the origin fixtures to `oauth`. `server-ref.spec.ts:8-15` lists every origin; drop `smithery`. |
| chat/molecules/{mcp-status-chip,mcp-server-list,mcp-server-status.service}.spec.ts | `mcp-server-list.spec:7,21` asserts the "Managed by Smithery" text; use another hint. Drop the chip's Smithery cases. |
| chat-ui installed-mcp-groups.spec; plugin-catalog-panel.spec:38; dashboard skill-selection-card.spec:42 | Comment/fixture edits. |
| webview-e2e-harness/.../marketplace.fixtures.ts:507-576,717-744,963-971,1042 | Remove `SMITHERY_ACCOUNT_FIXTURE`, `SMITHERY_KEY_STATUS_FIXTURE`, the 3 Smithery RPC stubs and `'smithery'` from `MARKETPLACE_NAV_IDS`. `geometryStressFixtures` (used by `marketplace-servers.e2e.spec.ts:436`) injects its long status through a Smithery connection. Re-home it on an `oauth` row with an unknown OAuth state, or on a session `status`. |
| marketplace-routes.e2e.spec.ts:39,135-156 | The route-memory test uses the Smithery nav. Switch it to `registry` and drop the label. |
| marketplace-visual.e2e.spec.ts:48,96-97 | Drop the `smithery` discovery view and the comment. |
| lock-popover-stacking.e2e.spec.ts:72 | Drop the `listSmitheryConnections` stub. |

## Shared contract changes and backend consumers (cross-check list)

- **RPC methods removed (10):** `mcpDirectory:setSmitheryApiKey`, `getSmitheryKeyStatus`, `resolveSmithery`,
  `installSmithery`, `uninstallSmithery`, `listSmitheryInstalled`, `smitheryAccount`,
  `listSmitheryConnections`, `smitheryConnectionStatus`, `openSmitherySetup`. Handler:
  `libs/backend/rpc-handlers/src/lib/handlers/mcp-directory-rpc.handlers.ts` (it also uses
  `McpRegistrySourceKind` at `:153,363` via `resolveSource`) and `mcp-directory-rpc.schema.ts`. The
  map in `rpc.types.ts` and the baseline must change in the same commit as the handler. Otherwise
  the registry-parity checks fail.
- **Union members:** `McpServerOrigin`/`McpRemovalKind 'smithery'`. Producer:
  `libs/backend/cli-agent-runtime/src/lib/mcp-directory/mcp-install.service.ts:85,111` (`ORIGIN_LABELS`
  is a `Record<McpServerOrigin,…>`). Shared consumer: `capability-toggle.types.ts:333` `classifyMcpScope`
  (generic, no edit).
- **Types removed, backend importers:** `cli-agent-runtime` `smithery-*.ts` (the whole set),
  `mcp-registry-source.interface.ts`, `gateway/server-sources.ts`, `oauth/mcp-oauth-installed-manifest.ts`,
  `mcp-directory/index.ts`, `di/register.ts`; `rpc-handlers/.../harness/ai/harness-workflow-prompt.service.ts`;
  `vscode-lm-tools/.../namespace-builders/harness-namespace.builder.ts`. Other backend/app files
  mention Smithery and are for the backend slice: `agent-sdk` config-watcher, redact-mcp-url,
  stream-transformer; `settings-core/schema/smithery-schema.ts`; `platform-core/provider-key-slots.ts`;
  `rpc-handlers/chat/session/chat-session.service.ts`, `provider-session-start-options.ts`,
  `codex-chat-host-ports.ts`; `apps/ptah-electron/src/replay/scenario-sanitizer.ts`,
  `apps/ptah-electron/scripts/copy-renderer.js:148` (comment); `apps/ptah-electron-e2e` marketplace spec and shot.
- **Order to keep typecheck green:** (1) remove the backend handlers and runtime together with the
  shared types, RPC map and baseline in one commit; (2) in the same commit, or right after, remove the
  frontend consumers of removed types (`connector-links.store`, `attention`, `smithery-surface`,
  `installed-mcp-removal`, `mcp-server-status.service`, `provider-row`, `server-ref`,
  `provider-filtering`). A `Record<McpServerOrigin,…>` with an extra key is an error, so the shared
  union edit breaks `server-ref.ts:31`, `provider-filtering.ts:51` and `mcp-install.service.ts:111`
  until they change. The frontend-only route/nav removal (`MarketplaceServerSource`) can be a separate,
  earlier commit.

## Connectors catalog impact

| Entry | Install path today | After removal |
|---|---|---|
| `hubspot-smithery` (`catalog.ts:918-928`) | `kind:'smithery'` → `installSmithery` + `openSmitherySetup` (needs a Smithery API key) | Card disappears. `hubspot` (`:604`, oauth-app: the user creates an app) stays. |
| `exa-smithery` (`:929-938`) | same | Card disappears. `exa` (`:384`, oauth-dcr, one click) stays. |
| `gmail-/googlecalendar-/googledrive-/googledocs-/googlesheets-smithery` (`:531-585`) | `oauth-dcr` to `https://server.smithery.ai/<x>/mcp`. Smithery's own OAuth server; no Smithery API key or Connections API. | Unaffected by removing the API surface. If retired: each Google brand keeps its `oauth-app` twin (`:620-712`), but that twin needs a Google Cloud app. This is a real UX loss: there is no one-click Google option. |

A user who connected `*-smithery` OAuth rows keeps an OAuth record. After removal of the catalog
row, `catalogueOAuthConnector` finds no label and the installed row falls back to `record.name`.

## Renderer persisted state and route fallback

- `ptahRoute` webview state (`webview-route-state.ts:23,69-83`, written by
  `core/routing/surface-route-persistence.ts:88-107`, read by
  `apps/ptah-extension-webview/src/app/initial-navigation.ts:203-211`) can hold
  `/marketplace/servers/smithery`. Without a redirect it matches `servers` → `''` list → `:serverRef='smithery'`
  and opens `ServerDetailComponent` "Not found" (`server-detail.component.ts:203-218`). The first segment
  is still `marketplace`, so `initial-navigation.ts:169-174` treats it as a successful restore and does
  not fall back. **Add** `{ path: 'smithery', redirectTo: '' }` under `servers` in `marketplace.routes.ts`
  and a spec for it.
- `AppStateManager.marketplaceRoute` (`app-state.service.ts:426-431,723-724,1140-1158`) is an in-memory
  signal and is not persisted. After the union change, `marketplaceRouteFromSegments` downgrades
  `servers/smithery` to `{page:'servers'}`.
- No `localStorage`/`sessionStorage` use in `libs/frontend/marketplace`. Store signals
  (`_smitheryConnections`, `_pollingIds`, …) are memory only.
- Stale session MCP status rows named `smithery*` fall through to the Connectors page after the
  `mcp-server-status.service.ts:141` branch goes.

## Risks and open questions for the user

1. Should the five `server.smithery.ai` oauth-dcr Google/Gmail rows (`catalog.ts:527-585`) be retired too?
   They are "Smithery-hosted" but not "Smithery API". Removing them leaves only bring-your-own-app Google
   connectors.
2. Should the Smithery-only generic mechanisms (setup polling, 5-minute timeout + Retry, "Managed outside
   Ptah", `awaiting-setup`, `actionInfo`, `needs-input` status, `MCP_TWO_REQUEST_MS`) be deleted, or kept
   for a future hosted provider? Deleting touches 3 templates. Keeping leaves dead code.
3. Existing users with `~/.ptah/smithery-installed.json` records: should the backend still list them
   (read-only, `removal:'none'` with a reason), or hide them silently? The frontend plan above assumes
   they disappear. A `none` row would keep rendering through the generic blocked path.
4. Are docs (`apps/ptah-docs/.../marketplace/smithery.md`, the `marketplace-smithery.webp` screenshot)
   and the electron-e2e marketplace spec and shot in scope? They are outside this slice.
5. Unverified: a `scanPassed` hit in `libs/frontend/ui/src/lib/native/brand-mark/brand-slugs.ts`. Check it
   before you drop the field from `McpRegistryEntry`.
6. Checks after the change: `typecheck-templates -p ptah-extension-webview` (connectors-page.html,
   connector-detail.html, server-detail.html and the inline templates of server-source-host and
   connector-card-status). Scoped `verify` for shared, core, marketplace, chat, chat-ui, ui and
   webview-e2e-harness, plus the Electron and renderer projects.
