# Smithery retirement — parity inventory (Phase A)

Base: `origin/main` @ `979b493b10`. Read-only. Line-level detail is in the 3 slice files:
[inventory-backend.md](inventory-backend.md), [inventory-frontend.md](inventory-frontend.md),
[inventory-docs-apps.md](inventory-docs-apps.md). Orchestrator spot-checks: manifest path
(`smithery-installed-manifest.ts:33-37`), Google rows (`ptah-connectors.catalog.ts:527-585`),
`ConnectorOverrideSource` (`gateway/server-sources.ts:159-170`, only consumer is Smithery),
`scanPassed` in `brand-slugs.ts:241` (doc comment only).

## 1. What Smithery does in Ptah today

| # | Capability | Where today | Backing RPC / API | Decision |
|---|---|---|---|---|
| C1 | Smithery API key: save, status, remove | `smithery-surface.component.ts`; handlers `mcp-directory-rpc.handlers.ts:925-995`; slot `smithery.apiKey` (`provider-key-slots.ts:45`); dead def `settings-core/src/schema/smithery-schema.ts` | `setSmitheryApiKey`, `getSmitheryKeyStatus` | remove-proposed |
| C2 | Browse/search the Smithery catalog in Marketplace → Servers → Smithery | `smithery-surface.component.ts` (1592 lines); route `/marketplace/servers/smithery` (`marketplace.routes.ts`); nav item (`marketplace-nav.component.ts`) | `mcpDirectory:search/getDetails/getPopular` with `source:'smithery'` (handlers `:451-520,:879-905`); `SmitheryRegistrySource` | remove-proposed |
| C3 | Install / uninstall a hosted Smithery server (config form, profile) | same component; handlers `:1004-1151`; manifest `~/.ptah/smithery-installed.json`; slots `smithery.config.<serverKey>` | `resolveSmithery`, `installSmithery`, `uninstallSmithery`, `listSmitheryInstalled` | remove-proposed |
| C4 | Smithery account + connections list, connection status, browser setup with polling | `connector-links.store.ts` (Smithery half), connectors page, attention items; handlers `:1186-1372` | `smitheryAccount`, `listSmitheryConnections`, `smitheryConnectionStatus`, `openSmitherySetup`; `SmitheryConnectionsClient` (api.smithery.ai) | remove-proposed |
| C5 | Serve installed Smithery servers to every session/lane through the MCP gateway (one `smithery` namespace endpoint, tools `hubspot.search_contacts` etc.) | `SmitheryOverrideResolver` → `GatewayServerSources.connectorCandidates` (`server-sources.ts:334-353`); DI `di/register.ts:594-623` | gateway (internal) | remove-proposed |
| C6 | Connectors catalog cards "HubSpot via Smithery", "Exa Search via Smithery" (`kind:'smithery'`, need the API key) | `ptah-connectors.catalog.ts:917-938` | C3 + C4 | remove-proposed (direct `hubspot` oauth-app and `exa` oauth-dcr cards stay) |
| C7 | Connectors catalog cards "Gmail/Google Calendar/Drive/Docs/Sheets via Smithery" (`kind:'oauth-dcr'` to `server.smithery.ai`, Smithery's OAuth server, **no API key**) | `ptah-connectors.catalog.ts:527-585` | generic OAuth-DCR | **user decision D1** |
| C8 | Smithery results in agent tool `ptah_harness_search_mcp_registry` / `ptah.harness.searchMcpRegistry` when a key is set | `vscode-lm-tools/.../harness-namespace.builder.ts`, `ptah-api-builder.service.ts:145,1067`, `tool-description.builder.ts` | `SmitheryRegistrySource` | remove-proposed (tool keeps the official registry; `sources` has 1 entry) |
| C9 | Installed-servers list rows with origin `smithery`, removal kind `smithery` | `mcp-install.service.ts:115,487,747-774`; renderer `installed-mcp-removal.ts`, `provider-row.ts`, `server-ref.ts` | `mcpDirectory:listInstalled` | remove-proposed (union members `'smithery'` dropped) |
| C10 | Smithery-only setup machinery: setup polling, 5-min timeout + Retry, "Managed outside Ptah", `awaiting-setup`, `needs-input` status, `MCP_TWO_REQUEST_MS` | `connector-links.store.ts`, `connector-card-state.ts`, `connector-card-status.component.ts`, `featured-connectors.component.ts:50-53`, 3 templates | C4 | **user decision D4** |
| C11 | Docs: page `marketplace/smithery.md`, screenshot, sidebar entry, 6 linking pages | `apps/ptah-docs/**` | — | remove-proposed + redirect `/marketplace/smithery` → `/marketplace/` |
| C12 | Electron replay sanitizer allow-list (4 Smithery RPCs), Marketplace mount e2e allow-list, docs screenshot spec | `scenario-sanitizer.ts:206-209`, `marketplace.spec.ts:62,80`, `marketplace.shot.ts` | — | remove-proposed |

Not affected: `platform-cli` and `cli-engine` have no Smithery code; they change only through
`di/register.ts`. No CLI config file (`~/.claude.json`, codex `config.toml`, `.mcp.json`) ever
holds a Smithery entry (sessions reach it only through the gateway). No analytics event names
Smithery (only Sentry `errorSource` strings and logs, which go with the code). Renderer CSP has
no Smithery host. No `localStorage` key.

## 2. Files

**Delete (19 files):**
- `libs/backend/cli-agent-runtime/src/lib/mcp-directory/smithery-{registry.source,connection-resolver,connections.client,installed-manifest,override-resolver}.ts` + their 5 specs, `smithery-errors.ts`, `smithery-wire.constants.ts`
- `libs/backend/settings-core/src/schema/smithery-schema.ts`
- `libs/frontend/marketplace/src/lib/smithery-surface.component.ts` + spec
- `apps/ptah-docs/src/content/docs/marketplace/smithery.md`, `apps/ptah-docs/public/screenshots/marketplace-smithery.webp`, `apps/ptah-electron-e2e/src/docs-screenshots/marketplace.shot.ts`

**Edit (code):** `mcp-directory/index.ts`, `di/register.ts`, `gateway/server-sources.ts` (drop `smithery` dep, `ConnectorOverrideSource`, origin `'smithery'`), `gateway/gateway-tool-naming.ts` (dead `smithery-` prefix), `mcp-install.service.ts`, `mcp-registry-source.interface.ts`, `rpc-handlers/.../mcp-directory-rpc.handlers.ts` + `.schema.ts`, `vscode-lm-tools` harness namespace / api builder / tool description, `settings-core` schema index, `provider-key-slots.ts` (slot ids stay until cleanup code no longer needs them, see D2), shared `mcp-directory.types.ts`, `rpc.types.ts`, `rpc/host-source-registry.baseline.ts`, `ptah-connectors.catalog.ts`, and about 30 renderer files in `libs/frontend/{marketplace,core,chat,chat-ui}` + the webview e2e harness fixtures. Full list: slice tables B.

**Edit (comments/fixtures only, generic code kept):** `redact-mcp-url.ts` (generic URL-secret redaction), OAuth metadata discovery and its spec fixtures, gateway/upstream-client comments, `config-watcher` and `provider-key-slots` specs (kept as regression for non-auth slot events), session MCP status fixtures that use `smithery` only as a server name, `brand-slugs`, catalog-card doc comments.

**Keep unchanged:** `tools/mcp-bench/questions/7910f34cf/**` and `gate-baseline.json` (pinned to commit `7910f34cf`; a later repin regenerates them), `.ptah/specs/**` history, `e2e-final2.log`. `tools/ui-class-audit/baseline.json:597-604`: drop the stale entry.

**Renderer route fallback (new):** add `{ path: 'smithery', redirectTo: '' }` under `servers` in `marketplace.routes.ts` + spec. A persisted `ptahRoute` of `/marketplace/servers/smithery` otherwise opens a "Not found" server detail and counts as a successful restore (`initial-navigation.ts:169-174`).

## 3. What users lose

- Search and install of hosted Smithery servers; Smithery account and connection management.
- Every tool served from the `smithery` gateway endpoint disappears from all sessions and lanes on upgrade. Saved workflows that use names like `hubspot.search_contacts` must change.
- HubSpot and Exa "via Smithery" cards (direct cards stay). If D1 = remove: the one-click Google cards (Google then needs a user-created Google Cloud app).
- Smithery results in `ptah_harness_search_mcp_registry`.
- Docs page and its screenshot (old links redirect to the Marketplace overview).

## 4. Stored user data on upgrade

| Data | Location | If code is only deleted | Proposal |
|---|---|---|---|
| Smithery API key (live credential) | encrypted slot `ptah.auth.provider.smithery.apiKey` (Electron `<storageDir>/secrets.json`) | Orphaned credential at rest, forever | **D2**: one-time cleanup deletes it |
| Per-server config secrets (may hold credentials) | slots `smithery.config.<serverKey>` — cannot be enumerated; only the manifest lists the keys | Orphaned | **D2**: cleanup reads manifest keys, deletes each slot |
| Manifest | `~/.ptah/smithery-installed.json` (home, plaintext, no secrets) | Orphaned file, never read | **D2**: cleanup deletes it after the slots |
| Capability toggles keyed by a Smithery serverKey | capability store | Inert entries | Leave; document |
| Ptah-created connections in the user's Smithery account (`metadata.managedBy='ptah'`, may hold upstream OAuth grants) | remote, smithery.ai | Stay there, invisible to Ptah | **D3**: docs/release note tells users to remove them in the Smithery dashboard |
| OAuth records of the 5 Google "via Smithery" rows (if D1 = remove) | `mcp-oauth-installed.json` + `mcp.oauth.*` slots | Row stays connected, label falls back to the record name; tokens keep working while Smithery's host does | Keep (generic OAuth); user can disconnect |

Cleanup mechanism: no prefix-delete API exists, and `MigrationRunner` (`settings-core/src/migrations/runner.ts:20-49`) gets only `ptahDir`. Proposal: an idempotent startup task in `cli-agent-runtime` (`di/register.ts`, where `IAuthSecretsService` is already available), run on Electron and CLI: if the manifest exists, delete each `smithery.config.<key>` slot, then the manifest; always delete `smithery.apiKey` if present. Log one info line with counts, no secrets. Unit tests cover idempotence and a corrupt manifest. Slot-id constants move into this task.

## 5. Decisions for the user

- **D0 — Approve the removal scope** C1–C6, C8, C9, C11, C12 (recommended: yes).
- **D1 — The 5 Google "via Smithery" OAuth cards (C7).** They need no API key, but they depend on Smithery's host, which "completely changed". Recommended: **remove** them, because they are Smithery-hosted and can break at any time. Existing OAuth connections stay as generic OAuth rows. Alternative: keep them as plain OAuth-DCR cards.
- **D2 — Stored data.** Recommended: **one-time cleanup** of the API key, config secrets and the manifest (section 4). Alternative: leave orphans and document.
- **D3 — Remote Smithery connections.** Recommended: **do not call Smithery** (its API changed; network + key at upgrade is fragile). Docs note only. Alternative: best-effort remote delete during cleanup.
- **D4 — Smithery-only setup machinery (C10).** Recommended: **delete** it (no other provider uses it; touches 3 templates). Alternative: keep as dead generic code.
- **D5 — User notice.** Recommended: **no new UI**; the cleanup log line, docs redirect and PR/release note cover it. Alternative: a one-time toast when the cleanup finds a manifest.

## 6. Phase B plan (after approval)

One PR. Typecheck is green only when backend, shared and renderer change together, so all
batches land before the first commit of code.
1. **B1 backend** (`cli-agent-runtime`, `rpc-handlers`, `settings-core`, `vscode-lm-tools`, comment edits in `agent-sdk`, `platform-core`, `codex-runtime`) + cleanup task + tests.
2. **B2 shared + renderer** (`libs/shared`, `libs/frontend/{marketplace,core,chat,chat-ui,ui}`, `webview-e2e-harness`) + route redirect + specs.
3. **B3 docs/apps/tools** (docs pages + redirect, replay sanitizer, Marketplace e2e allow-list, screenshot spec, ui-class-audit baseline).
Verify: `npm run verify -- --related -p <changed>` and `-t lint,typecheck`, `typecheck-templates -p ptah-extension-webview`, scoped checks for `ptah-electron`, `platform-cli`, `cli-engine`. Then live Electron `lane MCP parity` e2e: gateway tools still list and call. Independent cross-family code-logic review on `git diff main...HEAD`.
