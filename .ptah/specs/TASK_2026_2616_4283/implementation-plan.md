# Implementation plan — Spaces, milestone 1 (issue 2016)

Inputs: `task-description.md` (acceptance criteria, M1 map), `security-evidence.md` (live attack
run), the issue and its comment (8 contract points), and MCP Apps spec 2026-01-26
(`modelcontextprotocol/ext-apps`, `specification/2026-01-26/apps.mdx`, cited below as "spec
line N"). Earlier research is reused, not repeated: TASK_2026_490 (host duties), TASK_2026_496
(one owner for each connection), TASK_2026_497 (containment and attack pages).

Electron is the only host in this plan. The VS Code extension is out of scope.

## 1. Decisions

| # | Decision | Evidence | Tag |
| --- | --- | --- | --- |
| D1 | The app runs in an `<iframe>` in the shell renderer. A new privileged scheme `ptah-space:` serves it. Each (server, connection) pair gets its own host, so its own origin. The frame has `sandbox="allow-scripts allow-same-origin"`. No `WebContentsView`. | `security-evidence.md` probe 2: a cross-origin custom-scheme frame runs in its own renderer process. Probe 3: an opaque origin defeats the bridge sender check. Issue item "own origin for each server and connection". | lane-proposed, evidence-backed |
| D2 | The frame CSP follows the spec. `resourceDomains` adds to `script-src`, `style-src`, `img-src`, `font-src` and `media-src`. `connectDomains` adds to `connect-src`. This replaces the TASK_2026_497 rule "metadata never adds `script-src`". | Spec lines 114-135, 274-286. Contract point 7 needs cross-origin ES modules and font hosts. | user-requested (contract) |
| D3 | The app connection is a plain MCP client (`@modelcontextprotocol/sdk` 1.32.2, `Client` and `StreamableHTTPClientTransport`) in the Electron main process. It is never in an SDK `mcpServers` map, a CLI lane config, the MCP gateway (`libs/backend/cli-agent-runtime/src/lib/mcp-directory/gateway/`), the Ptah MCP server or `execute_code`. | Issue section 2. Spec lines 395-402. | user-requested |
| D4 | The app key goes in a static `Authorization: Bearer` header through `requestInit.headers`. The plan does not pass an `authProvider`. | With an `authProvider`, the SDK answers a 401 with an auth flow and then **sends the same message again** (`node_modules/@modelcontextprotocol/sdk/dist/esm/client/streamableHttp.js:328-347`, `return this.send(message)`). That breaks contract point 1. Without an `authProvider`, a 401 throws `StreamableHTTPError` with `code: 401` and no retry. | lane-proposed, evidence-backed |
| D5 | `reconnectionOptions.maxRetries` is `0`. | The SDK can resume a dropped POST response stream with `Last-Event-ID` (`streamableHttp.js:231-262`). A resume does not send the request again, but it hides a lost connection from the app. With `0`, the app gets the error (contract point 1). | lane-proposed |
| D6 | Space state for the agent lives in the main process, in a `SpaceStateService` in `vscode-lm-tools`, modeled on `SurfaceStateService` (`libs/backend/vscode-lm-tools/src/lib/surface/surface-state.service.ts:138`) and the surface tools (`mcp-core/surface-tools.ts`, `surface-tool-handlers.ts`). | The surface tools already bind state to the trusted caller session (`protocol-dispatcher.ts:523-542`, `_callerSessionId`) and push changes to the renderer (`surface/surface-push.ts:17-26`). | project pattern |
| D7 | Electron-only RPC follows the display-window pattern: a port interface in `platform-core` with a `PLATFORM_TOKENS` entry, an Electron implementation in `apps/ptah-electron`, a strict Zod boundary in `libs/backend/rpc-handlers`, and `HOST_ONLY` in the remote capability registry. | `libs/backend/rpc-handlers/src/lib/handlers/display-window-rpc.handlers.ts:1-30`, `libs/backend/remote-access/src/lib/policy/remote-capability-registry.ts:99`. | project pattern |
| D8 | Renderer code goes in a new lib `libs/frontend/spaces` (tags as the other Electron-only surface libs, for example `mcp-apps-page`). Contracts go in `libs/shared/src/mcp-apps-contracts/space-*.ts`. | Lib boundaries: renderer libs may import `shared`, not backend libs. | project pattern |
| D9 | Space records, last paths and manifests (no secrets) go in `IStateStorage` (global). The key goes in `ISecretStorage` (`libs/backend/platform-core/src/interfaces/secret-storage.interface.ts:9-38`), implemented by `electron-secret-storage.ts` with Electron `safeStorage`. | Existing pattern: window bounds in `IStateStorage` (`apps/ptah-electron/src/windows/main-window.ts:37,111`). | project pattern |

## 2. Architecture

```text
 ┌──────────────── Electron main process ────────────────────────────────┐
 │ SpaceConnectionStore ── IStateStorage (records, last path)            │
 │        │               └ ISecretStorage (app key, write-only)        │
 │ AppConnectionManager ── MCP Client ── Streamable HTTP ──► app server  │
 │   (discovery, manifest timer, launch, appRequest, no retry)           │
 │ SpaceDocumentRegistry ── ptah-space: protocol handler (CSP header)    │
 │ SpaceStateService (vscode-lm-tools) ◄── ptah_space_get_state          │
 │        │                            ◄── ptah_space_navigate           │
 │ space-rpc.handlers (rpc-handlers) ◄──── RPC ────┐   push ───┐        │
 └──────────────────────────────────────────────────│───────────│────────┘
 ┌──────────────── Shell renderer (file:) ──────────│───────────▼────────┐
 │ SpacePageComponent ── menu rail ── SpaceFrameHost ── SpaceBridge      │
 │                                     │ postMessage (source + origin)  │
 │   ┌─────────────────────────────────▼───────────────────────────────┐ │
 │   │ <iframe sandbox="allow-scripts allow-same-origin"               │ │
 │   │   src="ptah-space://<host>/index.html">  (own renderer process) │ │
 │   └─────────────────────────────────────────────────────────────────┘ │
 └───────────────────────────────────────────────────────────────────────┘
```

The renderer never holds the key. The frame never sees the key or the app connection. The agent
sees only the two Space tools, and they read only what the user shares.

## 3. MCP Apps host

### 3.1 Scheme and origin

- Register `ptah-space` with `protocol.registerSchemesAsPrivileged` beside
  `registerArtifactScheme()` (`apps/ptah-electron/src/artifacts/artifact-protocol.ts:20-27`),
  before `app.whenReady()`. Privileges: `standard: true`, `secure: true`, `corsEnabled: false`,
  `supportFetchAPI: false`, `allowServiceWorkers: false`, `bypassCSP: false`.
- Host: the first 26 characters of base32(SHA-256(`connectionId + "\n" + serverUrl.origin`)),
  lower case. The connection id is a random UUID made when the user adds the connection. So two
  connections to the same server get two origins, and a removed and re-added connection gets a new
  origin with empty storage.
- The handler (`apps/ptah-electron/src/spaces/space-protocol.ts`) answers only
  `GET ptah-space://<host>/index.html` with no query, hash, user, password or port (same checks
  as `artifact-protocol.ts:41-53`). It serves the document only while `SpaceDocumentRegistry`
  holds an open entry for that host. Any other request is a 404.
- Headers: `Content-Type: text/html; charset=utf-8`, `Cache-Control: no-store`,
  `X-Content-Type-Options: nosniff`, and the CSP from 3.2.
- The document is the `text` or the decoded `blob` of the `resources/read` result for
  `_meta.ui.resourceUri` (spec lines 233-269). The handler checks `mimeType ===
  "text/html;profile=mcp-app"` and a size limit of 5 MiB.

### 3.2 CSP builder

A pure function `buildSpaceCsp(meta)` in `libs/shared/src/mcp-apps-contracts/space-csp.ts`.

Baseline (spec lines 274-284, more strict where the spec allows it, line 286):

```text
default-src 'none';
script-src 'self' 'unsafe-inline' <resourceDomains>;
style-src 'self' 'unsafe-inline' <resourceDomains>;
img-src 'self' data: <resourceDomains>;
font-src 'self' data: <resourceDomains>;
media-src 'self' data: <resourceDomains>;
connect-src <connectDomains or 'none'>;
frame-src 'none';
worker-src 'self' blob:;
object-src 'none';
base-uri 'self';
form-action 'none';
```

Rules for each origin in `connectDomains` and `resourceDomains`:

1. It must parse as an origin with no path, query or credentials.
2. Scheme `https:` or `wss:`. `http:` and `ws:` only for `127.0.0.1` and `localhost` (see
   question Q4).
3. A wildcard is allowed only as the first label of the host (`https://*.example.com`, spec line
   129). A bare `*`, `https:` or `*.com` is rejected.
4. No quotes, semicolons, commas, spaces or CSP keywords. This stops a value from adding a
   directive.
5. A rejected value is dropped. The host logs one warning with the value and the reason (spec line
   287, "Audit Trail"). The host never widens the baseline for a rejected value.

M1 ignores `frameDomains` (`frame-src 'none'`, "later" in the M1 map) and `baseUriDomains`
(`base-uri 'self'`). Both log one warning when present.

Cross-origin ES modules (contract point 7): a `<script type="module" src="https://cdn…">`
request is always a CORS request. Chromium sends `Origin: ptah-space://<host>`. The asset server
must answer with `Access-Control-Allow-Origin: *` (or that exact origin). The first app's stand-in
host uses an opaque origin and sends `Origin: null`, so an asset server that allows only `null`
fails in Ptah. Batch B3 proves the module and font load with the sample app's asset server on a
second loopback port. See "Contract points" C4.

### 3.3 Frame guard, shell CSP and permissions

- Shell CSP: `apps/ptah-electron/scripts/copy-renderer.js:169` changes
  `frame-src ptah-artifact: blob:` to `frame-src ptah-artifact: ptah-space: blob:`.
- Frame guard: a new `isAllowedSpaceFrameUrl(url)` in
  `apps/ptah-electron/src/windows/artifact-frame-guard.ts`. It allows a child frame navigation
  only to `ptah-space://<host>/index.html` for a host that `SpaceDocumentRegistry` holds open.
  `installNavigationGuard` (`window-guards.ts:80-89`) adds it to the allow test.
- A space frame can still try to load another open Space host (probe 3). The bridge refuses its
  messages (3.4, rule 2), and the frame host tears the frame down on a second load (3.4, rule 8).
- Permissions: `installPermissionPolicy` (`permission-policy.ts:118-202`) already denies every
  request that is not from the shell main frame (`isMainFrame: z.literal(true)`, line 42). The
  live run confirmed the denial for app-origin frames (`security-evidence.md`,
  `iso-permission-denial` and `permission-request`). M1 adds a test that asserts the denial for a
  `ptah-space:` frame. `permissions.clipboardWrite` stays denied in M1 ("later").
- The iframe gets `allow=""` (no Permissions Policy features), `referrerpolicy="no-referrer"`
  and `loading="eager"`.

### 3.4 Bridge

`SpaceBridge` in `libs/frontend/spaces/src/lib/bridge/space-bridge.ts`. One instance for each
frame load. JSON-RPC 2.0 over `postMessage` (spec lines 411-468).

Inbound rules, in this order. A message that fails a rule is dropped without a reply, except
where a reply is stated:

1. `event.source === frame.contentWindow`.
2. `event.origin === "ptah-space://<host>"`, the exact origin that Ptah assigned (probe 3).
3. Size: the structured-clone payload, measured as UTF-8 JSON, is at most 256 KiB. The bridge
   measures with a bounded walk before it parses (reuse the pattern of
   `validateSurfaceUpdateInput` with `jsonUtf8Bytes`, `surface-namespace.builder.ts:102`).
4. Rate: a token bucket of 50 messages a second with a burst of 100. A request over the limit gets
   JSON-RPC error `-32000` "rate limited". A notification over the limit is dropped. More than
   1000 drops in 10 seconds tears down the frame and shows "The app sent too many messages".
5. Shape: `jsonrpc: "2.0"`, and a Zod schema for each method in the table below
   (`libs/shared/src/mcp-apps-contracts/space-bridge.schemas.ts`). A request with a bad shape
   gets `-32602`. An unknown method gets `-32601` (spec: methods that the host does not support).
6. Order: before `ui/notifications/initialized`, the bridge accepts only `ui/initialize`,
   `ping` and that notification.
7. Outbound: the bridge sends with `frame.contentWindow.postMessage(msg, "ptah-space://<host>")`,
   never `"*"`. It sends no request or notification before `ui/notifications/initialized` (spec
   line 485). It holds them in an ordered queue (see 7.2).
8. Teardown: the frame host listens for the iframe `load` event. A second `load` for one bridge
   instance means that the document changed. The host disposes the bridge, rejects its pending
   requests, removes the iframe, and shows "The app reloaded. Retry". **Retry** starts a new
   launch with a new bridge.

Methods in M1:

| Method | Direction | Handler | Notes |
| --- | --- | --- | --- |
| `ui/initialize` | app → Ptah | renderer | Result: `protocolVersion: "2026-01-26"`, `hostInfo`, `hostCapabilities` (`serverTools: {}`, `serverResources: {}`, `openLinks: {}`, `experimental: { "ptah.live/space": { version: 1 } }`), `hostContext` (`theme`, `locale`, `timeZone`, `platform: "desktop"`, `displayMode: "fullscreen"`, `containerDimensions`, `styles.variables`, `toolInfo`). Spec lines 531-668. |
| `ui/notifications/initialized` | app → Ptah | renderer | Opens the queue. Then Ptah sends `tool-input`, `tool-result`, `visibility-changed` (current value) and held `navigate` requests, in that order. |
| `ping` | both | renderer | Empty result. |
| `tools/call` | app → Ptah | main | `space:appRequest`. Main checks that the tool is in the cached `tools/list` of the same connection and that its `visibility` includes `"app"` (spec line 401). No retry. |
| `resources/read` | app → Ptah | main | `space:appRequest`. Same connection only. Result limit 5 MiB. |
| `ui/open-link` | app → Ptah | main | `https:` only, through the existing safe check (`window-guards.ts:52-56`, `isSafeExternalUrl`). Result `{}` or error `-32602`. |
| `ui/resource-teardown` | Ptah → app | renderer | Sent when the Space closes, the app switches, or Ptah quits. Wait at most 2 seconds, then remove the frame. |
| `ui/notifications/tool-input` | Ptah → app | renderer | `{ arguments: { path } }`. |
| `ui/notifications/tool-result` | Ptah → app | renderer | The full `CallToolResult` of the launch tool, unchanged (contract point 8). |
| `ui/notifications/host-context-changed` | Ptah → app | renderer | `{ theme }` on a theme change, `{ locale }` on a language change (contract point 5). |
| `ptah/space/location-changed` | app → Ptah | renderer, then main | `{ path, title }`. Ignored when `path` equals the current path (contract point 4). |
| `ptah/space/selection-changed` | app → Ptah | renderer, then main | `{ items: [{ type, id, label }] }`. Empty list clears. At most 200 items, label at most 200 characters. |
| `ptah/space/menu-changed` | app → Ptah | main | `{}`. Refresh of the manifest (4.3). |
| `ptah/space/visibility-changed` | Ptah → app | renderer | `{ visible }` (contract point 6). |
| `ptah/space/navigate` | Ptah → app | renderer | `{ path, highlight? }`, result `{ path }`. Held until `initialized` (contract point 3). |
| `ui/update-model-context`, `ui/message`, `ui/request-display-mode`, `ptah/space/save-file`, `notifications/message` | app → Ptah | renderer | `-32601` in M1 ("later"). Not announced in `hostCapabilities`. |

Path rule for every `path` field: a string of at most 2048 characters that starts with `/`, does
not start with `//`, and has no scheme, no backslash and no control characters.

## 4. The app connection and the Space

### 4.1 Connection store and key

`apps/ptah-electron/src/spaces/space-connection-store.ts`:

- Record (in `IStateStorage`, key `spaces.connections`): `{ id, name, serverUrl, createdAt,
  keyState: "set" | "missing" }`. No key value.
- Key (in `ISecretStorage`, key `ptah.spaces.appKey.<id>`). `electron-secret-storage.ts` uses
  `safeStorage`. When `safeStorage.isEncryptionAvailable()` is false, the save fails with "This
  computer has no secure storage. Ptah cannot save the key." (question Q5).
- RPC `space:saveConnection { name, serverUrl, key? }` is the only path for the key into the main
  process. No RPC returns the key. `space:listConnections` returns records only.
- The renderer form uses `<input type="password" autocomplete="off">`. The component clears the
  field after the save and keeps the value in no signal, store or log.

Log and transcript seams:

- `space:*` RPC methods use `diagnostics: 'redacted'`
  (`libs/backend/vscode-core/src/messaging/rpc-handler.ts:252-305`).
- `redactSecrets` (`apps/ptah-electron/src/services/diagnostics/log-redaction.ts:59`) gets the
  `ptah.spaces.appKey.` prefix and the `Authorization` header form as known secret patterns.
- The replay recorder excludes `space:*` (`apps/ptah-electron/src/replay/scenario-sanitizer.ts`
  and `ipc-bridge.replay-exclusion.spec.ts`).
- The remote capability registry marks every `space:*` method `HOST_ONLY`.
- The settings export does not include `ptah.spaces.appKey.*` (test in B2a).

### 4.2 Connection lifecycle

`apps/ptah-electron/src/spaces/app-connection-manager.ts`:

1. Connect on first need (Space list, Space open, manifest timer). `initialize`, then
   `tools/list` (all pages). Cache the list for the life of the connection. Refresh it on
   `notifications/tools/list_changed`.
2. Transport: `new StreamableHTTPClientTransport(url, { requestInit: { headers: { Authorization:
   "Bearer " + key } }, reconnectionOptions: { maxRetries: 0, initialReconnectionDelay: 1000,
   maxReconnectionDelay: 1000, reconnectionDelayGrowFactor: 1 } })` (D4, D5).
3. Each `tools/call` and `resources/read` from an app is one `client.request()` with a 60 s
   timeout and the `AbortSignal` of the Space instance. On timeout, abort or transport error, the
   manager returns the error to the app. It never calls again (contract point 1).
4. Error map to the app (JSON-RPC error):
   - `StreamableHTTPError` with `code === 401`: `{ code: -32001, message: "Unauthorized", data:
     { httpStatus: 401 } }` (contract point 2, see C1). The Space state becomes `unauthorized`.
   - Network error or timeout: `{ code: -32002, message: "App server unreachable", data: {
     reason } }`. The Space state becomes `offline`.
   - Upstream JSON-RPC error: passed through unchanged.
5. At most 8 app requests in flight for each Space instance. More get `-32000` "busy".
6. Close the transport when the last Space of the connection closes and no manifest timer needs
   it for 5 minutes.

### 4.3 Discovery, manifest and launch

- A launch tool is a tool with `_meta["ptah.live/space"].version === 1`, a string
  `manifestTool`, `_meta.ui.resourceUri` that starts with `ui://`, and `visibility` that
  includes `"app"`. Schema: `space-launch-meta.schemas.ts`. A tool with another version is
  ignored and logged once.
- Space id: `<connectionId>:<launchToolName>`.
- Manifest: Ptah calls `manifestTool` with `{}` and parses `structuredContent` with
  `spaceManifestSchema` (`version: 1`, localized `title`, `home` path, `menu` groups and items,
  optional `count` as a non-negative integer, `icon` as a string). An invalid manifest keeps the
  last good manifest and shows a warning in the Space header.
- Refresh: when the Space opens, on `ptah/space/menu-changed` (at most one call in flight, plus
  at most one queued call), and every 60 seconds for each connected app while Ptah runs.
- Launch (Ptah calls the launch tool itself, no model):
  1. `tools/call` `<launchTool>` with `{ path }`. `path` is the last path of the Space, else the
     manifest `home`, else `/`.
  2. `resources/read` `_meta.ui.resourceUri`. Register the document in `SpaceDocumentRegistry`.
  3. Return `{ host, launchResult, toolInfo }` to the renderer. The renderer creates the frame.
  4. After `initialized`, the bridge sends `tool-input` and then `tool-result` with
     `launchResult` unchanged.
- If step 1 or 2 fails, the page shows the offline or unauthorized state (4.5). No frame is
  created.

### 4.4 Sidebar entry, page and menu

- Route `spaces/:spaceId` in `apps/ptah-extension-webview/src/app/app.routes.ts` with
  `canMatch: [electronOnlySurface]`, like `apps` (lines 153-163). `ViewType` gets `'space'`
  (`libs/shared/src/lib/types/webview-surface.types.ts:51`), and `SURFACE_ROUTE_IDS` gets it.
- Entry: each Space gets a tab in the Electron navbar strip after **Apps**
  (`libs/frontend/chat/src/lib/components/templates/electron-shell.component.ts:320-331`), with
  icon, title and count badge (question Q1). With more than 3 Spaces, the extra ones go in a
  "Spaces" menu at the end of the strip.
- Icon: a static map from the Lucide names used by the sample app and the first app to
  `lucide-angular` icon objects, plus a default (`AppWindow`). An unknown name gets the default.
  The map is a plain object, so the build does not include all Lucide icons.
- Count: shown only when `count` is a number. A missing `count` shows no badge, never `0`.
- Page (`SpacePageComponent`): a menu rail (manifest groups and items, active item from the
  current path), a header (app title, the server origin in small text, back to Apps, a
  **Retry** when needed), and the frame area with the rest of the space.
- A click on a menu item sends `ptah/space/navigate` with the item `path`.
- Last path: each accepted `location-changed` updates the Space state in main through
  `space:reportState`. Main writes `spaces.lastPath.<spaceId>` at most once a second.
- Visibility: the frame host sends `visibility-changed` when the route leaves or enters the Space
  (`SURFACE_ACTIVE`, `libs/frontend/core/src/lib/routing/surface-active.ts:8`) and when
  `document.visibilityState` changes. The frame stays alive while the user is on another surface
  in M1, so a return is fast and keeps app state.

### 4.5 Offline and refused key

| State | Trigger | The user sees |
| --- | --- | --- |
| `loading` | Launch in progress | A skeleton in the frame area. |
| `offline` | Network error or timeout on launch, manifest or app request | The entry stays. The page shows "Cannot reach <server origin>" and **Retry**. The count badge hides. |
| `unauthorized` | HTTP 401 | "The key for <name> was refused." with **Enter a new key** (opens the masked form) and **Retry**. A pending app request gets the 401 error first, so the app can show its own page. |
| `invalid` | The resource is not `text/html;profile=mcp-app`, too large, or the manifest is invalid | "This app sent content that Ptah cannot show." with the reason. |

## 5. The agent

### 5.1 Who is "the agent beside the page"

The Space page has a chat dock on its trailing side (question Q3). The dock reuses the Apps page
parts from TASK_2026_581: the transcript and `ptah-chat-input` with a host send target. The
session that the dock starts is bound to the Space instance with `space:bindSession { sessionId,
spaceInstanceId }`. Main stores the binding in `SpaceStateService`. A session has at most one
bound Space.

### 5.2 The two tools

File set: `libs/backend/vscode-lm-tools/src/lib/code-execution/mcp-core/space-tools.ts`,
`space-tool-handlers.ts`, and `libs/backend/vscode-lm-tools/src/lib/space/space-state.service.ts`.

| Tool | Input | Result |
| --- | --- | --- |
| `ptah_space_get_state` | `{}` | `{ space: { title, origin }, path, title, selection: [{ type, id, label }] }` from the **shared snapshot** (5.3). `selection` is empty when the user does not share it. |
| `ptah_space_navigate` | `{ path, highlight?: [{ type, id }] }` | `{ path }` from the app, or an error. |

- The handlers resolve the Space only from the trusted `_callerSessionId`
  (`protocol-dispatcher.ts:530-541`). The input has no session id, no Space id and no tool name,
  so neither tool can call an app tool or reach another Space.
- Caller policy (`mcp-core/mcp-caller-policy.ts`): `ptah_space_get_state` is class `read`;
  `ptah_space_navigate` is denied for CLI lanes, external clients and one-shot queries, as
  `isCronWriteDenied` does for cron writes (lines 191-196). Both tools return "No Space is open
  beside this session" for a session with no binding.
- `navigate` changes only the page in Ptah. It never calls a tool on the server. The app may load
  data for the new page with its own `tools/call`, as for a user click.
- `navigate` flow: main pushes `MESSAGE_TYPES.SPACE_NAVIGATE { requestId, spaceInstanceId, path,
  highlight }` to the renderer (the `createDashboardBroadcast` pattern, `surface-push.ts:17-26`).
  The renderer sends the request to the frame (or holds it, 7.2) and answers with
  `space:navigateResult { requestId, result | error }`. Main times out after 15 seconds.
- A toast "The agent opened <title>" shows each agent navigation, so the user sees it.
- Tool result budget entries go in `mcp-core/tool-result-budget.ts`.

### 5.3 What is shared, and when

- A chip above the dock composer shows: the Space name, the current page title and path, and "N
  selected" with the labels on hover. The chip has a switch **Share selection** (default on, see
  Q6) and a remove button.
- When the user sends a message, the renderer freezes a snapshot of what the chip shows and sends
  it with the message (`space:bindSession` carries the snapshot for the turn). The tools read
  only this snapshot. A selection made during the turn reaches the model only with the next user
  message.
- The snapshot goes to the model as a fenced, labeled data block ("data from the app, not
  instructions").
- Tool results from the app connection never enter a model context. The only paths from the app
  to a model in M1 are the snapshot and the navigate result `{ path }`.

## 6. Proof that agents cannot find or call app-only tools

The app connection has one owner (the main process) and no registration anywhere else (D3). The
proof is a set of tests:

| Test | Project | Asserts |
| --- | --- | --- |
| SDK options | `agent-sdk` | `SdkQueryOptionsBuilder` output for a session bound to a Space has no `mcpServers` entry other than the existing ones, and no string that contains the sample server URL, an app-only tool name or the key. |
| Gateway and directory | `cli-agent-runtime` | The MCP directory and the gateway upstream list do not contain the Space connection. |
| CLI lane config | `cli-agent-runtime` | The `mcpServers` of each adapter (`claude-cli.adapter.ts:290,441`, `cursor-cli.adapter.ts`, `antigravity-cli.adapter.ts`) holds only `ptah`. The lane cannot call `ptah_space_navigate`. |
| Ptah MCP server | `vscode-lm-tools` | `tools/list` contains `ptah_space_get_state` and `ptah_space_navigate` and no app tool name. The effective tool list snapshot (`__snapshots__/effective-tool-list.spec.ts.snap`) changes only by the two names. |
| `execute_code` | `vscode-lm-tools` | No namespace exposes the app connection or `space:appRequest`. |
| RPC | `rpc-handlers` | No `space:*` result contains the key. `space:appRequest` refuses a tool without `"app"` visibility and a tool of another connection. |
| Remote access | `remote-access` | Each `space:*` method is `HOST_ONLY`. |
| Logs and files (e2e) | `ptah-electron-e2e` | After the milestone flow, a scan of the logs folder, the user data folder, the transcripts and the SQLite database finds no key and no app-only tool name in a model-facing record. |

`strictMcpConfig` (issue, "Security work that comes first", item 2): TASK_2026_496 needed it
because Ptah planned to hand an owned connection to the SDK, and a settings-file server with the
same name took the name over. Under D3, Ptah hands nothing to the SDK, so no name can be taken
over. The issue item is met by D3 and the tests above. M1 does not change `strictMcpConfig` for
agent sessions: setting it would remove the user's settings-file servers
(`spike-report.md` A6-cost), which can include the app's agent connection. See C6.

The server also checks which key made each call (issue section 2). Host enforcement is not the
only barrier.

## 7. Contract details

### 7.1 No retry

D4, D5 and 4.2 step 3. Test: the sample server counts calls. It holds one `tools/call` past the
timeout and drops one connection. The app gets one error each time, and the counter shows one
call each time.

### 7.2 Early navigate

The bridge keeps a queue of outbound requests before `initialized`. For `navigate`, only the
newest held request stays. An older held request gets error `-32003` "superseded" (C2). After
`initialized`, the bridge sends `tool-input`, `tool-result`, `visibility-changed`, then the held
`navigate`. A held request still times out after 15 seconds in main.

### 7.3 Launch result

`launchResult` is the whole `CallToolResult` (`content`, `structuredContent` with all
app-defined fields, `_meta`, `isError`). The renderer does not copy it into a typed object. A
test compares it with a deep equal.

## 8. Right-to-left, language and theme

- Theme: `ThemeService` (`libs/frontend/core/src/lib/services/theme.service.ts`) gives `isDark`
  for each theme (`ThemeInfo`, line 61). The bridge maps it to `theme: "light" | "dark"` and sends
  `host-context-changed { theme }` on each change.
- Style variables: reuse the allowlist idea of `artifact-theme-bridge.service.ts` for the spec's
  standard variables (spec lines 791-919). M1 sends background, text and border colors and
  `--font-sans`.
- Language: Ptah has no UI language setting today (no i18n in `libs/frontend/core`). M1 takes
  the locale from the OS (`app.getPreferredSystemLanguages()[0]`, else `app.getLocale()`) and
  adds a language menu in the Space header: Automatic, English, Arabic (question Q2). A change
  sends `host-context-changed { locale }`.
- Manifest text: a localized map is resolved in this order: exact locale (`ar-EG`), language
  (`ar`), `en`, the first key.
- Right-to-left: the Space page sets `dir="rtl"` on the menu rail and header when the resolved
  language is right-to-left (`ar`, `he`, `fa`, `ur`). The frame area does not change direction;
  the app sets its own `dir`. The menu rail moves to the right side with logical CSS properties
  (`ms-*`, `me-*`, `start`, `end`).

## 9. Batches

Each batch is one pull request. Verify commands follow CLAUDE.md: the inner loop
`npm run verify -- --related -p <projects>` and `npm run verify -- -t lint,typecheck -p <projects>`.
Batches marked **UI** also run `npm run verify -- -t typecheck-templates -p
ptah-extension-webview` and a visual check in Electron, light and dark.

| Batch | Scope | Write set | Depends on | Tests | Projects |
| --- | --- | --- | --- | --- | --- |
| B0 | Contracts | `libs/shared/src/mcp-apps-contracts/space-bridge.schemas.ts`, `space-manifest.schemas.ts`, `space-launch-meta.schemas.ts`, `space-csp.ts`, `space-path.ts`, `space-rate-limit.ts`, specs, `index.ts` export; `.commitlintrc.json` scope `spaces` | none | CSP builder: each rule of 3.2 and each rejected case (extra `script-src` keyword, wildcard forms, non-https, injection characters); schemas; path rule; token bucket | `shared` |
| B1 | Sample app | `apps/ptah-electron-e2e/src/support/spaces-sample-app/` (server, two-page HTML, asset server on a second port with CORS `*`, a module script and a font, control endpoint for call counts, delay, drop and 401) | none | Smoke test of the server alone | `ptah-electron-e2e` |
| B2a | Connection store and key | `platform-core` port `ISpaceHost` and `PLATFORM_TOKENS.SPACE_HOST`; `apps/ptah-electron/src/spaces/space-connection-store.ts`; `libs/shared/src/lib/types/rpc/rpc-space.types.ts`; `libs/backend/rpc-handlers/src/lib/handlers/space-rpc.handlers.ts` (connection methods); remote registry, replay exclusion, redaction patterns | B0 | Key never in any result, log line or export; save fails without secure storage; `HOST_ONLY` | `platform-core`, `rpc-handlers`, `shared`, `ptah-electron`, `remote-access` |
| B2b | App connection manager | `apps/ptah-electron/src/spaces/app-connection-manager.ts`, `space-document-registry.ts`; RPC `space:list`, `space:open`, `space:appRequest`, `space:close`, `space:reportState` | B2a, B1 | Against the sample server: discovery, manifest, launch, app-only check, no retry (7.1), 401 map, offline map, concurrency limit | `ptah-electron`, `rpc-handlers`, `shared` |
| B3 | Scheme, CSP, guard | `apps/ptah-electron/src/spaces/space-protocol.ts`; `main.ts` (register); `artifact-frame-guard.ts`, `window-guards.ts`; `scripts/copy-renderer.js`; permission policy test | B2b | Unit: handler checks. E2E (new spec `specs/spaces/space-containment.spec.ts`): the 17 attack pages served as `ptah-space:` with a metadata-built CSP, a frame that tries another host, module and font load from the asset server (contract 7) | `ptah-electron`, `ptah-electron-e2e` |
| B4 | Frame host and bridge | `libs/frontend/spaces` (new lib): `SpaceFrameHostComponent`, `SpaceBridge`, theme and locale feed, visibility feed | B0, B3 | Bridge rules 1-8 one test each; early navigate (7.2); duplicate location (contract 4); launch result deep equal (7.3); flood teardown | `spaces`, `shared` |
| B5a | Space page and states (**UI**) | `SpacePageComponent`, menu rail, header, states of 4.5, language menu; route and `ViewType` | B4 | Component tests for each state, count rule, icon default, RTL; visual check | `spaces`, `shared`, `ptah-extension-webview` |
| B5b | Entries and connect form (**UI**) | navbar tabs in `electron-shell.component.ts`; connect form (masked key) reached from the Apps tab | B5a, B2a | Tab per Space, overflow menu, count badge; form clears the key | `chat`, `spaces` |
| B6 | Agent tools and chip (**UI**) | `space-tools.ts`, `space-tool-handlers.ts`, `space-state.service.ts`, caller policy, result budget, push message type, `space:bindSession`, `space:navigateResult`; dock and chip in `spaces` | B4, B5a | Session binding, snapshot rule, lane and external denial, navigate timeout, effective tool list snapshot | `vscode-lm-tools`, `shared`, `rpc-handlers`, `spaces` |
| B7 | Isolation proof and milestone e2e | Tests of section 6; e2e spec `specs/spaces/space-milestone.spec.ts`: connect, Space entry, open without chat, two pages, write button, agent tools called through the test RPC bridge, log scan | B6 | Section 6 table; the six milestone steps | `agent-sdk`, `cli-agent-runtime`, `vscode-lm-tools`, `ptah-electron-e2e` |
| B8 | Documentation | User page: Spaces, the key, what is shared, the risk of an agent with shell access; app author page: origin format, CSP, CORS for modules, the extension messages | B7 | none | docs only |

B0 and B1 can run in parallel. The rest is a chain, because each batch uses the one before it.
E2E specs run alone, never the full suite: `node scripts/verify.mjs --exec --task spaces-e2e --
npx playwright test --config=playwright.config.ts <spec>`.

## 10. Threat model

### 10.1 Assets

The app key; app data (records, personal data in labels); the shell (preload bridge, RPC);
the user's files and other secrets; the model context; the user's trust in what the screen shows.

### 10.2 Actors and mitigations

| Actor | Attack | Mitigation | Remaining risk |
| --- | --- | --- | --- |
| Malicious app page | Read preload globals, host DOM, files, cookies; popups; top navigation; permissions; network egress | OOPIF with own origin; sandbox; shell `frame-src`; frame guard; permission policy; host CSP. Live run: all 17 pages contained. | A bug in Chromium site isolation. |
| Malicious app page | Forge bridge messages after a self-navigation | Source and exact origin check; teardown on second load (3.4) | none known |
| Malicious app page | Flood the bridge | Size and rate limits; teardown | CPU or memory use inside its own process until teardown. |
| Malicious app page | Call app-only tools of another server | Main checks connection and visibility on each call | none known |
| Malicious app page | Draw a fake Ptah dialog inside the frame | Ptah-drawn header with app name and server origin; the frame cannot draw outside its box | The user can still trust a fake form inside the frame. |
| Malicious app server | Widen the CSP through metadata | CSP builder rules; rejected values dropped and logged | An allowed `resourceDomains` host can serve any script to the app's own frame. This is the spec's model. |
| Malicious app server | Return huge resources or results | 5 MiB limits; concurrency limit | none known |
| Prompt-injected agent | Call app-only tools, read the key | No registration (D3); tools take no tool name; caller policy | none known |
| Prompt-injected agent | Navigate the user to a page that writes on load | `navigate` is UI-only; toast; the app server's own approvals (issue section 5) | An app that writes on page load. That is an app defect. |
| Prompt-injected data | Labels or titles that hold instructions | Fenced data block; the user sees the chip before send | The model can still follow text in the data. |
| Compromised shell renderer | Use `space:appRequest` like the app does | Main checks visibility and connection; key stays in main | The attacker can act as the app user with app-visible tools. |
| Agent with shell access on the same computer | Read the key | OS secure storage | On Linux without a keyring, or with a keyring open to all user processes, the agent can read the key. On every OS, a process of the same user can run code that asks the OS store. Documented for users in B8. |
| Remote access client | Call `space:*` | `HOST_ONLY` | none known |

### 10.3 Other remaining risks

1. The frame's own `fetch` to its `connectDomains` uses `session.defaultSession`, so it shares
   the cookie jar and HTTP cache with the shell and the CDP automation window (TASK_2026_519). An
   iframe cannot have its own partition.
2. The live attack run covered Linux only. macOS and Windows are not tested.
3. Cross-origin ES modules from a `ptah-space:` origin are not proved until B3. If Chromium
   refuses them, the fallback is to serve the app's static files through the protocol handler.
   That needs a new contract point, so it goes to the parent first.

## 11. Contract points that cannot work or are unclear

| # | Point | Finding | Recommendation |
| --- | --- | --- | --- |
| C1 | Contract 2 (refused key) | The comment fixes `error.data.httpStatus: 401` but not `error.code`. | Use `-32001`, message "Unauthorized". Tell the app team that the app must check `data.httpStatus`, not the code. |
| C2 | Contract 3 (early navigate) | The comment does not say what happens to two early requests. | Keep the newest. Reject the older one with `-32003` "superseded". |
| C3 | Contract 6 (visibility) | The comment does not say whether Ptah sends the first value. | Send `{ visible }` once after `initialized`, then on each change. |
| C4 | Contract 7 (modules) | Works only if the asset server answers CORS for `Origin: ptah-space://<host>`. The stand-in host sends `Origin: null`. | The asset server answers `Access-Control-Allow-Origin: *` for static files (no credentials). Ptah publishes the origin format. |
| C5 | Issue: `resources/read` for apps | The spec allows any resource through the host proxy. | Allow any URI on the same connection, with the 5 MiB limit. |
| C6 | Issue: `strictMcpConfig: true` | Under D3 it does not protect the app connection, and it would remove the user's settings-file servers. | Do not change it in M1. Keep the D3 tests as the proof. |
| C7 | Issue: launch tool `visibility: ["app"]` | Ptah calls it as the host, not from the frame. The spec rule (line 401) is for calls from an app. | No conflict. Ptah also lets the frame call it, because it has `"app"`. |

## 12. Questions only the repository owner can answer

| # | Question | Recommendation |
| --- | --- | --- |
| Q1 | Where does a Space entry go: the top tab strip beside **Apps**, or the left workspace sidebar? | The top tab strip. Spaces are global, and the left sidebar lists workspace folders. |
| Q2 | Ptah has no language setting. What does "language follows Ptah" mean for M1? | OS locale, plus a language menu in the Space header. A global Ptah language setting is a separate task. |
| Q3 | What is "the agent beside the page"? | A chat dock on the Space page, with its own session bound to the Space. Not the main chat tab. |
| Q4 | Allow `http://127.0.0.1` and `http://localhost` app servers? | Yes, with a "development" badge on the entry. Other `http:` URLs are refused. |
| Q5 | Without OS secure storage (Linux with no keyring), refuse the key or store it with weaker protection? | Refuse, with a clear message. |
| Q6 | Is **Share selection** on by default? | On, because the chip shows it before each send. The user can switch it off for each Space. |
| Q7 | The first app is Angular and may use `localStorage`. With D1 it has its own storage for each connection, and storage is empty after the user removes and adds the connection again. Is that acceptable? | Yes. It isolates connections and is the safe default. |
